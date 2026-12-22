import { sql, type Kysely } from 'kysely';
import type { DB } from '../db-types';

// Older Add Models writes enabled both stores but left discovered rows as new.
// Never revive retired models here. Sync may have retired them upstream.
export async function activateDeployedModels(db: Kysely<DB>): Promise<void> {
  await sql`
    UPDATE model_catalog AS mc
    SET status = 'active', updated_at = NOW()
    FROM enabled_models AS m
    JOIN organization_deployment AS d ON d.catalog_id = m.id
    JOIN providers AS p ON p.id = m.provider_id
    JOIN llm_providers AS lp ON lp.id = m.provider_id
    WHERE mc.id = m.id AND mc.provider_id = m.provider_id
      AND mc.capability_id = 'llm' AND mc.status = 'new'
      AND d.org_id IS NULL AND d.capability_id = 'llm'
      AND d.enabled AND m.enabled = 1 AND p.enabled AND lp.enabled = 1
  `.execute(db);
}
