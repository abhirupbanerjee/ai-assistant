import { driveBindingsRoute } from '@/lib/connectors/knowledge-routes';
import type { NextRequest } from 'next/server';
export const runtime = 'nodejs';
export const GET = (request: NextRequest) => driveBindingsRoute(request);
export const POST = (request: NextRequest) => driveBindingsRoute(request);
export const PUT = (request: NextRequest) => driveBindingsRoute(request);
