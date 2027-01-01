import type { NextRequest } from 'next/server';

const privateHeaders = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
};

function restart(error: 'OAuthSessionExpired' | 'OAuthProviderError') {
  // Never reflect a callback parameter or host into the redirect. Leave any
  // other in-progress flow's cookies alone until the user starts a fresh one.
  return new Response(null, {
    status: 303,
    headers: { ...privateHeaders, Location: '/auth/signin?error=' + error },
  });
}

// Match NextAuth v4's default cookie names. Our only override is sessionToken.
// A proxy can terminate TLS before the request reaches Next.js.
function cookiePrefix(req: NextRequest) {
  const url = process.env.NEXTAUTH_URL;
  const secure = url
    ? !url.startsWith('http://')
    : (process.env.VERCEL ?? process.env.AUTH_TRUST_HOST) && req.headers.get('x-forwarded-proto') !== 'http';
  return secure ? '__Secure-' : '';
}

const responseKeys = ['error', 'code', 'state'];

async function callbackParams(req: NextRequest) {
  const query = req.nextUrl.searchParams;
  if (req.method === 'GET') return query;
  // Both configured providers use authorization code responses. Accept
  // form_post without consuming the body that NextAuth needs to verify.
  const type = req.headers.get('content-type')?.split(';')[0].trim();
  if (req.method !== 'POST' || type !== 'application/x-www-form-urlencoded') return null;
  if (responseKeys.some(key => query.has(key))) return null;
  return new URLSearchParams(await req.clone().text());
}

/** Check only for a complete return. NextAuth still verifies every credential. */
export async function handleOAuthCallback(
  req: NextRequest,
  [action, provider, extra]: string[],
  next: () => Promise<Response>,
): Promise<Response> {
  if (action !== 'callback' || (provider !== 'google' && provider !== 'azure-ad')) return next();

  const params = await callbackParams(req);
  const prefix = cookiePrefix(req);
  const hasStateCookie = !!req.cookies.get(prefix + 'next-auth.state')?.value;
  const hasPkceCookie = !!req.cookies.get(prefix + 'next-auth.pkce.code_verifier')?.value;
  const hasCode = !!params?.get('code')?.trim();
  const hasState = !!params?.get('state')?.trim();
  const hasError = !!params?.get('error')?.trim();
  // Use fixed labels and presence flags only. Never log URLs, values or exceptions.
  function record(outcome: string) {
    console.info('[OAuth callback]', {
      provider, method: req.method, hasCode, hasState, hasError, hasStateCookie, hasPkceCookie, outcome,
    });
  }

  const duplicate = params && responseKeys.some(key => params.getAll(key).length > 1);
  const invalidResponse = params?.has('error') ? !hasError || params.has('code') : !hasCode;
  if (extra !== undefined || duplicate || invalidResponse) {
    record('malformed');
    return new Response('Invalid sign-in callback.', { status: 400, headers: privateHeaders });
  }
  if (hasError) {
    // A denial is not a missing cookie. Do not pass provider-supplied error
    // text through NextAuth v4's default logger.
    record('provider_error');
    return restart('OAuthProviderError');
  }
  if (!hasState || !hasStateCookie || (provider === 'google' && !hasPkceCookie)) {
    record('incomplete');
    return restart('OAuthSessionExpired');
  }

  const response = await next();
  const location = response.headers.get('location');
  const failed = response.status >= 400 || (location && new URL(location, req.url).searchParams.has('error'));
  record(failed ? 'auth_error' : 'forwarded');
  return response;
}
