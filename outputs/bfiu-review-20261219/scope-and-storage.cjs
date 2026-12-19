// Synthetic data only. Run with Node 20 and tsx/cjs.
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const model = require('../bfiu-20261219/BFIU-design.json');
const engine = require('../../public/solution-engine')(model);
for (const question of [
  'K05 in Q2', 'K05 in Q4', 'K05 in Q4 2026',
  'K05 for Gaming by geography', 'K050', 'K05 and K06',
  'K05 for Gaming in Q2 2026', 'K05 for the gaming sector in Q2 2026',
  'K05 for Abaco?', 'K05 on time?'
]) console.log(question, engine.ask(question).text);

const root = fs.mkdtempSync('/tmp/bfiu-sqlite-');
process.env.DATA_DIR = root;
try {
  const store = require('../../src/lib/db/compat/site-runtime');
  const site = randomUUID(), rev = randomUUID(), next = randomUUID();
  const manifest = { collections: [{ name: 'notes', access: 'private', seed: [] }] };
  for (const r of [rev, next, undefined]) store.initializeSiteDatabase(site, manifest, r);
  const read = (r = rev, owner = 'alice') => store.readSiteRecords(site, 'notes', owner, r);
  const item = store.writeSiteRecord(site, 'notes', 'alice', {title: 'Synthetic review'}, undefined, rev);
  assert.deepEqual(read(), [item]);
  assert.equal(read(rev, 'bob').length, 0);
  assert.equal(read(next).length, 0);
  assert.equal(store.readSiteRecords(site, 'notes', 'alice').length, 0);
  store.writeSiteRecord(site, 'notes', 'alice', {title: 'Updated'}, item.id, rev);
  assert.equal(read()[0].data.title, 'Updated');
  store.deleteSiteRecord(site, 'notes', 'alice', item.id, rev);
  assert.equal(read().length, 0);
  console.log('SQLite preview CRUD, re-open, separate users, next revision and live isolation passed.');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
