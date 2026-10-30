import type { NextRequest } from 'next/server';
import { notionMcpRoute } from '@/lib/connectors/notion-mcp-routes';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET(request: NextRequest) { return await notionMcpRoute('callback', request); }
