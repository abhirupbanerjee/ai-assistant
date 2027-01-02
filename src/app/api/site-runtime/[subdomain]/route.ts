import { NextRequest } from 'next/server';
import { serveSite } from '@/lib/site-hosting/runtime';

type RouteContext = { params: Promise<{ subdomain: string }> };

// The Next.js proxy rewrites hosted-site traffic (any method, any path) to
// /api/site-runtime/[subdomain] and sets the original path in x-hosted-site-path.
// serveSite() owns host verification, preview auth, login/data APIs and
// static file serving; this handler only unwraps the subdomain param.
async function handler(request: NextRequest, context: RouteContext): Promise<Response> {
  const { subdomain } = await context.params;
  return serveSite(request, subdomain);
}

export const GET = handler;
export const HEAD = handler;
export const OPTIONS = handler;
export const POST = handler;
export const PUT = handler;
export const PATCH = handler;
export const DELETE = handler;
