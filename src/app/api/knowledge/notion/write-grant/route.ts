import { notionWriteGrantRoute } from '@/lib/connectors/notion-authoring-routes';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const GET = notionWriteGrantRoute;
export const PUT = notionWriteGrantRoute;
