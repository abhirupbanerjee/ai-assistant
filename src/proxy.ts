import { getToken } from 'next-auth/jwt';
import { NextRequest, NextResponse } from 'next/server';
import { hostingConfig, resolveSiteHost } from './lib/site-hosting/policy';
import { sessionTokenCookieName } from './lib/auth-cookie';

// These prefixes keep public pages, assets and APIs accessible on the assistant host.
const publicPrefixes = [
  '/api/auth', '/api/w/', '/api/agent-bots', '/api/branding',
  '/api/settings/autonomous', '/api/settings/display', '/api/share-target',
  '/api/connectors', '/api/csp-report', '/auth/signin', '/auth/error',
  '/privacy-policy', '/service-terms', '/_next/', '/favicon.ico',
  '/manifest.webmanifest', '/sw.js', '/icons', '/e/',
];

function routeHostedRequest(req: NextRequest, companion: boolean) {
  const path = req.nextUrl.pathname;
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
  return null;
}

function isDevAgent(req: NextRequest) {
  // The supervised Dev CLI authenticates with a short-lived bearer only.
  // Keep the exact exception after host checks, never for browser requests.
  return req.nextUrl.pathname === '/api/dev/agent' && req.method === 'POST'
    && !req.headers.has('origin') && !req.headers.has('cookie')
    && /^Bearer [a-f0-9]{64}$/.test(req.headers.get('authorization') ?? '');
}

export default async function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  // Exact extension endpoint uses one-use pairing / grant credentials, never a session cookie.
  const companion = path === '/api/browser-sessions/companion' && req.method === 'POST'
    && /^chrome-extension:\/\/[a-p]{32}$/.test(req.headers.get('origin') ?? '');
  // Resolve hosted sites and enforce origin checks before any public-route exemptions.
  if (process.env.SITE_HOSTING_ENABLED === 'true') {
    const response = routeHostedRequest(req, companion);
    if (response) return response;
  }
  // Runtime routes cannot be called on the main assistant host, even while disabled.
  if (path.startsWith('/api/site-runtime/')) return new NextResponse('Not found', { status: 404 });
  if (companion || isDevAgent(req) || (path === '/api/ready' && req.method === 'GET')) return NextResponse.next();
  if (publicPrefixes.some(prefix => path.startsWith(prefix))) return NextResponse.next();

  const token = await getToken({ req, cookieName: sessionTokenCookieName });
  if (path === '/') {
    return token ? NextResponse.redirect(new URL('/chat', req.url)) : NextResponse.next();
  }
  if (token) return NextResponse.next();

  const signInUrl = new URL('/auth/signin', req.url);
  signInUrl.searchParams.set('callbackUrl', path + req.nextUrl.search);
  return NextResponse.redirect(signInUrl);
}

export const config = {
  matcher: [
    // Inspect every host/path before applying public-route exemptions above.
    // CSP reports remain unauthenticated on the assistant host; site hosts
    // must never inherit that or any other assistant API exemption.
    '/:path*',
  ],
};
