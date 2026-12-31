import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentUser } from '@/lib/auth';
import { billingKeySettings, changeBillingKey } from '@/lib/billing-credentials';
import { billingProviders, type BillingProvider } from '@/lib/billing-providers';
import { isVaultKekConfigured } from '@/lib/credential-vault';
import { testBillingKey } from '@/lib/provider-balance';

const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
const denied = (authenticated: boolean) => reply({ error: 'Super admin access required.' }, authenticated ? 403 : 401);
const unavailable = () => reply({ error: 'Could not access billing credentials. Check server configuration.' }, 503);

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user?.isSuperAdmin) return denied(!!user);
    return reply(await billingKeySettings());
  } catch {
    return unavailable();
  }
}

const provider = z.custom<BillingProvider>(id => typeof id === 'string' && Object.hasOwn(billingProviders, id));
const secret = z.string().trim().min(8).max(2048).regex(/^[!-~]+$/);
const revision = z.string().uuid().nullable();
const mutation = z.discriminatedUnion('action', [
  z.object({ action: z.literal('test'), id: provider, key: secret.optional() }).strict(),
  z.object({ action: z.literal('save'), id: provider, key: secret, revision }).strict(),
  z.object({ action: z.literal('remove'), id: provider, revision }).strict(),
]);

export async function POST(request: Request) {
  try {
    const user = await getCurrentUser();
    if (!user?.isSuperAdmin) return denied(!!user);
    const site = request.headers.get('sec-fetch-site');
    if ((site && site !== 'same-origin') || !/^application\/json(?:;|$)/i.test(request.headers.get('content-type') ?? ''))
      return reply({ error: 'Expected a same-origin JSON request.' }, 403);
    const parsed = mutation.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return reply({ error: 'Check the provider and enter a complete key.' }, 400);
    const data = parsed.data;
    if (data.action === 'save' && !isVaultKekConfigured())
      return reply({ error: 'Configure DATA_SOURCE_ENCRYPTION_KEY before saving billing keys.' }, 503);
    if (data.action !== 'remove') {
      // Guard against pasting a recognizable secret into a different provider's row.
      if (data.key && ((data.key.startsWith('sk-ant-') && data.id !== 'anthropic') ||
        (/^sk-(admin|proj|svcacct)-/.test(data.key) && data.id !== 'openai')))
        return reply({ error: 'That key belongs to a different provider.' }, 400);
      const report = await testBillingKey(data.id, data.key);
      if (report.error) return reply({ error: report.error }, 422);
      if (data.action === 'test') return reply({ ok: true });
    }
    const changed = await changeBillingKey(data.id, data.revision, data.action === 'save' ? data.key : null, user.email);
    if (!changed) return reply({ error: 'This key changed. Reload before editing it again.' }, 409);
    return reply(await billingKeySettings());
  } catch {
    // Never return or log raw exceptions, database parameters or provider errors.
    return unavailable();
  }
}
