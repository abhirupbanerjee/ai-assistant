import { sql, type Kysely } from 'kysely';
import { getThreadCategories } from './threads';
import type { DB } from '../db-types';
import { activeOrganization } from '../../active-membership';
import { getDefaultOrganizationId } from '../../org-context';
import type { UpdateThreadRequest } from '@/types';

export class ThreadEditError extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409, message: string) {
    super(message);
  }
}

export function parseThreadEdit(body: unknown): UpdateThreadRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ThreadEditError(400, 'Provide a chat name or category selection.');
  }
  const { title, categoryIds, version } = body as UpdateThreadRequest;
  if (title === undefined && categoryIds === undefined) {
    throw new ThreadEditError(400, 'Provide a chat name or category selection.');
  }
  if (title !== undefined && (typeof title !== 'string' || !title.trim() || title.trim().length > 100
    || /[\u0000-\u001f\u007f]/.test(title.trim()))) {
    throw new ThreadEditError(400, 'Enter a chat name of 1 to 100 characters on one line.');
  }
  if (categoryIds !== undefined && (!Array.isArray(categoryIds)
    || !categoryIds.every(id => Number.isSafeInteger(id) && id > 0)
    || new Set(categoryIds).size !== categoryIds.length)) {
    throw new ThreadEditError(400, 'Invalid category selection.');
  }
  if (version !== undefined && typeof version !== 'string') {
    throw new ThreadEditError(400, 'Invalid chat version.');
  }
  return { title: title?.trim(), categoryIds, version };
}

// Use the same filter to populate the editor and to authorize a save. Never
// infer a new organization from the selected categories.
async function choices(db: Kysely<DB>, owner: number, org: number | null) {
  const active = await activeOrganization(db, owner);
  const fallback = await getDefaultOrganizationId(db);
  const scope = org ?? fallback;
  if ((active ?? fallback) !== scope) return null;
  if (scope !== null && !await db.selectFrom('organizations').select('id')
    .where('id', '=', scope).where('status', '=', 'active').executeTakeFirst()) return null;
  const user = await db.selectFrom('users').select('role').where('id', '=', owner).executeTakeFirstOrThrow();
  let query = db.selectFrom('categories as c').select(['c.id', 'c.name', 'c.slug'])
    .where(sql<boolean>`coalesce(c.organization_id, ${fallback}::integer) IS NOT DISTINCT FROM ${scope}::integer`);
  if (user.role !== 'admin' && user.role !== 'super_admin') {
    query = query.where(eb => {
      const subscribed = eb.exists(eb.selectFrom('user_subscriptions as s').select('category_id')
        .whereRef('s.category_id', '=', 'c.id').where('s.user_id', '=', owner).where('s.is_active', '=', 1));
      if (user.role !== 'superuser') return subscribed;
      return eb.or([subscribed, eb.exists(eb.selectFrom('super_user_categories as a').select('category_id')
        .whereRef('a.category_id', '=', 'c.id').where('a.user_id', '=', owner))]);
    });
  }
  return { single: user.role === 'user', options: await query.orderBy('c.name').execute() };
}

async function metadata(db: Kysely<DB>, owner: number, id: string, lock = false) {
  const query = db.selectFrom('threads').select(['id', 'title', 'organization_id', 'updated_at',
    sql<string>`updated_at::text`.as('version')]).where('id', '=', id).where('user_id', '=', owner);
  const row = await (lock ? query.forUpdate() : query).executeTakeFirst();
  if (!row) throw new ThreadEditError(404, 'Chat not found.');
  // Use the same primary category as getThread / listThreads, including on a rename.
  const ids = await getThreadCategories(id, db);
  const rows = ids.length ? await db.selectFrom('categories').select(['id', 'name', 'slug'])
    .where('id', 'in', ids).execute() : [];
  const byId = new Map(rows.map(category => [category.id, category]));
  const categories = ids.flatMap(id => byId.get(id) ?? []);
  return { id, title: row.title, updatedAt: new Date(row.updated_at), version: row.version,
    categories, organizationId: row.organization_id };
}

export async function threadEditor(db: Kysely<DB>, owner: number, id: string) {
  const { organizationId, ...thread } = await metadata(db, owner, id);
  return { ...thread, selection: await choices(db, owner, organizationId) };
}

export async function editThread(db: Kysely<DB>, owner: number, id: string, input: UpdateThreadRequest) {
  return db.transaction().execute(async trx => {
    // Lock the parent first, as retention cleanup and chat submission do.
    const current = await metadata(trx, owner, id, true);
    if (input.version !== undefined && input.version !== current.version) {
      throw new ThreadEditError(409, 'This chat changed. Reopen the editor to see the latest version.');
    }
    const ids = input.categoryIds;
    const changed = ids !== undefined && (ids.length !== current.categories.length
      || current.categories.some(c => !ids.includes(c.id)));
    if (changed) {
      const allowed = await choices(trx, owner, current.organizationId);
      if (!allowed || (allowed.single && ids.length !== 1)
        || ids.some(id => !allowed.options.some(c => c.id === id))) {
        throw new ThreadEditError(403, 'Choose an available category in the chat’s organization.');
      }
      const running = await sql`SELECT 1 FROM chat_runs WHERE thread_id=${id}
        AND state='running' AND lease_until>clock_timestamp() LIMIT 1`.execute(trx);
      if (running.rows.length) throw new ThreadEditError(409, 'Wait for the reply to finish before changing categories.');
      await trx.deleteFrom('thread_categories').where('thread_id', '=', id).execute();
      if (ids.length) await trx.insertInto('thread_categories')
        .values(ids.map(category_id => ({ thread_id: id, category_id }))).execute();
    }
    if (changed || (input.title !== undefined && input.title !== current.title)) {
      await trx.updateTable('threads').set({ title: input.title ?? current.title, updated_at: sql`clock_timestamp()` })
        .where('id', '=', id).where('user_id', '=', owner).execute();
    }
    const { title, categories, updatedAt, version } = await metadata(trx, owner, id);
    return { id, title, categories, categoryIds: categories.map(c => c.id), updatedAt, version };
  });
}
