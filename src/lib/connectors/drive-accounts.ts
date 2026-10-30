import { createHash } from 'node:crypto';
import { decrypt } from '@/lib/encryption';
import type { ConnectedAccount } from '@/types/connected-accounts';
import type { ConnectorPrincipal } from '@/types/hosted-connectors';
import type { DriveBinding, DriveBindingAccount, DriveProvider } from '@/lib/db/drive-bindings-types';
import { HostedConnectorError } from './hosted-policy';

export type { DriveBinding, DriveBindingAccount, DriveProvider } from '@/lib/db/drive-bindings-types';
/** Public connector entry point; database access stays in compat and is loaded only when called. */
export async function getDriveBindingToken(p: ConnectorPrincipal, binding: DriveBinding): Promise<string> {
  const db = await import('@/lib/db/compat');
  return db.getDriveBindingToken(p, binding);
}

/** Raw encrypted storage only; never pass the legacy adapter's decrypted account here. */
export interface DriveAccountRow {
  id: string; provider: string; user_email: string; display_name: string | null;
  access_token: string | null; refresh_token: string | null; scopes: string;
  token_expiry: string | null; revoked: boolean; created_at: string; updated_at: string;
}
export function driveAccountProvider(provider: DriveProvider): 'google' | 'microsoft' {
  if (provider === 'google_drive') return 'google';
  if (provider === 'onedrive') return 'microsoft';
  throw new HostedConnectorError('DRIVE_INVALID_PROVIDER', 400);
}
export function assertDriveEncryption() {
  if (!/^[a-f\d]{64}$/i.test(process.env.DATA_SOURCE_ENCRYPTION_KEY ?? '')) {
    throw new HostedConnectorError('ENCRYPTION_REQUIRED', 503);
  }
}
function openToken(value: string | null): string | undefined {
  if (value === null) return undefined;
  try {
    const token = decrypt(value);
    if (!token) throw new Error();
    return token;
  } catch { throw new HostedConnectorError('DRIVE_RECONNECT_REQUIRED'); }
}
/** Ciphertext and timestamp changes revoke consent, even if plaintext tokens happen to match. */
export function driveAccountFingerprint(row: DriveAccountRow): string {
  return createHash('sha256').update(JSON.stringify([row.id, row.provider, row.user_email,
    row.access_token, row.refresh_token, row.updated_at, row.revoked, row.token_expiry, row.scopes])).digest('hex');
}
export function ownedDriveAccount(row: DriveAccountRow | undefined, ownerEmail: string,
  provider: DriveProvider, accountId: string): ConnectedAccount {
  if (!row || row.id !== accountId || row.user_email !== ownerEmail || row.provider !== driveAccountProvider(provider)) {
    throw new HostedConnectorError('DRIVE_ACCOUNT_NOT_FOUND', 404);
  }
  if (row.revoked !== false || typeof row.updated_at !== 'string' || !Number.isFinite(Date.parse(row.updated_at))) {
    throw new HostedConnectorError('DRIVE_RECONNECT_REQUIRED');
  }
  assertDriveEncryption();
  const accessToken = openToken(row.access_token);
  const refreshToken = openToken(row.refresh_token);
  if (!accessToken) throw new HostedConnectorError('DRIVE_RECONNECT_REQUIRED');
  return { id: row.id, provider: driveAccountProvider(provider), userEmail: row.user_email,
    displayName: row.display_name ?? undefined, accessToken, refreshToken, scopes: row.scopes,
    tokenExpiry: row.token_expiry ?? undefined, revoked: false, createdAt: row.created_at, updatedAt: row.updated_at };
}
export function publicDriveAccount(row: DriveAccountRow): DriveBindingAccount {
  const provider = row.provider === 'google' ? 'google_drive' : row.provider === 'microsoft' ? 'onedrive' : undefined;
  if (!provider) throw new HostedConnectorError('DRIVE_INVALID_PROVIDER', 400);
  return { id: row.id, provider, label: row.display_name || (provider === 'google_drive' ? 'Google Drive' : 'OneDrive') };
}

export interface DriveTokenBridge {
  /** Must recheck principal, category, provider config, binding revision and account ownership on every call. */
  current(): Promise<{ row: DriveAccountRow; ownerEmail: string }>;
  /** Must use token-refresh, strict encryption and conditional persistence against the supplied row. */
  refresh(account: ConnectedAccount, row: DriveAccountRow): Promise<void>;
  now?: () => number;
}
/** No cache, service account or app-only fallback. A refresh deliberately requires explicit rebind.
 * Re-read after refresh even on error: revoked/replaced/rotated accounts must never return a token.
 */
export async function resolveDriveBindingToken(binding: DriveBinding, bridge: DriveTokenBridge): Promise<string> {
  const load = async () => {
    const current = await bridge.current();
    const account = ownedDriveAccount(current.row, current.ownerEmail, binding.provider, binding.accountId);
    if (driveAccountFingerprint(current.row) !== binding.accountFingerprint) throw new HostedConnectorError('DRIVE_REBIND_REQUIRED');
    return { row: current.row, account };
  };
  const { row, account } = await load();
  const expiry = Date.parse(account.tokenExpiry ?? '');
  if (!Number.isFinite(expiry)) throw new HostedConnectorError('DRIVE_RECONNECT_REQUIRED');
  if (expiry <= (bridge.now?.() ?? Date.now()) + 60_000) {
    if (!account.refreshToken) throw new HostedConnectorError('DRIVE_RECONNECT_REQUIRED');
    let failed = false;
    try { await bridge.refresh(account, row); } catch { failed = true; }
    await load();
    throw new HostedConnectorError(failed ? 'DRIVE_RECONNECT_REQUIRED' : 'DRIVE_REBIND_REQUIRED');
  }
  // A second authoritative read catches revocation/rotation while decrypting; never return cached state.
  const latest = await load();
  if (Date.parse(latest.account.tokenExpiry ?? '') <= (bridge.now?.() ?? Date.now())) {
    throw new HostedConnectorError('DRIVE_RECONNECT_REQUIRED');
  }
  return latest.account.accessToken!;
}
