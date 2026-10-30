import type { NextRequest } from 'next/server';
import { notionMcpRoute } from '@/lib/connectors/notion-mcp-routes';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function POST(request: NextRequest) { return await notionMcpRoute('disconnect', request); }
