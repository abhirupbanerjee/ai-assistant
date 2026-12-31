'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts';
import { BarChart3, RefreshCw, DollarSign, Wallet } from 'lucide-react';
import Button from '@/components/ui/Button';
import Spinner from '@/components/ui/Spinner';

// ============ Types ============

import type { ProviderBalance } from '@/lib/provider-balance';
import type { TokenUsageByModel, TokenUsageSummary } from '@/lib/db/compat/token-usage';

interface FilterOptions {
  categories: string[];
  models: string[];
  users: { id: number; email: string; name: string | null }[];
}

interface ActiveFilters {
  days: number;
  category: string | null;
  userId: number | null;
  model: string | null;
}

type Metric = 'token' | 'cost';
type DashboardTab = 'usage' | 'providers';

// ============ Helpers ============

const CATEGORY_COLORS: Record<string, string> = {
  chat: '#3B82F6',
  autonomous: '#8B5CF6',
  embeddings: '#10B981',
  workspace: '#F59E0B',
};

const CATEGORY_LABELS: Record<string, string> = {
  chat: 'Chat',
  autonomous: 'Autonomous',
  embeddings: 'Embeddings',
  workspace: 'Workspace',
};

function formatTokenCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(value);
}

function formatCost(value: number): string {
  if (value >= 1000) return value.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
  if (value >= 1) return `$${value.toFixed(2)}`;
  return `$${Number(value.toFixed(8)).toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 6 })}`;
}

function formatDate(dateStr: string): string {
  const d = new Date(dateStr);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function estimatedCost(row: { priced_calls: number; total_cost: number }) {
  return row.priced_calls ? formatCost(row.total_cost) : '—';
}

interface ProviderUsage {
  id: string;
  name: string;
  models: TokenUsageByModel[] | null;
}

interface ProviderReports {
  balances: ProviderBalance[];
  providers: ProviderUsage[];
  period: string;
  externalReports: Record<string, string>;
}

const billingPages: Record<string, string> = {
  openai: 'https://platform.openai.com/settings/organization/billing/overview',
  anthropic: 'https://platform.claude.com/spending/billing',
  gemini: 'https://aistudio.google.com/billing',
  mistral: 'https://admin.mistral.ai/',
  fireworks: 'https://fireworks.ai/account/billing',
  'ollama-cloud': 'https://ollama.com/settings',
};

function ProviderCard({ provider, report, note }: {
  provider: ProviderUsage;
  report?: ProviderBalance;
  note?: string;
}) {
  const { name, id, models } = provider;
  const sum = (key: 'call_count' | 'total_tokens' | 'priced_calls' | 'total_cost' | 'incomplete_calls') =>
    models?.reduce((n, m) => n + m[key], 0) ?? 0;
  const calls = sum('call_count');
  const priced = sum('priced_calls');
  const spend = report?.usageThisMonth;
  const page = billingPages[id];
  return (
    <article className="min-w-0 rounded-lg border bg-white p-4 shadow-sm [overflow-wrap:anywhere]">
      <h3 className="text-base font-semibold text-gray-900">{name}</h3>
      <dl className="my-3 grid grid-cols-2 gap-3 text-sm tabular-nums">
        <div><dt className="text-xs text-gray-600">App tokens</dt>
          <dd className="font-semibold">{models ? sum('total_tokens').toLocaleString() : '—'}</dd></div>
        <div><dt className="text-xs text-gray-600">App calls</dt>
          <dd className="font-semibold">{models ? calls.toLocaleString() : '—'}</dd></div>
        <div><dt className="text-xs text-gray-600">App estimate</dt>
          <dd className="font-semibold">{priced ? formatCost(sum('total_cost')) : '—'}</dd></div>
        <div><dt className="text-xs text-gray-600">Provider spend</dt>
          <dd className="font-semibold">{spend == null ? '—' : formatCost(spend)}</dd></div>
      </dl>
      {report?.accountCalls != null && <p className="mb-2 text-sm text-gray-700">
        {report.accountCalls.toLocaleString()} provider API calls · Check billing for final charges.
      </p>}
      {!models && <p className="mb-2 text-xs text-amber-800">App usage unavailable</p>}
      {sum('incomplete_calls') > 0 && <p className="mb-2 text-xs text-amber-800">
        {priced} of {calls} calls priced · {sum('incomplete_calls')} with incomplete data
      </p>}
      <div className="rounded-md bg-gray-50 p-3 text-sm">
        <div className="flex items-center gap-1.5 text-xs text-gray-600"><Wallet size={14} />Available credit</div>
        {report?.wallets?.length ? report.wallets.map(w => (
          <div key={w.currency} className="mt-1 tabular-nums">
            <p className="text-base font-semibold">{w.balance.toFixed(2)} {w.currency}</p>
            <p className="flex flex-wrap gap-x-3 text-xs text-gray-600">
              {w.credits != null && <span>Credits {w.credits.toFixed(2)}</span>}
              {w.cash != null && <span>Cash {w.cash.toFixed(2)}</span>}
            </p>
          </div>
        )) : <p className="mt-1">{id === 'ollama' ? 'Not applicable' : 'Unavailable here'}
          {page && <a className="ml-2 inline-block font-medium text-blue-700 underline" href={page}
            target="_blank" rel="noopener noreferrer">Open billing</a>}
        </p>}
      </div>
      {report?.error && <p className="mt-2 rounded bg-amber-50 p-2 text-xs text-amber-900">{report.error}</p>}
      {note && <p className="mt-2 text-xs text-gray-600">{note}</p>}
      {report && <p className="mt-2 text-xs text-gray-500">Checked {report.lastUpdated.slice(0, 16).replace('T', ' ')} UTC</p>}
      {!!models?.length && (
        <details className="mt-3 border-t text-sm">
          <summary className="cursor-pointer pt-3 font-medium text-blue-700">Usage by model ({models.length})</summary>
          {models.map(m => (
            <div key={m.model} className="mt-3 space-y-1 text-xs text-gray-600">
              <p className="font-mono text-gray-900">{m.model}</p>
              <p>{m.total_tokens.toLocaleString()} tokens · {m.call_count.toLocaleString()} calls · {estimatedCost(m)}</p>
              <p>Input {m.input_tokens?.toLocaleString() ?? '—'} · Output {m.output_tokens?.toLocaleString() ?? '—'}</p>
              <p>Cache reads {m.cache_read_tokens?.toLocaleString() ?? '—'} · Writes {m.cache_write_tokens?.toLocaleString() ?? '—'}</p>
            </div>
          ))}
        </details>
      )}
    </article>
  );
}

// ============ Component ============

interface TokenUsageDashboardProps {
  userRole?: 'super_admin' | 'admin' | 'superuser' | 'user' | 'org_admin';
}

export default function TokenUsageDashboard({ userRole = 'admin' }: TokenUsageDashboardProps) {
  const [data, setData] = useState<TokenUsageSummary | null>(null);
  const [filterOptions, setFilterOptions] = useState<FilterOptions | null>(null);
  const [filters, setFilters] = useState<ActiveFilters>({
    days: 7,
    category: null,
    userId: null,
    model: null,
  });
  const [metric, setMetric] = useState<Metric>('token');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Providers tab state
  const [activeTab, setActiveTab] = useState<DashboardTab>('usage');
  const [reports, setReports] = useState<ProviderReports | null>(null);
  const [balancesLoading, setBalancesLoading] = useState(false);
  const [balancesError, setBalancesError] = useState<string | null>(null);

  const isSuperAdmin = userRole === 'super_admin';

  const requestId = useRef(0);
  const fetchData = useCallback(
    async (noCache = false) => {
      const id = ++requestId.current;
      try {
        setLoading(true);
        setError(null);
        const params = new URLSearchParams();
        params.set('days', String(filters.days));
        if (filters.category) params.set('category', filters.category);
        if (filters.userId) params.set('userId', String(filters.userId));
        if (filters.model) params.set('model', filters.model);
        if (noCache) params.set('nocache', '1');

        const res = await fetch(`/api/admin/usage?${params}`);
        if (!res.ok) throw new Error('Failed to fetch usage data');
        const json = await res.json();
        if (id === requestId.current) setData(json);
      } catch (err) {
        if (id === requestId.current) setError(err instanceof Error ? err.message : 'Unknown error');
      } finally {
        if (id === requestId.current) setLoading(false);
      }
    },
    [filters]
  );

  const fetchBalances = useCallback(async (nocache = false) => {
    try {
      setBalancesLoading(true);
      setBalancesError(null);
      const url = nocache ? '/api/admin/provider-balances?nocache=1' : '/api/admin/provider-balances';
      const res = await fetch(url);
      if (res.status === 403) {
        setBalancesError('Super admin access required');
        return;
      }
      if (!res.ok) throw new Error('Failed to fetch provider balances');
      const json = await res.json();
      if (!Array.isArray(json.providers)) throw new Error('Provider reports unavailable.');
      setReports(json);
    } catch (err) {
      setBalancesError(err instanceof Error ? err.message : 'Unknown error');
    } finally {
      setBalancesLoading(false);
    }
  }, []);

  // Fetch filter options on mount
  useEffect(() => {
    fetch('/api/admin/usage/filters')
      .then((r) => r.json())
      .then(setFilterOptions)
      .catch(() => {});
  }, []);

  // Fetch data when filters change
  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // Force metric to 'token' for non-super_admin (defense in depth)
  useEffect(() => {
    if (!isSuperAdmin) {
      setActiveTab('usage');
      setMetric('token');
    }
  }, [isSuperAdmin, metric]);

  // Fetch balances when providers tab is selected
  useEffect(() => {
    if (activeTab === 'providers' && isSuperAdmin) {
      fetchBalances();
    }
  }, [activeTab, isSuperAdmin, fetchBalances]);

  const isToken = !isSuperAdmin || metric === 'token';

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="admin-toolbar flex items-center justify-between">
        <div className="flex items-center gap-3">
          <BarChart3 size={24} className="text-blue-600" />
          <div>
            <h1 className="text-xl font-semibold text-gray-900">Usage</h1>
            <p className="text-sm text-gray-500">
              {isSuperAdmin ? 'Compare app usage, provider spend and available credit.' : 'Monitor token usage across categories, users, and models.'}
            </p>
          </div>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => activeTab === 'providers' ? fetchBalances(true) : fetchData(true)}
          loading={loading || balancesLoading}
        >
          <RefreshCw size={14} className="mr-1.5" />
          Refresh
        </Button>
      </div>

      {/* Tab Bar - Only show Providers tab for super_admin */}
      {isSuperAdmin && (
        <div className="flex border-b">
          <button
            onClick={() => setActiveTab('usage')}
            className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
              activeTab === 'usage'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-gray-500 hover:text-gray-700'
            }`}
          >
            <BarChart3 size={14} className="inline mr-1.5" />
            Usage
          </button>
          <button
            onClick={() => setActiveTab('providers')}
            className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
              activeTab === 'providers'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-gray-500 hover:text-gray-700'
            }`}
          >
            <DollarSign size={14} className="inline mr-1.5" />
            Providers
          </button>
        </div>
      )}

      {/* ============ PROVIDERS TAB ============ */}
      {isSuperAdmin && activeTab === 'providers' && (
        <div className="space-y-6">
          {balancesLoading && (
            <div className="flex items-center justify-center py-12">
              <Spinner size="lg" />
            </div>
          )}

          {balancesError && (
            <div className="bg-red-50 text-red-700 px-4 py-3 rounded-lg border border-red-200">
              {balancesError}
            </div>
          )}

          {!balancesLoading && !balancesError && reports && (
            <section>
              <h2 className="font-semibold text-gray-900">Month to date · {reports.period} UTC</h2>
              <p className="mt-1 mb-4 text-sm text-gray-600">
                App totals cover all logged calls across organizations, independent of Usage filters.
                Provider spend covers the connected account and may lag or include other apps.
                Estimates and spend are in USD. A dash means unavailable.
              </p>
              <details className="mb-4 text-sm text-gray-700 [overflow-wrap:anywhere]">
                <summary className="cursor-pointer font-medium text-blue-700">How to configure billing access</summary>
                <p className="mt-2">Go to <a className="text-blue-700 underline" href="/admin?tab=settings&section=api-keys#billing-keys">
                  Platform Credentials → Admin API keys</a> to test or save a billing key. Saved keys take effect immediately.</p>
                <p className="mt-2">Server fallbacks include <code>OPENAI_ADMIN_API_KEY</code>, <code>ANTHROPIC_ADMIN_API_KEY</code>,
                  {' '}<code>MISTRAL_ADMIN_API_KEY</code> (Enterprise) and <code>FIREWORKS_ADMIN_API_KEY</code> (optional).
                  After editing .env, recreate the app container and select Refresh.</p>
              </details>
              <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
                {reports.providers.map(provider => (
                  <ProviderCard key={provider.id} provider={provider}
                    report={reports.balances.find(b => b.providerId === provider.id)}
                    note={reports.externalReports[provider.id]} />
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {/* ============ USAGE TAB ============ */}
      {activeTab === 'usage' && (
        <>
          {/* Filter Bar */}
          <div className="bg-white rounded-lg border shadow-sm p-4">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5 [&>div]:min-w-0 [&_select]:w-full [&_button]:flex-1">
              {/* Category */}
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">
                  Category
                </label>
                <select
                  aria-label="Category"
                  className="border rounded-md px-3 py-1.5 text-sm bg-white"
                  value={filters.category || ''}
                  onChange={(e) =>
                    setFilters((f) => ({
                      ...f,
                      category: e.target.value || null,
                    }))
                  }
                >
                  <option value="">All Categories</option>
                  {(filterOptions?.categories || []).map((c) => (
                    <option key={c} value={c}>
                      {CATEGORY_LABELS[c] || c}
                    </option>
                  ))}
                </select>
              </div>

              {/* User */}
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">
                  User
                </label>
                <select
                  aria-label="User"
                  className="border rounded-md px-3 py-1.5 text-sm bg-white"
                  value={filters.userId || ''}
                  onChange={(e) =>
                    setFilters((f) => ({
                      ...f,
                      userId: e.target.value ? parseInt(e.target.value, 10) : null,
                    }))
                  }
                >
                  <option value="">All Users</option>
                  {(filterOptions?.users || []).map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name || u.email}
                    </option>
                  ))}
                </select>
              </div>

              {/* Model */}
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">
                  Model
                </label>
                <select
                  aria-label="Model"
                  className="border rounded-md px-3 py-1.5 text-sm bg-white"
                  value={filters.model || ''}
                  onChange={(e) =>
                    setFilters((f) => ({ ...f, model: e.target.value || null }))
                  }
                >
                  <option value="">All Models</option>
                  {(filterOptions?.models || []).map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>

              {/* Days Toggle */}
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">
                  Period
                </label>
                <div className="flex rounded-md border overflow-hidden">
                  {[7, 14, 30].map((d) => (
                    <button
                      key={d}
                      onClick={() => setFilters((f) => ({ ...f, days: d }))}
                      className={`px-3 py-1.5 text-sm font-medium transition-colors ${
                        filters.days === d
                          ? 'bg-blue-100 text-blue-700'
                          : 'bg-white text-gray-600 hover:bg-gray-50'
                      }`}
                    >
                      {d}d
                    </button>
                  ))}
                </div>
              </div>

              {/* Metric Toggle — Cost option only for super_admin */}
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">
                  Show
                </label>
                <div className="flex rounded-md border overflow-hidden">
                  <button
                    onClick={() => setMetric('token')}
                    className={`px-3 py-1.5 text-sm font-medium transition-colors ${
                      metric === 'token'
                        ? 'bg-blue-100 text-blue-700'
                        : 'bg-white text-gray-600 hover:bg-gray-50'
                    }`}
                  >
                    Tokens
                  </button>
                  {isSuperAdmin && (
                    <button
                      onClick={() => setMetric('cost')}
                      className={`px-3 py-1.5 text-sm font-medium transition-colors ${
                        metric === 'cost'
                          ? 'bg-blue-100 text-blue-700'
                          : 'bg-white text-gray-600 hover:bg-gray-50'
                      }`}
                    >
                      Cost
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Missing Cost Disclaimer */}
          {data && !isToken && data.modelsWithoutCost.length > 0 && (
            <div className="[overflow-wrap:anywhere] bg-yellow-50 border border-yellow-200 rounded-lg p-3 text-sm text-yellow-800">
              <strong>Some costs are missing.</strong> No price was recorded for{' '}
              {data.modelsWithoutCost.join(', ')}. Unpriced calls are excluded from costs and savings. Check LLM Settings.
            </div>
          )}

          {/* Loading / Error */}
          {loading && !data && (
            <div className="flex items-center justify-center py-12">
              <Spinner size="lg" />
            </div>
          )}

          {error && (
            <div className="bg-red-50 text-red-700 px-4 py-3 rounded-lg border border-red-200">
              {error}
            </div>
          )}

          {data && (
            <>
              {/* Summary Cards */}
              <div className="admin-stats grid grid-cols-2 md:grid-cols-4 gap-4">
                <SummaryCard
                  label={isToken ? 'Total Tokens' : 'Estimated Cost'}
                  value={isToken ? formatTokenCount(data.total_tokens) : estimatedCost(data)}
                  detail={isToken ? `${data.total_tokens.toLocaleString()} tokens` : `${data.priced_calls.toLocaleString()} of ${data.total_calls.toLocaleString()} calls priced`}
                />
                <SummaryCard
                  label="LLM Calls"
                  value={data.total_calls.toLocaleString()}
                />
                <SummaryCard
                  label={isToken ? 'Avg Tokens/Call' : 'Avg Cost/Priced Call'}
                  value={
                    data.total_calls > 0
                      ? isToken
                        ? formatTokenCount(Math.round(data.total_tokens / data.total_calls))
                        : data.priced_calls ? formatCost(data.total_cost / data.priced_calls) : '—'
                      : '0'
                  }
                />
                <div className="bg-white rounded-lg border shadow-sm p-4">
                  <p className="text-xs font-medium text-gray-500 mb-2">
                    By Category
                  </p>
                  <div className="space-y-1">
                    {data.byCategory.map((c) => (
                      <div
                        key={c.category}
                        className="flex-wrap gap-x-2 flex items-center justify-between text-sm"
                      >
                        <span className="flex items-center gap-1.5">
                          <span
                            className="w-2.5 h-2.5 rounded-full"
                            style={{
                              backgroundColor:
                                CATEGORY_COLORS[c.category] || '#9CA3AF',
                            }}
                          />
                          {CATEGORY_LABELS[c.category] || c.category}
                        </span>
                        <span className="font-medium text-gray-900">
                          {isToken ? formatTokenCount(c.total_tokens) : estimatedCost(c)}
                        </span>
                      </div>
                    ))}
                    {data.byCategory.length === 0 && (
                      <p className="text-xs text-gray-400">No data yet</p>
                    )}
                  </div>
                </div>
              </div>

              <section aria-label="Token breakdown" className="rounded-lg border bg-white px-5 py-4 shadow-sm">
                <dl className="admin-stats grid grid-cols-2 gap-4 tabular-nums">
                  <div><dt className="text-xs text-gray-600">Input tokens including cache</dt>
                    <dd className="text-lg font-semibold">{data.input_tokens?.toLocaleString() ?? '—'}</dd></div>
                  <div><dt className="text-xs text-gray-600">Output tokens</dt>
                    <dd className="text-lg font-semibold">{data.output_tokens?.toLocaleString() ?? '—'}</dd></div>
                </dl>
                {data.total_tokens > (data.input_tokens ?? 0) + (data.output_tokens ?? 0) &&
                  <p className="mt-2 text-xs text-gray-600">
                    {(data.total_tokens - (data.input_tokens ?? 0) - (data.output_tokens ?? 0)).toLocaleString()} additional tokens without a verified split
                  </p>}
              </section>

              <CacheUsage data={data} showCost={isSuperAdmin} />

              {/* Bar Chart */}
              <div className="bg-white rounded-lg border shadow-sm p-6">
                <h2 className="font-semibold text-gray-900 mb-4">
                  Daily {isToken ? 'Token Usage' : 'Estimated Cost'} (UTC)
                </h2>
                {(isToken || data.priced_calls > 0) && data.daily.length > 0 ? (
                  <ResponsiveContainer width="100%" height={350}>
                    <BarChart data={data.daily}>
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis dataKey="date" tickFormatter={formatDate} />
                      <YAxis tickFormatter={isToken ? formatTokenCount : formatCost} />
                      <Tooltip
                        formatter={(value, name) => [
                          isToken
                            ? Number(value ?? 0).toLocaleString()
                            : formatCost(Number(value ?? 0)),
                          name,
                        ]}
                        labelFormatter={formatDate}
                      />
                      <Legend />
                      {!filters.category ? (
                        <>
                          <Bar
                            dataKey={isToken ? 'chat_tokens' : 'chat_cost'}
                            stackId="a"
                            fill={CATEGORY_COLORS.chat}
                            name="Chat"
                          />
                          <Bar
                            dataKey={isToken ? 'autonomous_tokens' : 'autonomous_cost'}
                            stackId="a"
                            fill={CATEGORY_COLORS.autonomous}
                            name="Autonomous"
                          />
                          <Bar
                            dataKey={isToken ? 'embeddings_tokens' : 'embeddings_cost'}
                            stackId="a"
                            fill={CATEGORY_COLORS.embeddings}
                            name="Embeddings"
                          />
                          <Bar
                            dataKey={isToken ? 'workspace_tokens' : 'workspace_cost'}
                            stackId="a"
                            fill={CATEGORY_COLORS.workspace}
                            name="Workspace"
                          />
                        </>
                      ) : (
                        <Bar
                          dataKey={isToken ? 'total_tokens' : 'total_cost'}
                          fill={
                            CATEGORY_COLORS[filters.category] || '#3B82F6'
                          }
                          name={isToken ? 'Tokens' : 'Cost'}
                        />
                      )}
                    </BarChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="flex items-center justify-center py-16 text-gray-400">
                    No {isToken ? 'token' : 'cost'} usage data recorded yet. Data will appear as LLM
                    calls are made.
                  </div>
                )}
              </div>

              {/* Breakdown Tables */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* By User */}
                <div className="bg-white rounded-lg border shadow-sm">
                  <div className="px-6 py-4 border-b">
                    <h2 className="font-semibold text-gray-900">Top 20 Users by Tokens</h2>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="admin-records w-full text-sm">
                      <thead>
                        <tr className="border-b bg-gray-50">
                          <th className="text-left px-3 py-2 font-medium text-gray-500">
                            User
                          </th>
                          <th className="text-right px-3 py-2 font-medium text-gray-500">
                            {isToken ? 'Tokens' : 'Cost'}
                          </th>
                          <th className="text-right px-3 py-2 font-medium text-gray-500">
                            Calls
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.byUser.map((u) => (
                          <tr key={u.user_id} className="border-b last:border-0">
                            <td data-title className="[overflow-wrap:anywhere] px-3 py-2 text-gray-900">
                              {u.user_name || u.user_email}
                            </td>
                            <td data-label={isToken ? 'Tokens' : 'Cost'} className="px-3 py-2 text-right font-medium text-gray-900">
                              {isToken ? formatTokenCount(u.total_tokens) : estimatedCost(u)}
                            </td>
                            <td data-label="Calls" className="px-3 py-2 text-right text-gray-500">
                              {u.call_count.toLocaleString()}
                            </td>
                          </tr>
                        ))}
                        {data.byUser.length === 0 && (
                          <tr>
                            <td
                              colSpan={3}
                              className="px-6 py-4 text-center text-gray-400"
                            >
                              No user data
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* By Model */}
                <div className="bg-white rounded-lg border shadow-sm">
                  <div className="px-6 py-4 border-b">
                    <h2 className="font-semibold text-gray-900">By Model</h2>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="admin-records w-full text-sm">
                      <thead>
                        <tr className="border-b bg-gray-50">
                          <th className="text-left px-3 py-2 font-medium text-gray-500">
                            Model
                          </th>
                          <th className="text-right px-3 py-2 font-medium text-gray-500">
                            {isToken ? 'Tokens' : 'Cost'}
                          </th>
                          <th className="text-right px-3 py-2 font-medium text-gray-500">
                            Calls
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.byModel.map((m) => (
                          <tr key={m.model} className="border-b last:border-0">
                            <td data-title className="[overflow-wrap:anywhere] px-3 py-2 text-gray-900 font-mono text-xs">
                              {m.model}
                            </td>
                            <td data-label={isToken ? 'Tokens' : 'Cost'} className="px-3 py-2 text-right font-medium text-gray-900">
                              {isToken ? formatTokenCount(m.total_tokens) : estimatedCost(m)}
                            </td>
                            <td data-label="Calls" className="px-3 py-2 text-right text-gray-500">
                              {m.call_count.toLocaleString()}
                            </td>
                          </tr>
                        ))}
                        {data.byModel.length === 0 && (
                          <tr>
                            <td
                              colSpan={3}
                              className="px-6 py-4 text-center text-gray-400"
                            >
                              No model data
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

// ============ Summary Card ============

function cacheMoney(value: number | null) {
  if (value === null) return '—';
  const amount = Math.abs(value);
  if (amount > 0 && amount < 0.0001) return value < 0 ? '>−$0.0001' : '<$0.0001';
  return (value < 0 ? '−' : '') + formatCost(amount);
}

function CacheUsage({ data, showCost }: { data: TokenUsageSummary; showCost: boolean }) {
  const savings = data.cache_savings_usd;
  const baseline = data.cache_baseline_usd;
  const net = savings !== null && baseline !== null ? baseline - savings : null;
  const tokens = (n: number | null) => n === null ? '—' : n.toLocaleString();
  const rows = data.byModel.filter(m => m.cache_read_tokens !== null || m.cache_write_tokens !== null);
  return (
    <section aria-label="Prompt caching" className="min-w-0 overflow-hidden rounded-lg border bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 pt-4">
        <h2 className="font-semibold text-gray-900">Prompt caching</h2>
        {showCost && <span className="text-xs text-gray-600">
          Savings calculated for {data.cache_priced_calls.toLocaleString()} of {data.total_calls.toLocaleString()} calls
        </span>}
      </div>
      <dl className={`admin-stats grid grid-cols-2 gap-4 px-5 py-4 tabular-nums ${showCost ? 'lg:grid-cols-4' : ''}`}>
        <div><dt className="text-xs text-gray-600">Cache reads · tokens</dt>
          <dd className="mt-1 text-lg font-semibold">{tokens(data.cache_read_tokens)}</dd></div>
        <div><dt className="text-xs text-gray-600">Cache writes · tokens</dt>
          <dd className="mt-1 text-lg font-semibold">{tokens(data.cache_write_tokens)}</dd></div>
        {showCost && <>
          <div><dt className="text-xs text-gray-600">Cost with caching</dt>
            <dd className="mt-1 text-lg font-semibold">{cacheMoney(net)}</dd>
            {baseline !== null && <dd className="text-xs text-gray-600">{cacheMoney(baseline)} without caching</dd>}</div>
          <div><dt className="text-xs text-gray-600">Net savings</dt>
            <dd className={`mt-1 text-lg font-semibold ${(savings ?? 0) < 0 ? 'text-amber-800' : 'text-emerald-700'}`}>
              {cacheMoney(savings)}
            </dd>
            {savings !== null && baseline !== null && baseline > 0 && <dd className="text-xs text-gray-600">
              {(100 * Math.abs(savings) / baseline).toFixed(1)}% {savings < 0 ? 'extra cost' : 'saved'}
            </dd>}
          </div>
        </>}
      </dl>
      {rows.length > 0 && <div className="overflow-x-auto">
        <table className="admin-records w-full text-right text-sm tabular-nums">
          <thead className="bg-gray-50 text-xs text-gray-600"><tr>
            <th className="px-2 sm:px-5 py-2 text-left">Model</th><th className="px-2 sm:px-5 py-2">Reads</th>
            <th className="px-2 sm:px-5 py-2">Writes</th>{showCost && <th className="px-2 sm:px-5 py-2">Net savings</th>}
          </tr></thead>
          <tbody>{rows.map(m => <tr key={m.model} className="border-t">
            <td data-title className="px-2 sm:px-5 py-2 text-left [overflow-wrap:anywhere] font-mono text-xs">{m.model}</td>
            <td data-label="Reads" className="px-2 sm:px-5 py-2">{tokens(m.cache_read_tokens)}</td>
            <td data-label="Writes" className="px-2 sm:px-5 py-2">{tokens(m.cache_write_tokens)}</td>
            {showCost && <td data-label="Net savings" className="px-2 sm:px-5 py-2">
              {cacheMoney(m.cache_savings_usd)}
              {m.cache_priced_calls > 0 && m.cache_priced_calls < m.call_count && (
                <span className="block text-xs text-gray-600">{m.cache_priced_calls} of {m.call_count} calls</span>
              )}
            </td>}
          </tr>)}</tbody>
        </table>
      </div>}
      <div className="space-y-1 border-t px-5 py-3 text-xs leading-5 text-gray-600">
        <p>Counts include reported tokens only. A dash means data is unavailable.</p>
        {showCost && <p>Estimates use reported reads and writes at configured rates, including write premiums.
          Negative savings mean writes cost more than reads saved. Only calls with complete cache pricing and usage enter this comparison.</p>}
        {showCost && data.incomplete_calls > 0 && <p className="text-amber-800">
          Overall cost is incomplete for {data.incomplete_calls.toLocaleString()} calls with missing usage or pricing.
        </p>}
      </div>
    </section>
  );
}

function SummaryCard({
  label,
  value,
  detail,
}: {
  label: string;
  value: string;
  detail?: string;
}) {
  return (
    <div className="bg-white rounded-lg border shadow-sm p-4">
      <p className="text-xs font-medium text-gray-500 mb-1">{label}</p>
      <p className="text-2xl font-bold text-gray-900">{value}</p>
      {detail && <p className="text-xs text-gray-400 mt-0.5">{detail}</p>}
    </div>
  );
}
