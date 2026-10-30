import { sourceAvailabilityRoute } from '@/lib/connectors/knowledge-routes';
import type { NextRequest } from 'next/server';
export const runtime = 'nodejs';
export const GET = (request: NextRequest) => sourceAvailabilityRoute(request);
