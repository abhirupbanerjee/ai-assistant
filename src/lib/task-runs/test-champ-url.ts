import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { BrowserPolicyError } from '../browser/routing';
import { readerFor } from './champ-urls';
import { comparison } from './definition';
import { admitPage, lockPageBudget } from './page-admission';
import { readPage, type ReadPage } from './read-page';
import { authorize, owner, type Store } from './store';

export async function testChampUrl(
  db: Store,
  user: number,
  input: Record<string, unknown>,
  signal: AbortSignal,
  read: ReadPage = readPage,
) {
  const { mode, rate } = input;
  if (
    (mode !== 'health' && mode !== 'research') ||
    typeof rate !== 'number' ||
    !Number.isSafeInteger(rate) ||
    rate < 0
  )
    throw new BrowserPolicyError('Refresh the browser estimate.');
  const plan = comparison(
    { ...input, urls: [input.url], term: mode === 'health' ? '' : input.term },
    rate,
    1,
    true,
  );
  plan.surface = 'champ';
  plan.champ = {
    mode,
    render: input.render === true,
    objective: 'Test URL',
    output: 'report',
    ask: false,
    pages: 1,
    depth: 0,
    quietStart: '',
    quietEnd: '',
    zone: 'UTC',
    flex: 0,
    binding: '',
    bindingRevision: 0,
    connectionGeneration: 0,
  };
  const reader = readerFor(plan.urls[0], mode, plan.champ.render);
  const id = randomUUID();
  const { scope, revision, fragments, threatFeed } = await db.transaction().execute(async (tx) => {
    const scope = await owner(tx, user, input.threadId);
    if (input.context !== user + '/' + scope.organization_id)
      throw new BrowserPolicyError('Workspace changed. Refresh My Day.');
    await lockPageBudget(tx, scope);
    const { config, revision } = await authorize(tx, scope, plan, true);
    await admitPage(tx, scope, config, revision);
    await sql`INSERT INTO champ_url_tests(user_id,organization_id,id,lease_until)
      VALUES (${user},${scope.organization_id},${id},clock_timestamp()+interval '30 seconds')
      ON CONFLICT (user_id) DO UPDATE SET organization_id=excluded.organization_id,id=excluded.id,lease_until=excluded.lease_until`.execute(
      tx,
    );
    return { scope, revision, threatFeed: config.champThreatFeed, fragments: mode === 'health' && config.devEnabled && config.handoffsEnabled };
  });
  try {
    const result = await read(plan.urls[0], plan.term, signal, false, fragments, reader, threatFeed).catch(() => {
      throw new BrowserPolicyError('Browser worker unavailable. Check the connection and try again.');
    });
    if ((await authorize(db, scope, plan, true)).revision !== revision)
      throw new BrowserPolicyError('Browser policy changed. Test again.');
    return { reader, result };
  } finally {
    await sql`DELETE FROM champ_url_tests WHERE user_id=${user} AND id=${id}`.execute(db);
  }
}
