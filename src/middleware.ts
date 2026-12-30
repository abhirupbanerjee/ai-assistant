import { getToken } from 'next-auth/jwt';
import { NextRequest, NextResponse } from 'next/server';
import { hostingConfig, resolveSiteHost } from './lib/site-hosting/policy';
import { sessionTokenCookieName } from './lib/auth-cookie';

export default async function middleware(req: NextRequest) {
  const path = req.nextUrl.pathname;
  // Exact extension endpoint uses one-use pairing / grant credentials, never a session cookie.
  const companion = path === '/api/browser-sessions/companion' && req.method === 'POST'
    && /^chrome-extension:\/\/[a-p]{32}$/.test(req.headers.get('origin') ?? '');
  if (process.env.SITE_HOSTING_ENABLED === 'true') {
    try {
      const { base, app } = hostingConfig();
      const host = (req.headers.get('host') || '').toLowerCase();
      const site = resolveSiteHost(host, base);
      if (site && host !== app.host) {
        const destination = req.nextUrl.clone();
        destination.pathname = `/api/site-runtime/${site.subdomain}`;
        // The route can see the original URL without query parameters added by a rewrite.
        // Always overwrite any incoming path header with the actual request pathname.
        const headers = new Headers(req.headers);
        headers.set('x-hosted-site-path', path);
        return NextResponse.rewrite(destination, { request: { headers } });
      }
      if (host !== app.host) return new NextResponse('Unknown host', { status: 404 });
      // Sibling subdomains are same-site, NOT same-origin. Block their mutations
      // even for legacy application APIs that predate explicit CSRF checks.
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        const origin = req.headers.get('origin');
        // These intentionally cross-origin surfaces validate workspace scope,
        // bearer tokens, report bodies or OAuth state in their own handlers.
        const publicMutation = /^\/api\/(?:w\/|agent-bots(?:\/|$)|csp-report(?:\/|$)|auth\/callback\/)/.test(path);
        if (origin && origin !== app.origin && !publicMutation && !companion) return new NextResponse('Origin denied', { status: 403 });
      }
    } catch { return new NextResponse('Site hosting configuration unavailable', { status: 503 }); }
  }
  // Runtime routes cannot be called on the main assistant host, even while disabled.
  if (path.startsWith('/api/site-runtime/')) return new NextResponse('Not found', { status: 404 });
  // The supervised Dev CLI authenticates with a short-lived bearer only.
  // Keep the exact exception after host checks, never for browser requests.
  const agent = path === '/api/dev/agent' && req.method === 'POST'
    && !req.headers.has('origin') && !req.headers.has('cookie')
    && /^Bearer [a-f0-9]{64}$/.test(req.headers.get('authorization') ?? '');
  if (companion || agent || (path === '/api/ready' && req.method === 'GET')) return NextResponse.next();
  // Preserve the original public-route exclusions, but only AFTER host isolation.
  if (/^\/(?:api\/(?:auth|w\/|agent-bots|branding|settings\/(?:autonomous|display)|share-target|connectors|csp-report)|auth\/(?:signin|error)|privacy-policy|service-terms|_next\/|favicon\.ico|manifest\.webmanifest|sw\.js|icons)/.test(path)) return NextResponse.next();
  // Embed routes: skip auth (these are public embeddable chat widgets)
  if (req.nextUrl.pathname.startsWith('/e/')) {
    return NextResponse.next();
  }

  // Landing page: authenticated users → /chat, unauthenticated → show landing
  if (req.nextUrl.pathname === '/') {
    const token = await getToken({ req, cookieName: sessionTokenCookieName });
    if (token) return NextResponse.redirect(new URL('/chat', req.url));
    return NextResponse.next();
  }

  // All other protected routes: require auth
  const token = await getToken({ req, cookieName: sessionTokenCookieName });
  if (!token) {
    const signInUrl = new URL('/auth/signin', req.url);
    signInUrl.searchParams.set('callbackUrl', req.nextUrl.pathname + req.nextUrl.search);
    return NextResponse.redirect(signInUrl);
  }
  return NextResponse.next();
}

export const config = {
  matcher: [
    // Inspect every host/path before applying public-route exemptions above.
    // CSP reports remain unauthenticated on the assistant host; site hosts
    // must never inherit that or any other assistant API exemption.
    '/:path*',
  ],
};
