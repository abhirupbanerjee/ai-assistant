import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { getDb } from './db/kysely';
import { billingIds, billingProviders, type BillingProvider, type BillingKeySettings } from './billing-providers';
import { decryptCredentialSecret, encryptCredentialSecret, isV2Ciphertext, isVaultKekConfigured } from './credential-vault';

// Platform scope, separate from the organization BYOK and model credential tables.
// Organization zero is a vault binding only, never a tenant record.
const binding = (providerId: BillingProvider, revision: string) =>
  ({ organizationId: 0, providerId, credentialId: 'platform-billing/' + revision });

export async function billingKeySettings(): Promise<BillingKeySettings> {
  const { rows } = await sql<{ provider_id: string; revision: string; saved: boolean }>`
    SELECT provider_id, revision, secret_ciphertext IS NOT NULL AS saved FROM platform_billing_keys
  `.execute(await getDb());
  return {
    encryptionReady: isVaultKekConfigured(),
    providers: billingIds.map(id => {
      const row = rows.find(r => r.provider_id === id);
      return {
        id, saved: row?.saved ?? false, revision: row?.revision ?? null,
        fallback: process.env[billingProviders[id].env]?.trim() ? 'environment' : id === 'fireworks' ? 'platform' : 'none',
      };
    }),
  };
}

export async function resolveBillingKey(id: BillingProvider) {
  const { rows: [row] } = await sql<{
    revision: string; secret_ciphertext: string | null; dek_wrapped: string | null; aad: string | null; kek_version: number | null;
  }>`SELECT revision, secret_ciphertext, dek_wrapped, aad, kek_version
    FROM platform_billing_keys WHERE provider_id = ${id}`.execute(await getDb());
  const revision = row?.revision ?? 'initial';
  if (row && row.secret_ciphertext !== null) {
    // Never downgrade to plaintext or silently change billing accounts on decryption failure.
    if (!isV2Ciphertext(row.secret_ciphertext) || !row.dek_wrapped || !row.aad || !row.kek_version)
      throw new Error('Unreadable billing key');
    const key = decryptCredentialSecret({
      ...binding(id, revision), secretCiphertext: row.secret_ciphertext, dekWrapped: row.dek_wrapped,
      aad: row.aad, kekVersion: row.kek_version,
    });
    if (!key) throw new Error('Empty billing key');
    return { key, revision };
  }
  return { key: process.env[billingProviders[id].env]?.trim() || undefined, revision };
}

// Compare revisions atomically so a stale page cannot remove or replace a newer key.
// Clearing retains only a new cache revision, never the old key material.
export async function changeBillingKey(
  id: BillingProvider, expected: string | null, secret: string | null, actor: string,
): Promise<boolean> {
  const revision = randomUUID();
  const data = secret === null ? null : encryptCredentialSecret(secret, binding(id, revision));
  const db = await getDb();
  return db.transaction().execute(async trx => {
    await sql`SELECT id FROM providers WHERE id = ${id} FOR UPDATE`.execute(trx);
    const { rows: [row] } = await sql<{ revision: string; saved: boolean }>`
      SELECT revision, secret_ciphertext IS NOT NULL AS saved FROM platform_billing_keys WHERE provider_id = ${id}
    `.execute(trx);
    if ((row?.revision ?? null) !== expected || (!data && !row?.saved)) return false;
    await sql`INSERT INTO platform_billing_keys (provider_id, revision, secret_ciphertext, dek_wrapped, aad, kek_version)
      VALUES (${id}, ${revision}, ${data?.secretCiphertext ?? null}, ${data?.dekWrapped ?? null},
              ${data?.aad ?? null}, ${data?.kekVersion ?? null})
      ON CONFLICT (provider_id) DO UPDATE SET revision = EXCLUDED.revision,
        secret_ciphertext = EXCLUDED.secret_ciphertext, dek_wrapped = EXCLUDED.dek_wrapped,
        aad = EXCLUDED.aad, kek_version = EXCLUDED.kek_version`.execute(trx);
    const action = !data ? 'disabled' : row?.saved ? 'replaced' : 'created';
    await sql`INSERT INTO credential_audit_log (provider_id, actor_user_id, action, redacted_detail)
      VALUES (${id}, (SELECT id FROM users WHERE email = ${actor}), ${action}, 'Platform billing credential')`.execute(trx);
    return true;
  });
}
