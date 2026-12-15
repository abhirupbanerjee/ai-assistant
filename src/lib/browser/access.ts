import { sql, type Kysely } from 'kysely';
import type { DB } from '../db/db-types';

// Read both switches and their PostgreSQL row versions in the same snapshot.
// A disable/enable cycle must invalidate existing grants even between heartbeats.
export async function browserSettings(db: Kysely<DB>) {
  const rows = await db.selectFrom('tool_configs')
    .select(['id', 'tool_name', 'is_enabled', 'config_json', sql<string>`xmin::text`.as('version')])
    .where('tool_name', 'in', ['browser_task_start', 'browser_task_continue'])
    .orderBy('tool_name').execute();
  const revision = JSON.stringify(rows.map(row => [row.id, row.version]));
  const tool = (name: string) => {
    const row = rows.find(r => r.tool_name === name);
    return row && { isEnabled: row.is_enabled === 1, config: JSON.parse(row.config_json) as Record<string,unknown> };
  };
  return { start: tool('browser_task_start'), next: tool('browser_task_continue'), revision };
}

export async function threadRestriction(db: Kysely<DB>, userId: number, organizationId: number | null,
  threadId: string, continuation: boolean, config: Record<string,unknown>) {
  const thread = await db.selectFrom('threads').select(['user_id','organization_id']).where('id','=',threadId).executeTakeFirst();
  if (!thread || thread.user_id !== userId || (thread.organization_id != null && thread.organization_id !== organizationId)) {
    return 'Conversation unavailable.';
  }
  const selection = await db.selectFrom('thread_source_policies').select('policy').where('thread_id','=',threadId).executeTakeFirst();
  if (selection) {
    const source = JSON.parse(selection.policy);
    if (source.mode !== 'auto' || source.webEnabled === false) return 'Conversation source policy restricts browsing.';
  }
  if (Array.isArray(config.blockedCategories) && config.blockedCategories.length &&
      await db.selectFrom('thread_categories').select('category_id').where('thread_id','=',threadId)
        .where('category_id','in',config.blockedCategories).executeTakeFirst()) return 'Category policy restricts browsing.';
  const blocked = await db.selectFrom('thread_categories as tc')
    .innerJoin('category_tool_configs as c','c.category_id','tc.category_id')
    .where('tc.thread_id','=',threadId).where('c.is_enabled','=',0)
    .where('c.tool_name','in', continuation ? ['browser_task_start','browser_task_continue'] : ['browser_task_start'])
    .select('c.tool_name').executeTakeFirst();
  if (blocked) return 'Category policy restricts browsing.';
}
