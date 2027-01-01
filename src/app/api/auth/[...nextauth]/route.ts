import NextAuth from 'next-auth';
import type { NextRequest } from 'next/server';
import { getAuthOptions } from '@/lib/auth-options';
import { handleOAuthCallback } from '@/lib/oauth-callback';

// NextAuth v4 shares a logger across requests. Its default error metadata
// can include the expected and received state. Retain server codes only.
const serverLogger = {
  error(code: string) {
    console.error('[next-auth][error]', code);
  },
};

async function handler(req: NextRequest, ctx: { params: Promise<{ nextauth: string[] }> }) {
  const params = await ctx.params;
  return handleOAuthCallback(req, params.nextauth, async () => {
    // Read credentials settings from the active DB provider on each request.
    const options = await getAuthOptions();
    // Supplying a logger on _log would also enable client-submitted events.
    if (params.nextauth[0] !== '_log') options.logger = serverLogger;
    return NextAuth(req, { params }, options);
  });
}

export { handler as GET, handler as POST };
