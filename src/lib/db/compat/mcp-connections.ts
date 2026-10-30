import { randomUUID } from 'node:crypto';
import { sql, type Selectable, type Kysely } from 'kysely';
import type { DB } from '../db-types';
import { getReadyDb as getDb } from '../kysely';
import type { McpConnectionsTable } from '../hosted-connectors-types';
import type { ConnectorPrincipal } from '@/types/hosted-connectors';
import { assertCurrentHostedActor, resolveHostedActor } from './hosted-authorization';
import { assertPrincipal, HostedConnectorError, NOTION_MCP_ISSUER, NOTION_MCP_RESOURCE,
  openConnectorSecret, requireHostedStorage, sealConnectorSecret } from '@/lib/connectors/hosted-policy';

export type McpConnection = Selectable<McpConnectionsTable>;
export function connectionSecretContext(p: ConnectorPrincipal, id: string, purpose: string) {
  assertPrincipal(p);
  return `notion_mcp:${p.organizationId}:${p.userId}:${id}:${purpose}`;
}
function guard(p: ConnectorPrincipal) { requireHostedStorage(); assertPrincipal(p); }
export async function resolveHostedPrincipal(email: string, database: () => Promise<Kysely<DB>> = getDb): Promise<ConnectorPrincipal> {
  requireHostedStorage();
  return await resolveHostedActor(await database(), email);
}
export async function getMcpConnection(p: ConnectorPrincipal, id: string, database: () => Promise<Kysely<DB>> = getDb) {
  guard(p);
  const db = await database();
  // Replacing the membership join must not open a revocation gap between
  // resolving authority and loading private credentials.
  return await db.transaction().execute(async trx => {
    await assertCurrentHostedActor(trx, p, true);
    const row = await trx.selectFrom('mcp_connections as c')
      .selectAll('c').where('c.id', '=', id)
      .where('c.owner_id', '=', p.userId).where('c.organization_id', '=', p.organizationId)
      .executeTakeFirst();
    if (!row) throw new HostedConnectorError('CONNECTION_NOT_FOUND', 404);
    return row;
  });
}
export async function listMcpConnections(p: ConnectorPrincipal) {
  guard(p);
  const db = await getDb();
  await assertCurrentHostedActor(db, p);
  // Deliberate public projection: no decrypted bundle or registration is returned.
  return await db.selectFrom('mcp_connections').select(['id', 'provider', 'status', 'remote_user_id', 'remote_workspace_id', 'generation', 'expires_at', 'updated_at'])
    .where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).orderBy('created_at', 'desc').execute();
}
/** Rate-limited per actor/org under a distributed lock; reconnect invalidates prior generations. */
export async function beginMcpConnection(p: ConnectorPrincipal, prepared: {
  existing?: McpConnection; registration: unknown; stateHash: string; sessionHash: string; context: unknown;
}, database: () => Promise<Kysely<DB>> = getDb) {
  guard(p);
  const db = await database();
  return await db.transaction().execute(async trx => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`notion-start:${p.organizationId}:${p.userId}`}, 0))`.execute(trx);
    await assertCurrentHostedActor(trx, p, true);
    await trx.deleteFrom('mcp_oauth_pending').where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId)
      .where('expires_at', '<', sql<string>`NOW()`).execute();
    // Successful preparations reserve start capacity atomically with the pending context.
    // Reconnect's per-record cooldown prevents repeatedly reusing one timestamp slot.
    const starts = await trx.selectFrom('mcp_connections').select(({ fn }) => fn.countAll<number>().as('n'))
      .where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId)
      .where('oauth_started_at', '>', sql<string>`NOW() - INTERVAL '1 minute'`).executeTakeFirstOrThrow();
    if (Number(starts.n) >= 5) throw new HostedConnectorError('OAUTH_RATE_LIMITED', 429);
    const recent = await trx.selectFrom('mcp_oauth_pending').select(({ fn }) => fn.countAll<number>().as('n'))
      .where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId)
      .where('expires_at', '>', sql<string>`NOW()`).executeTakeFirstOrThrow();
    if (Number(recent.n) >= 5) throw new HostedConnectorError('OAUTH_RATE_LIMITED', 429);
    const id = prepared.existing?.id ?? randomUUID();
    const registration = sealConnectorSecret(prepared.registration, connectionSecretContext(p, id, 'registration'));
    const context = sealConnectorSecret(prepared.context, connectionSecretContext(p, id, prepared.stateHash));
    async function savePending(row: McpConnection) {
      await trx.insertInto('mcp_oauth_pending').values({ state_hash: prepared.stateHash, connection_id: row.id,
        owner_id: p.userId, organization_id: p.organizationId, generation: row.generation, session_hash: prepared.sessionHash,
        context_ciphertext: context, expires_at: sql`NOW() + INTERVAL '10 minutes'`, consumed_at: null }).execute();
      return row;
    }
    if (prepared.existing) {
      const row = await trx.updateTable('mcp_connections').set({ status: 'pending', generation: sql`generation + 1`,
        grant_ciphertext: null, expires_at: null, refresh_lease: null, refresh_lease_until: null,
        registration_ciphertext: registration, oauth_started_at: sql`NOW()`, updated_at: sql`NOW()` })
        .where('id', '=', id).where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId)
        .where('generation', '=', prepared.existing.generation).where('token_revision', '=', prepared.existing.token_revision)
        .where(eb => eb.or([eb('oauth_started_at', 'is', null), eb('oauth_started_at', '<', sql<string>`NOW() - INTERVAL '1 minute'`)]))
        .returningAll().executeTakeFirst();
      if (!row) throw new HostedConnectorError('CONNECTION_BUSY_OR_MISSING');
      return await savePending(row);
    }
    const total = await trx.selectFrom('mcp_connections').select(({ fn }) => fn.countAll<number>().as('n'))
      .where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).executeTakeFirstOrThrow();
    if (Number(total.n) >= 20) throw new HostedConnectorError('CONNECTION_LIMIT', 429);
    const row = await trx.insertInto('mcp_connections').values({ id, owner_id: p.userId, organization_id: p.organizationId,
      provider: 'notion_mcp', resource: NOTION_MCP_RESOURCE, issuer: NOTION_MCP_ISSUER, status: 'pending',
      remote_user_id: null, remote_workspace_id: null, registration_ciphertext: registration, grant_ciphertext: null,
      expires_at: null, refresh_lease: null, refresh_lease_until: null, oauth_started_at: sql`NOW()` }).returningAll().executeTakeFirstOrThrow();
    return await savePending(row);
  });
}
export async function saveMcpRegistration(p: ConnectorPrincipal, row: McpConnection, registration: unknown) {
  guard(p);
  const db = await getDb();
  await assertCurrentHostedActor(db, p);
  const result = await db.updateTable('mcp_connections').set({ registration_ciphertext: sealConnectorSecret(registration, connectionSecretContext(p, row.id, 'registration')) })
    .where('id', '=', row.id).where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId)
    .where('generation', '=', row.generation).where('status', '=', 'pending').executeTakeFirst();
  if (!result.numUpdatedRows) throw new HostedConnectorError('STALE_CONNECTION');
}
export async function saveMcpPending(p: ConnectorPrincipal, row: McpConnection, stateHash: string, sessionHash: string, context: unknown) {
  guard(p);
  const db = await getDb();
  const ciphertext = sealConnectorSecret(context, connectionSecretContext(p, row.id, stateHash));
  await db.transaction().execute(async trx => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`notion-start:${p.organizationId}:${p.userId}`}, 0))`.execute(trx);
    await assertCurrentHostedActor(trx, p, true);
    const recent = await trx.selectFrom('mcp_oauth_pending').select(({ fn }) => fn.countAll<number>().as('n'))
      .where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId)
      .where('expires_at', '>', sql<string>`NOW()`).executeTakeFirstOrThrow();
    if (Number(recent.n) >= 5) throw new HostedConnectorError('OAUTH_RATE_LIMITED', 429);
    const current = await trx.selectFrom('mcp_connections').select('id').where('id', '=', row.id)
      .where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId)
      .where('generation', '=', row.generation).where('status', '=', 'pending').executeTakeFirst();
    if (!current) throw new HostedConnectorError('STALE_CONNECTION');
    await trx.insertInto('mcp_oauth_pending').values({ state_hash: stateHash, connection_id: row.id, owner_id: p.userId,
      organization_id: p.organizationId, generation: row.generation, session_hash: sessionHash,
      context_ciphertext: ciphertext, expires_at: sql`NOW() + INTERVAL '10 minutes'`, consumed_at: null }).execute();
  });
}
export async function consumeMcpPending<T>(p: ConnectorPrincipal, stateHash: string, sessionHash: string, database: () => Promise<Kysely<DB>> = getDb) {
  guard(p);
  const db = await database();
  const row = await db.transaction().execute(async trx => {
    await assertCurrentHostedActor(trx, p, true);
    const pending = await trx.selectFrom('mcp_oauth_pending').selectAll()
      .where('state_hash', '=', stateHash).where('session_hash', '=', sessionHash)
      .where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId)
      .where('expires_at', '>', sql<string>`NOW()`).where('consumed_at', 'is', null).forUpdate().executeTakeFirst();
    if (!pending) return;
    // Keep the bounded rate-limit/replay tombstone, not the verifier/client credentials.
    await trx.updateTable('mcp_oauth_pending').set({ consumed_at: sql`NOW()`, context_ciphertext: '' })
      .where('state_hash', '=', stateHash).execute();
    return pending;
  });
  if (!row) throw new HostedConnectorError('INVALID_OAUTH_STATE', 400);
  const connection = await getMcpConnection(p, row.connection_id, database);
  if (connection.generation !== row.generation || connection.status !== 'pending') throw new HostedConnectorError('STALE_CONNECTION');
  return { connection, context: openConnectorSecret<T>(row.context_ciphertext, connectionSecretContext(p, connection.id, stateHash)) };
}
export async function persistMcpGrant(p: ConnectorPrincipal, row: McpConnection, grant: unknown,
  identity: { userId: string; workspaceId: string } | null, expiresAt: string | null, lease?: string) {
  guard(p);
  if (row.remote_user_id && (!identity || identity.userId !== row.remote_user_id || identity.workspaceId !== row.remote_workspace_id)) {
    // Explicit reconnect is not permission to silently replace a different remote account/workspace.
    throw new HostedConnectorError('REMOTE_IDENTITY_CHANGED_NEW_CONNECTION_REQUIRED');
  }
  const db = await getDb();
  await assertCurrentHostedActor(db, p);
  let query = db.updateTable('mcp_connections').set({ grant_ciphertext: sealConnectorSecret(grant, connectionSecretContext(p, row.id, 'grant')),
    expires_at: expiresAt, status: identity ? 'connected' : 'identity_unresolved',
    remote_user_id: identity?.userId ?? null, remote_workspace_id: identity?.workspaceId ?? null,
    token_revision: sql`token_revision + 1`, generation: sql`generation + 1`,
    refresh_lease: null, refresh_lease_until: null, updated_at: sql`NOW()` })
    .where('id', '=', row.id).where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId)
    .where('generation', '=', row.generation).where('token_revision', '=', row.token_revision);
  query = lease ? query.where('refresh_lease', '=', lease).where('refresh_lease_until', '>', sql<string>`NOW()`)
    : query.where('status', '=', 'pending');
  const result = await query.returningAll().executeTakeFirst();
  if (!result) throw new HostedConnectorError('STALE_CONNECTION');
  return result;
}
export async function claimMcpRefresh(p: ConnectorPrincipal, row: McpConnection, lease: string) {
  guard(p);
  const db = await getDb();
  await assertCurrentHostedActor(db, p);
  // Expired lease is NOT reclaimed: the provider may already have rotated the token.
  return await db.updateTable('mcp_connections').set({ refresh_lease: lease, refresh_lease_until: sql`NOW() + INTERVAL '45 seconds'` })
    .where('id', '=', row.id).where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId)
    .where('generation', '=', row.generation).where('token_revision', '=', row.token_revision)
    .where('status', 'in', ['connected', 'identity_unresolved']).where('refresh_lease', 'is', null)
    .returningAll().executeTakeFirst();
}
export async function invalidateMcpConnection(p: ConnectorPrincipal, id: string, status: 'disconnected' | 'reconnect_required', generation?: number) {
  guard(p);
  const db = await getDb();
  let query = db.updateTable('mcp_connections').set({ status, grant_ciphertext: null, expires_at: null,
    generation: sql`generation + 1`, refresh_lease: null, refresh_lease_until: null, updated_at: sql`NOW()` })
    .where('id', '=', id).where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId);
  if (generation !== undefined) query = query.where('generation', '=', generation);
  await query.execute();
}
