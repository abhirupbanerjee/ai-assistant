import { NextRequest } from 'next/server';
import { threadSourcesRoute } from '@/lib/connectors/knowledge-routes';
export const runtime = 'nodejs';
export async function GET(request: NextRequest, context: { params: Promise<{ threadId: string }> }) {
  return threadSourcesRoute(request, (await context.params).threadId);
}
export const PUT = GET;
