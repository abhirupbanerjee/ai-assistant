/**
 * Admin Provider Balances API
 *
 * GET /api/admin/provider-balances — Fetch balance/spend for configured LLM providers
 * Query params:
 *   nocache=1 — Bypass Redis cache and fetch fresh data
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdmin } from '@/lib/auth';
import { getMonthUsageByModel } from '@/lib/db/compat/token-usage';
import { DEFAULT_PROVIDERS } from '@/lib/db/utils';
import { externalReports, getProviderBalance, reportingProviders } from '@/lib/provider-balance';

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    await requireSuperAdmin();

    const nocache = request.nextUrl.searchParams.get('nocache') === '1';

    const now = new Date();
    const [balances, models] = await Promise.all([
      Promise.all(reportingProviders.map(id => getProviderBalance(id, nocache, now))),
      getMonthUsageByModel(now).catch(() => null),
    ]);
    const providers = new Map(DEFAULT_PROVIDERS.map(({ id, name }) => [id, name]));
    for (const row of models ?? []) {
      if (!providers.has(row.provider_id)) {
        providers.set(row.provider_id, row.provider_id === 'unassigned' ? 'Unassigned models' : row.provider_id);
      }
    }
    return NextResponse.json({
      balances,
      period: now.toISOString().slice(0, 7),
      providers: Array.from(providers, ([id, name]) => ({
        id, name, models: models?.filter(m => m.provider_id === id) ?? null,
      })),
      unavailable: Object.keys(externalReports),
      externalReports,
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    if (error instanceof Error && error.message.includes('access required')) {
      return NextResponse.json({ error: error.message }, { status: 403 });
    }
    console.error('[Admin] Error getting provider balances:', error);
    return NextResponse.json(
      { error: 'Failed to get provider balances' },
      { status: 500 }
    );
  }
}
