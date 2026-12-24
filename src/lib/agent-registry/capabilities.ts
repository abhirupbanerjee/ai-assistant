import { sql } from 'kysely';
import { getChatModels } from '../chat-models';
import { deny, type Store } from './directory';

const tiers = ['unclassified', 'swarm_limited', 'swarm_full'];
type Pair = { id: string; catalog: string | null; legacy: string | null };
export async function capabilityPairs(db: Store) {
  const { rows } = await sql<Pair>`SELECT coalesce(m.id,e.id) id,m.capability_tier catalog,e.capability_tier legacy
     FROM (SELECT id,capability_tier FROM model_catalog WHERE capability_id='llm') m
     FULL JOIN enabled_models e ON e.id=m.id`.execute(db);
  return new Map(rows.map((r) => [r.id, r]));
}

// Check the live database role even if the caller previously loaded the editor as a super admin.
export async function classify(db: Store, user: number, changes: unknown) {
  if (!Array.isArray(changes) || !changes.length || changes.length > 100)
    throw deny('Choose between one and 100 models.');
  const active = new Set((await getChatModels()).map((m) => m.id));
  const seen = new Set<string>();
  for (const c of changes) {
    if (!c || !active.has(c.id) || seen.has(c.id) || !tiers.includes(c.tier))
      throw deny('Select an active model once and choose a valid tier.');
    seen.add(c.id);
  }
  return db.transaction().execute(async (tx) => {
    const actor = await tx.selectFrom('users').select('role').where('id', '=', user).forShare().executeTakeFirst();
    if (actor?.role !== 'super_admin') throw deny('Only a super admin can change model capabilities.');
    await sql`SELECT pg_advisory_xact_lock(72824,18)`.execute(tx);
    const ids = Array.from(seen);
    await sql`SELECT id FROM enabled_models WHERE id=ANY(${ids}::text[]) ORDER BY id FOR UPDATE`.execute(tx);
    await sql`SELECT id FROM model_catalog WHERE id=ANY(${ids}::text[]) ORDER BY id FOR UPDATE`.execute(tx);
    const pairs = await capabilityPairs(tx);
    for (const c of changes) {
      const pair = pairs.get(c.id);
      if (!pair || pair.catalog !== c.catalog || pair.legacy !== c.legacy)
        throw deny('Model settings changed. Refresh and review the current tiers.');
      if ((pair.catalog ?? c.tier) === c.tier && (pair.legacy ?? c.tier) === c.tier) continue;
      if (pair.legacy !== null)
        await sql`UPDATE enabled_models SET capability_tier=${c.tier},updated_at=now() WHERE id=${c.id}`.execute(
          tx,
        );
      if (pair.catalog !== null)
        await sql`UPDATE model_catalog SET capability_tier=${c.tier},updated_at=now() WHERE id=${c.id} AND capability_id='llm'`.execute(
          tx,
        );
      await sql`INSERT INTO agent_capability_history(model_id,author,prior_catalog,prior_legacy,tier) VALUES(${c.id},${user},${pair.catalog},${pair.legacy},${c.tier})`.execute(
        tx,
      );
    }
    return { saved: true };
  });
}
