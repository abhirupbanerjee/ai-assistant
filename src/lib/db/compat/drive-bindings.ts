import { randomUUID } from 'node:crypto';
import type { Selectable } from 'kysely';
import { getReadyDb } from '../kysely';
import type { DriveBinding, DriveBindingAccount, DriveBindingsTable, DriveProvider, SaveDriveBindingInput } from '../drive-bindings-types';
import type { ConnectorPrincipal } from '@/types/hosted-connectors';
import { assertPrincipal, connectorDigest, HostedConnectorError, requireHostedStorage } from '@/lib/connectors/hosted-policy';
import { assertDriveEncryption, driveAccountFingerprint, driveAccountProvider, ownedDriveAccount,
  publicDriveAccount, resolveDriveBindingToken, type DriveAccountRow } from '@/lib/connectors/drive-accounts';
import { normalizeDriveResource } from '@/lib/connectors/drive-reader';
import { refreshAccessToken } from '@/lib/connectors/token-refresh';
import { encrypt } from '@/lib/encryption';
import { assertKnowledgeCategory, listKnowledgeCategories } from './knowledge-read';
import { assertCurrentHostedActor } from './hosted-authorization';

export type { DriveBinding, DriveBindingAccount, DriveProvider, SaveDriveBindingInput } from '../drive-bindings-types';

/** Numeric principal AND the currently resolved active organization; never trust a captured role/email. */
async function actor(p: ConnectorPrincipal) {
  requireHostedStorage(); assertPrincipal(p);
  const db = await getReadyDb();
  return await assertCurrentHostedActor(db, p);
}
/** Same explicit Function API category links and active/untested status as the legacy adapter.
 * Neither a category override nor a connected user account may bypass a globally disabled tool.
 * Registration names are defined by connector-registry/provider-meta, not caller-controlled URLs.
 */
async function providerAvailable(provider: DriveProvider, categoryId: number) {
  driveAccountProvider(provider);
  const db = await getReadyDb();
  const global = await db.selectFrom('tool_configs').select('is_enabled').where('tool_name', '=', 'function_api').executeTakeFirst();
  if (global?.is_enabled !== 1) return false;
  const override = await db.selectFrom('category_tool_configs').select('is_enabled').where('category_id', '=', categoryId)
    .where('tool_name', '=', 'function_api').executeTakeFirst();
  if (override?.is_enabled === 0) return false;
  const config = await db.selectFrom('function_api_configs as f').innerJoin('function_api_categories as fc', 'fc.api_id', 'f.id')
    .select('f.id').where('fc.category_id', '=', categoryId).where('f.is_enabled', '=', 1)
    .where('f.status', 'in', ['active', 'untested'])
    .where('f.name', '=', provider === 'google_drive' ? 'Google Drive Connector' : 'OneDrive Connector').executeTakeFirst();
  return !!config;
}
async function authority(p: ConnectorPrincipal, provider: DriveProvider, categoryId: number) {
  const user = await actor(p);
  await assertKnowledgeCategory(p, categoryId);
  if (!await providerAvailable(provider, categoryId)) throw new HostedConnectorError('DRIVE_PROVIDER_DISABLED', 403);
  return user;
}
async function account(p: ConnectorPrincipal, provider: DriveProvider, accountId: string) {
  const user = await actor(p);
  const db = await getReadyDb();
  const row = await db.selectFrom('user_connected_accounts').selectAll().where('id', '=', accountId)
    .where('user_email', '=', user.email).where('provider', '=', driveAccountProvider(provider)).executeTakeFirst();
  ownedDriveAccount(row, user.email, provider, accountId);
  return { row: row!, ownerEmail: user.email };
}
function mapBinding(row: Selectable<DriveBindingsTable>): DriveBinding {
  return { id: row.id, revision: row.revision, provider: row.provider, categoryId: row.category_id,
    resourceIds: JSON.parse(row.resource_ids) as string[], accountId: row.account_id, accountFingerprint: row.account_fingerprint };
}
async function stored(p: ConnectorPrincipal, id: string) {
  await actor(p);
  const db = await getReadyDb();
  const row = await db.selectFrom('drive_bindings').selectAll().where('id', '=', id)
    .where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).executeTakeFirst();
  if (!row) throw new HostedConnectorError('DRIVE_BINDING_NOT_FOUND', 404);
  return mapBinding(row);
}
function resources(provider: DriveProvider, ids: string[]) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 12) throw new HostedConnectorError('DRIVE_INVALID_RESOURCES', 400);
  let normalized: string[];
  try { normalized = ids.map(id => normalizeDriveResource(provider, id)); }
  catch { throw new HostedConnectorError('DRIVE_INVALID_RESOURCES', 400); }
  if (new Set(normalized).size !== normalized.length) throw new HostedConnectorError('DRIVE_DUPLICATE_RESOURCES', 400);
  return normalized;
}

/** Includes stale fingerprints so the owner can explicitly rebind; never conveys liveness. */
export async function listDriveBindings(p: ConnectorPrincipal): Promise<DriveBinding[]> {
  await actor(p);
  const db = await getReadyDb();
  const categories = new Set((await listKnowledgeCategories(p)).map(c => c.id));
  const rows = await db.selectFrom('drive_bindings').selectAll().where('owner_id', '=', p.userId)
    .where('organization_id', '=', p.organizationId).orderBy('id').execute();
  const result: DriveBinding[] = [];
  for (const row of rows) {
    if (!categories.has(row.category_id)) continue;
    await assertKnowledgeCategory(p, row.category_id);
    if (await providerAvailable(row.provider, row.category_id)) result.push(mapBinding(row));
  }
  return result;
}

export async function listDriveBindingAccounts(p: ConnectorPrincipal): Promise<DriveBindingAccount[]> {
  const user = await actor(p);
  const db = await getReadyDb();
  const categories = await listKnowledgeCategories(p);
  const available = new Set<DriveProvider>();
  for (const category of categories) {
    await assertKnowledgeCategory(p, category.id);
    for (const provider of ['google_drive', 'onedrive'] as const) {
      if (await providerAvailable(provider, category.id)) available.add(provider);
    }
  }
  const rows = await db.selectFrom('user_connected_accounts').selectAll().where('user_email', '=', user.email)
    .where('provider', 'in', ['google', 'microsoft']).where('revoked', '=', false).orderBy('id').execute();
  const result: DriveBindingAccount[] = [];
  for (const row of rows) {
    const view = publicDriveAccount(row);
    if (!available.has(view.provider)) continue;
    try { ownedDriveAccount(row, user.email, view.provider, row.id); }
    catch (error) {
      if (error instanceof HostedConnectorError && error.code === 'DRIVE_RECONNECT_REQUIRED') continue;
      throw error;
    }
    result.push(view);
  }
  return result;
}

export async function saveDriveBinding(p: ConnectorPrincipal, input: SaveDriveBindingInput,
  id?: string, expectedRevision?: number): Promise<DriveBinding> {
  await authority(p, input.provider, input.categoryId);
  if (typeof input.accountId !== 'string' || !input.accountId || input.accountId.length > 200) {
    throw new HostedConnectorError('DRIVE_INVALID_ACCOUNT', 400);
  }
  const resourceIds = resources(input.provider, input.resourceIds);
  const current = await account(p, input.provider, input.accountId);
  const fingerprint = driveAccountFingerprint(current.row);
  const db = await getReadyDb();
  if (id !== undefined) {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision! <= 0) throw new HostedConnectorError('BINDING_REVISION_REQUIRED', 400);
    const previous = await stored(p, id);
    await authority(p, previous.provider, previous.categoryId);
    const row = await db.updateTable('drive_bindings').set({ provider: input.provider, category_id: input.categoryId,
      resource_ids: JSON.stringify(resourceIds), account_id: input.accountId, account_fingerprint: fingerprint,
      revision: expectedRevision! + 1, updated_at: new Date().toISOString() })
      .where('id', '=', id).where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId)
      .where('revision', '=', expectedRevision!).returningAll().executeTakeFirst();
    if (!row) throw new HostedConnectorError('BINDING_REVISION_CHANGED');
    return mapBinding(row);
  }
  if (expectedRevision !== undefined) throw new HostedConnectorError('BINDING_REVISION_INVALID', 400);
  const row = await db.insertInto('drive_bindings').values({ id: randomUUID(), owner_id: p.userId,
    organization_id: p.organizationId, provider: input.provider, category_id: input.categoryId, revision: 1,
    resource_ids: JSON.stringify(resourceIds), account_id: input.accountId, account_fingerprint: fingerprint })
    .returningAll().executeTakeFirstOrThrow();
  return mapBinding(row);
}

export async function assertDriveBindingLive(p: ConnectorPrincipal, id: string, revision?: number): Promise<DriveBinding> {
  const binding = await stored(p, id);
  if (revision !== undefined && revision !== binding.revision) throw new HostedConnectorError('BINDING_REVISION_CHANGED');
  await authority(p, binding.provider, binding.categoryId);
  if (connectorDigest(resources(binding.provider, binding.resourceIds)) !== connectorDigest(binding.resourceIds)) {
    throw new HostedConnectorError('DRIVE_INVALID_RESOURCES', 400);
  }
  const current = await account(p, binding.provider, binding.accountId);
  if (driveAccountFingerprint(current.row) !== binding.accountFingerprint) throw new HostedConnectorError('DRIVE_REBIND_REQUIRED');
  return binding;
}

/** The only token bridge: reload owned state, never consume a caller-supplied account/token or cache.
 * refreshAccessToken is the existing token-refresh exchange. Do NOT use refreshAndPersist here:
 * its email/provider upsert could resurrect a revoked/deleted account and allows plaintext fallback.
 * Rotation intentionally invalidates this binding; the user must save it again with its current revision.
 */
export async function getDriveBindingToken(p: ConnectorPrincipal, binding: DriveBinding): Promise<string> {
  const current = async () => {
    const live = await assertDriveBindingLive(p, binding.id, binding.revision);
    if (connectorDigest(live) !== connectorDigest(binding)) throw new HostedConnectorError('BINDING_SCOPE_CHANGED');
    return account(p, live.provider, live.accountId);
  };
  return resolveDriveBindingToken(binding, { current, refresh: async (owned, before: DriveAccountRow) => {
    const refreshed = await refreshAccessToken(owned.provider, owned.refreshToken!);
    // Recheck all current authority after network I/O, before any write. Strict encryption never falls back.
    await current(); assertDriveEncryption();
    const db = await getReadyDb();
    const result = await db.updateTable('user_connected_accounts').set({ access_token: encrypt(refreshed.accessToken),
      refresh_token: refreshed.refreshToken ? encrypt(refreshed.refreshToken) : before.refresh_token,
      token_expiry: refreshed.tokenExpiry ?? null, scopes: refreshed.scopes ?? before.scopes,
      updated_at: new Date().toISOString(), last_error: null })
      .where('id', '=', before.id).where('user_email', '=', owned.userEmail).where('provider', '=', owned.provider)
      .where('revoked', '=', false).where('updated_at', '=', before.updated_at)
      .where('access_token', before.access_token === null ? 'is' : '=', before.access_token)
      .where('refresh_token', before.refresh_token === null ? 'is' : '=', before.refresh_token)
      .where('token_expiry', before.token_expiry === null ? 'is' : '=', before.token_expiry)
      .where('scopes', '=', before.scopes).executeTakeFirst();
    if (Number(result.numUpdatedRows) !== 1) throw new HostedConnectorError('DRIVE_REBIND_REQUIRED');
  } });
}
