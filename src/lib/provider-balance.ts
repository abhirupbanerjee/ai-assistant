/** Platform account reports. Never send a tenant or inference key to an admin endpoint. */
import { z } from 'zod';
import { resolveBillingKey } from './billing-credentials';
import { billingProviders, type BillingProvider } from './billing-providers';
import { getDb } from './db/kysely';
import { resolvePlatformProviderCredential } from './provider-credential';
import { DEFAULT_MOONSHOT_BASE_URL } from './moonshot-config';
import { getRedisClient } from './redis';

const providerNames = {
  openai: 'OpenAI', anthropic: 'Anthropic (Claude)', fireworks: 'Fireworks AI',
  deepseek: 'DeepSeek', moonshot: 'Moonshot AI', mistral: 'Mistral',
};
type Provider = keyof typeof providerNames;
export const reportingProviders = Object.keys(providerNames) as Provider[];
export const externalReports = {
  gemini: 'Check AI Studio or Google Cloud Billing for account charges and credits.',
  'ollama-cloud': 'Check usage and credits in the Ollama account.',
  ollama: 'Infrastructure costs are outside the token log.',
};

interface Wallet {
  currency: string;
  balance: number;
  credits?: number;
  cash?: number;
}

export interface ProviderBalance {
  providerId: Provider;
  providerName: string;
  dataType: 'balance' | 'spend' | 'usage';
  accountCalls?: number;
  balance: number | null;
  currency: string;
  usageThisMonth: number | null;
  wallets?: Wallet[];
  lastUpdated: string;
  error?: string;
}

class ReportError extends Error {}

const decimal = z.union([z.number(), z.string().regex(/^-?\d+(?:\.\d+)?$/)]).transform(Number).pipe(z.number().finite());
const currency = z.string().regex(/^[a-z]{3}$/i).transform(v => v.toUpperCase());
const usd = currency.refine(v => v === 'USD');
const report = z.object({
  data: z.array(z.object({ results: z.array(z.unknown()) })),
  has_more: z.boolean(),
  next_page: z.string().nullable().optional(),
});
const openAIAmount = z.object({ amount: z.object({ value: decimal, currency: usd }) });
const claudeAmount = z.object({ amount: decimal, currency: usd.optional() });

async function request(url: URL, headers: Record<string, string>, setting: string, signal: AbortSignal, body?: string) {
  const res = await fetch(url, { headers, ...(body ? { method: 'POST', body } : {}), cache: 'no-store', redirect: 'error', signal });
  // Provider error bodies may echo credentials. Only expose safe diagnostics.
  if (res.status === 401) throw new ReportError(`Key rejected (401). Check or replace ${setting}.`);
  if (res.status === 403) throw new ReportError(`Billing access denied (403). Check permissions for ${setting}.`);
  if (res.status === 429) throw new ReportError('Rate limited (429). Try again later.');
  if (!res.ok) throw new ReportError(`Provider request failed (HTTP ${res.status}).`);
  return res.json();
}

async function organizationSpend(id: 'openai' | 'anthropic', key: string, start: Date, now: Date, signal: AbortSignal) {
  const setting = billingProviders[id].env;
  const url = new URL(id === 'openai' ? 'https://api.openai.com/v1/organization/costs'
    : 'https://api.anthropic.com/v1/organizations/cost_report');
  const headers: Record<string, string> = id === 'openai' ? { Authorization: 'Bearer ' + key }
    : { 'x-api-key': key, 'anthropic-version': '2023-06-01' };
  const range: Record<string, string> = id === 'openai'
    ? { start_time: String(start.getTime() / 1000), end_time: String(Math.floor(now.getTime() / 1000)) }
    : { starting_at: start.toISOString(), ending_at: now.toISOString() };
  url.search = new URLSearchParams({ ...range, bucket_width: '1d', limit: '31' }).toString();
  let total = 0;
  const seen = new Set<string>();
  for (;;) {
    const page = report.parse(await request(url, headers, setting, signal));
    for (const bucket of page.data) {
      for (const row of bucket.results) {
        // Anthropic reports fractional US cents. OpenAI reports dollars.
        total += id === 'openai' ? openAIAmount.parse(row).amount.value : claudeAmount.parse(row).amount / 100;
      }
    }
    if (!page.has_more) return total;
    if (!page.next_page || seen.has(page.next_page) || seen.size >= 31)
      throw new ReportError('Incomplete billing report. Refresh to retry.');
    seen.add(page.next_page);
    url.searchParams.set('page', page.next_page);
  }
}

const fireworksReport = z.object({
  lineItems: z.array(z.object({
    totalCost: z.object({
      currencyCode: usd, units: decimal.optional(), nanos: z.number().int().min(-999999999).max(999999999).optional(),
    }).refine(v => v.units !== undefined || v.nanos !== undefined),
  })),
});

// Mistral's detailed usage aggregates count distinct calls across the full
// interval. Quantities may mix tokens, pages and audio. They are never USD.
async function mistralCalls(key: string, start: Date, now: Date, signal: AbortSignal) {
  const raw = await request(new URL('https://api.mistral.ai/v1/admin/usage/query'),
    { 'x-api-key': key, 'Content-Type': 'application/json' }, billingProviders.mistral.env, signal,
    JSON.stringify({ start: start.toISOString(), end: now.toISOString(),
      include_aggregates: true, include_nb_api_calls: true, limit: 1 }));
  return z.object({ aggregates: z.object({ total_api_calls: z.number().int().nonnegative() }) })
    .parse(raw).aggregates.total_api_calls;
}

async function fireworksSpend(start: Date, now: Date, signal: AbortSignal, dedicated?: string) {
  const apiKey = dedicated ?? (await resolvePlatformProviderCredential(await getDb(), 'fireworks')).apiKey;
  if (!apiKey) throw new ReportError('Configure a Fireworks billing or platform API key.');
  const setting = dedicated ? 'the Fireworks billing key' : 'the Fireworks platform key';
  const headers = { Authorization: 'Bearer ' + apiKey };
  let account = process.env.FIREWORKS_ACCOUNT_ID?.trim();
  if (!account) {
    const accounts = z.object({
      accounts: z.array(z.object({ name: z.string() })), nextPageToken: z.string().optional(),
    }).parse(await request(new URL('https://api.fireworks.ai/v1/accounts'), headers, setting, signal));
    if (accounts.accounts.length === 1 && !accounts.nextPageToken)
      account = /^accounts\/([\w-]+)$/.exec(accounts.accounts[0].name)?.[1];
  }
  if (!account || !/^[\w-]+$/.test(account)) throw new ReportError('Set FIREWORKS_ACCOUNT_ID to select a billing account.');
  const url = new URL(`https://api.fireworks.ai/v1/accounts/${account}/billing/summary`);
  // Only dates count and endTime is exclusive. Include today's available charges.
  const end = new Date(now);
  end.setUTCHours(24, 0, 0, 0);
  url.search = new URLSearchParams({ startTime: start.toISOString(), endTime: end.toISOString() }).toString();
  const raw = await request(url, headers, setting, signal);
  return fireworksReport.parse(raw).lineItems.reduce((sum, { totalCost }) =>
    sum + (totalCost.units ?? 0) + (totalCost.nanos ?? 0) / 1e9, 0);
}

const deepSeekWallets = z.object({
  balance_infos: z.array(z.object({
    currency, total_balance: decimal, granted_balance: decimal.optional(), topped_up_balance: decimal.optional(),
  })).min(1),
});
const moonshotWallet = z.object({
  code: z.literal(0).optional(), status: z.literal(true).optional(),
  data: z.object({ available_balance: decimal, voucher_balance: decimal.optional(), cash_balance: decimal.optional(), currency: currency.optional() }),
});

async function wallets(id: 'deepseek' | 'moonshot', signal: AbortSignal): Promise<Wallet[]> {
  const { apiKey, apiBase } = await resolvePlatformProviderCredential(await getDb(), id);
  if (!apiKey) throw new ReportError(`Configure the ${providerNames[id]} platform API key.`);
  const headers = { Authorization: 'Bearer ' + apiKey };
  const setting = 'the ' + providerNames[id] + ' platform key';
  if (id === 'deepseek') {
    const raw = await request(new URL('https://api.deepseek.com/user/balance'), headers, setting, signal);
    return deepSeekWallets.parse(raw).balance_infos.map(w => ({
      currency: w.currency, balance: w.total_balance, credits: w.granted_balance, cash: w.topped_up_balance,
    }));
  }
  const url = new URL('/v1/users/me/balance', apiBase || DEFAULT_MOONSHOT_BASE_URL);
  if (!['https://api.moonshot.ai', 'https://api.moonshot.cn', 'https://api.kimi.ai'].includes(url.origin))
    throw new ReportError('Wallet reports require a direct Moonshot endpoint.');
  const { data } = moonshotWallet.parse(await request(url, headers, setting, signal));
  return [{
    currency: data.currency ?? (url.hostname.endsWith('.cn') ? 'CNY' : 'USD'),
    balance: data.available_balance, credits: data.voucher_balance, cash: data.cash_balance,
  }];
}

async function credential(id: Provider) {
  if (id === 'deepseek' || id === 'moonshot') return { key: undefined, revision: 'platform' };
  return resolveBillingKey(id);
}

// Test a candidate against its own provider without reading or writing the shared report cache.
export function testBillingKey(id: BillingProvider, candidate?: string) {
  return readProviderReport(id, new Date(), candidate ? { key: candidate } : undefined);
}

function emptyReport(id: Provider, now: Date): ProviderBalance {
  return {
    providerId: id, providerName: providerNames[id], lastUpdated: now.toISOString(),
    dataType: id === 'mistral' ? 'usage' : id === 'deepseek' || id === 'moonshot' ? 'balance' : 'spend',
    balance: null, currency: 'USD', usageThisMonth: null,
  };
}

export async function readProviderReport(id: Provider, now: Date, active?: { key?: string }): Promise<ProviderBalance> {
  const result = emptyReport(id, now);
  const signal = AbortSignal.timeout(15_000);
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  try {
    if (id === 'deepseek' || id === 'moonshot') {
      result.wallets = await wallets(id, signal);
      result.balance = result.wallets[0].balance;
      result.currency = result.wallets[0].currency;
    } else {
      const { key } = active ?? await credential(id);
      if (id === 'fireworks') result.usageThisMonth = await fireworksSpend(start, now, signal, key);
      else if (!key) throw new ReportError(`Set ${billingProviders[id].env} or add an admin key in Platform Credentials.`);
      else if (id === 'mistral') result.accountCalls = await mistralCalls(key, start, now, signal);
      else result.usageThisMonth = await organizationSpend(id, key, start, now, signal);
      result.balance = result.usageThisMonth;
    }
  } catch (err) {
    result.error = err instanceof ReportError ? err.message
      : err instanceof z.ZodError || err instanceof SyntaxError ? 'Unexpected billing response. Amount unavailable.'
      : signal.aborted ? 'Report timed out. Refresh to retry.' : 'Could not retrieve this report. Check connectivity and configuration.';
  }
  return result;
}

export async function getProviderBalance(id: Provider, refresh = false, now = new Date()) {
  let active;
  try {
    active = await credential(id);
  } catch {
    return { ...emptyReport(id, now), error: 'Could not read the billing key. Check credential storage and encryption.' };
  }
  const key = `provider-balance:v3:${id}:${active.revision}:${now.toISOString().slice(0, 7)}`;
  if (!refresh) {
    try {
      const cached = await (await getRedisClient()).get(key);
      if (cached) return JSON.parse(cached) as ProviderBalance;
    } catch { /* Cache is optional. */ }
  }
  const result = await readProviderReport(id, now, active);
  try {
    await (await getRedisClient()).setEx(key, result.error ? 60 : 600, JSON.stringify(result));
  } catch { /* Cache is optional. */ }
  return result;
}
