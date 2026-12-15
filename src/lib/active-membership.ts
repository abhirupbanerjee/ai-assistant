import type { Kysely } from 'kysely';
import type { DB } from './db/db-types';
import type { MembershipRole } from './organization';

// Shared with background workers. Always use the caller's database or transaction.
export async function resolveMembershipForUserId(
  db: Kysely<DB>,
  userId: number
): Promise<{ organizationId: number | null; membershipRole: MembershipRole | null }> {
  const memberships = await db
    .selectFrom('organization_memberships')
    .select(['organization_id', 'role', 'status'])
    .where('user_id', '=', userId)
    .where('status', '=', 'active')
    // Deterministic ordering (Decision 12: exactly one org per user). For the
    // transient multi-membership case the `org_admin` row still wins below;
    // when there is no admin the lowest `organization_id` is picked instead of
    // an arbitrary, DB-order-dependent `memberships[0]`.
    .orderBy('organization_id', 'asc')
    .execute();

  if (memberships.length === 0) {
    return { organizationId: null, membershipRole: null };
  }

  const admin = memberships.find((m) => m.role === 'org_admin');
  const chosen = admin ?? memberships[0];
  return { organizationId: chosen.organization_id, membershipRole: chosen.role };
}

export async function activeOrganization(dbx: Kysely<DB>, userId: number): Promise<number | null> {
  const userRow = await dbx
    .selectFrom('users')
    .select(['role', 'active_organization_id'])
    .where('id', '=', userId)
    .executeTakeFirst();
  if (!userRow) {
    // No users row (legacy caller / race): fall back to deterministic
    // membership resolution, preserving the pre-active-org behavior.
    return (await resolveMembershipForUserId(dbx, userId)).organizationId;
  }

  if (userRow.role === 'super_admin') {
    return userRow.active_organization_id ?? null;
  }

  const activeId = userRow.active_organization_id;
  if (activeId != null) {
    const activeMembership = await dbx
      .selectFrom('organization_memberships')
      .select('organization_id')
      .where('user_id', '=', userId)
      .where('organization_id', '=', activeId)
      .where('status', '=', 'active')
      .executeTakeFirst();
    if (activeMembership) return activeId;
  }

  return (await resolveMembershipForUserId(dbx, userId)).organizationId;
}
