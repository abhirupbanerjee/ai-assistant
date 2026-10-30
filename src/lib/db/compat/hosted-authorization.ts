import type { Kysely } from 'kysely';
import type { DB } from '../db-types';
import type { ConnectorPrincipal } from '@/types/hosted-connectors';
import { resolveActiveOrganizationIdByUserId } from '@/lib/org-membership';
import { assertPrincipal, HostedConnectorError } from '@/lib/connectors/hosted-policy';

/** Private connector data never uses the legacy default-organization fallback.
 * Transactions may freeze the actor, active memberships and resolved organization
 * through commit, including implicit super-admin representation without a membership.
 */
async function currentActor(db: Kysely<DB>, userId: number, locked: boolean) {
  let uq = db.selectFrom('users').select(['id', 'email', 'role', 'active_organization_id']).where('id', '=', userId);
  if (locked) uq = uq.forShare();
  const user = await uq.executeTakeFirst();
  if (!user) throw new HostedConnectorError('ACTIVE_ORGANIZATION_REQUIRED', 403);
  if (locked && user.role !== 'super_admin') {
    await db.selectFrom('organization_memberships').select('organization_id').where('user_id', '=', userId)
      .where('status', '=', 'active').orderBy('organization_id').forShare().execute();
  }
  const organizationId = await resolveActiveOrganizationIdByUserId(userId, db);
  if (organizationId == null) throw new HostedConnectorError('ACTIVE_ORGANIZATION_REQUIRED', 403);
  // Also lock the exact resolved row: a new membership could have been inserted
  // between the initial lock scan and resolution under READ COMMITTED.
  if (locked && user.role !== 'super_admin') {
    const membership = await db.selectFrom('organization_memberships').select('organization_id')
      .where('user_id', '=', userId).where('organization_id', '=', organizationId).where('status', '=', 'active')
      .forShare().executeTakeFirst();
    if (!membership) throw new HostedConnectorError('ACTIVE_ORGANIZATION_REQUIRED', 403);
  }
  let oq = db.selectFrom('organizations').select('id').where('id', '=', organizationId).where('status', '=', 'active');
  if (locked) oq = oq.forShare();
  if (!await oq.executeTakeFirst()) throw new HostedConnectorError('ACTIVE_ORGANIZATION_REQUIRED', 403);
  return { ...user, organizationId };
}

export async function resolveHostedActor(db: Kysely<DB>, email: string): Promise<ConnectorPrincipal> {
  const user = await db.selectFrom('users').select('id').where('email', '=', email.toLowerCase()).executeTakeFirst();
  if (!user) throw new HostedConnectorError('ACTIVE_ORGANIZATION_REQUIRED', 403);
  const actor = await currentActor(db, user.id, false);
  return { userId: actor.id, organizationId: actor.organizationId };
}

export async function assertCurrentHostedActor(db: Kysely<DB>, p: ConnectorPrincipal, locked = false) {
  assertPrincipal(p);
  const actor = await currentActor(db, p.userId, locked);
  if (actor.organizationId !== p.organizationId) throw new HostedConnectorError('ACTIVE_ORGANIZATION_REQUIRED', 403);
  return actor;
}

/** Read grants are personal subscriptions, not management or provider-write rights. */
export async function assertHostedCategoryAccess(db: Kysely<DB>, p: ConnectorPrincipal, categoryId: number,
  permission: 'read' | 'manage', locked = false) {
  if (!Number.isSafeInteger(categoryId) || categoryId <= 0) throw new HostedConnectorError('INVALID_CATEGORY', 400);
  const actor = await assertCurrentHostedActor(db, p, locked);
  let cq = db.selectFrom('categories').select(['id', 'created_by']).where('id', '=', categoryId).where('organization_id', '=', p.organizationId);
  if (locked) cq = cq.forShare();
  const category = await cq.executeTakeFirst();
  if (category) {
    if (['admin', 'super_admin'].includes(actor.role) && category.created_by === actor.email) return;
    if (actor.role === 'superuser') {
      let aq = db.selectFrom('super_user_categories').select('category_id').where('user_id', '=', p.userId).where('category_id', '=', categoryId);
      if (locked) aq = aq.forShare();
      if (await aq.executeTakeFirst()) return;
    }
    if (permission === 'read' && actor.role === 'user') {
      let sq = db.selectFrom('user_subscriptions').select('category_id').where('user_id', '=', p.userId)
        .where('category_id', '=', categoryId).where('is_active', '=', 1);
      if (locked) sq = sq.forShare();
      if (await sq.executeTakeFirst()) return;
    }
  }
  throw new HostedConnectorError('CATEGORY_GRANT_FORBIDDEN', 403);
}
