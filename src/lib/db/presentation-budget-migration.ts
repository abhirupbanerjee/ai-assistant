import type { Kysely } from 'kysely';
import type { DB } from './db-types';
import { runVersionedMigration } from './compat/startup-migrations';
import { MAX_SLIDES } from '../pptxgen/budget';

// Upgrade the original seed and the deployed 15-page limit exactly once.
// Subsequent admin choices (even a return to 12 or 15) must survive restarts.
export function migratePresentationBudget(db: Kysely<DB>) {
  return runVersionedMigration(db, '2026-12-23_presentation-budget-100-v1', async trx => {
    const row = await trx.selectFrom('tool_configs').select(['config_json', 'description_override'])
      .where('tool_name', '=', 'pptx_gen').forUpdate().executeTakeFirst();
    if (!row) return;
    const config = JSON.parse(row.config_json);
    if (![12, 15, '12', '15'].includes(config?.maxSlides)) return;
    const updated = { ...config, maxSlides: MAX_SLIDES };
    const snapshot = (value: unknown) => JSON.stringify({ config: value, descriptionOverride: row.description_override });
    const actor = 'system-migration';
    await trx.updateTable('tool_configs').set({ config_json: JSON.stringify(updated), updated_by: actor })
      .where('tool_name', '=', 'pptx_gen').execute();
    await trx.insertInto('tool_config_audit').values({
      tool_name: 'pptx_gen', operation: 'update', old_config: snapshot(config),
      new_config: snapshot(updated), changed_by: actor,
    }).execute();
  });
}
