import { sql, type Kysely } from 'kysely';
import type { DB } from '../db-types';
import { getKnownModelMetadata, mistral5Rates } from '../../model-metadata-compatibility';

// Run once on upgrades with direct Mistral already in use. Do not opt new
// installations in or undo explicit removals, overrides or disabled models.
export async function activateMistral5(db: Kysely<DB>) {
  const { rows } = await sql`
    SELECT 1 FROM llm_providers lp
    JOIN providers p ON p.id = lp.id AND p.enabled
    JOIN model_catalog m ON m.provider_id = lp.id AND m.status = 'active'
    JOIN organization_deployment d ON d.catalog_id = m.id AND d.enabled AND d.org_id IS NULL
    WHERE lp.id = 'mistral' AND lp.enabled = 1 AND m.capability_id = 'llm'
      AND (NULLIF(TRIM(lp.api_key), '') IS NOT NULL OR ${!!process.env.MISTRAL_API_KEY?.trim()})
    LIMIT 1
  `.execute(db);
  if (!rows.length) return;

  for (const [id, label] of [['mistral-5-nano', 'Mistral 5 Nano'], ['mistral-5-flash', 'Mistral 5 Flash']]) {
    const limits = getKnownModelMetadata(id)!;
    const rates = mistral5Rates(id)!;
    // Only claim a missing or discovery-only entry. Aliases refer to the
    // same service and must not create duplicate or re-enabled deployments.
    const alias = id.replace('5-', '5-0-');
    const existing = await sql`
      SELECT 1 FROM enabled_models WHERE id IN (${id}, ${alias})
      UNION ALL SELECT 1 FROM organization_deployment WHERE catalog_id IN (${id}, ${alias})
      UNION ALL SELECT 1 FROM model_catalog WHERE id = ${alias} AND status <> 'new'
    `.execute(db);
    if (existing.rows.length) continue;
    const caps = JSON.stringify({
      tool_capable: limits.toolCapable, vision_capable: limits.visionCapable,
      thinking_capable: limits.thinkingCapable, parallel_tool_capable: limits.parallelToolCapable,
      forced_tool_capable: limits.forcedToolCapable,
    });
    const added = await sql`
      INSERT INTO model_catalog (id, provider_id, capability_id, transport_model_id, status,
        capabilities, max_input_tokens, max_output_tokens, input_cost_per_1m, output_cost_per_1m)
      VALUES (${id}, 'mistral', 'llm', ${id}, 'active', ${caps}::jsonb,
        ${limits.maxInputTokens}, ${limits.maxOutputTokens}, ${rates.inputCostPer1M}, ${rates.outputCostPer1M})
      ON CONFLICT (id) DO UPDATE SET status='active', updated_at=now(),
        capabilities=model_catalog.capabilities || excluded.capabilities,
        max_input_tokens=excluded.max_input_tokens, max_output_tokens=excluded.max_output_tokens,
        input_cost_per_1m=coalesce(model_catalog.input_cost_per_1m, excluded.input_cost_per_1m),
        output_cost_per_1m=coalesce(model_catalog.output_cost_per_1m, excluded.output_cost_per_1m)
      WHERE model_catalog.status='new' AND model_catalog.provider_id='mistral'
        AND model_catalog.capability_id='llm' AND model_catalog.transport_model_id=excluded.id
      RETURNING id
    `.execute(db);
    if (!added.rows.length) continue;
    await sql`
      INSERT INTO enabled_models (id, provider_id, display_name, enabled, is_default, sort_order,
        tool_capable, vision_capable, thinking_capable, parallel_tool_capable, forced_tool_capable,
        max_input_tokens, max_output_tokens, input_cost_per_1m, output_cost_per_1m)
      SELECT id, provider_id, ${label}, 1, 0,
        greatest(9900, (SELECT max(sort_order) FROM enabled_models),
          (SELECT max(sort_order) FROM organization_deployment WHERE org_id IS NULL AND capability_id='llm')) + 1,
        1, 1, 1, 1, 1, max_input_tokens, max_output_tokens, input_cost_per_1m, output_cost_per_1m
      FROM model_catalog WHERE id=${id}
    `.execute(db);
    await sql`
      INSERT INTO organization_deployment (catalog_id, capability_id, enabled, is_default_for_capability, sort_order)
      SELECT id, 'llm', true, false, sort_order FROM enabled_models WHERE id=${id}
    `.execute(db);
  }
}
