// Run from the checkout with PROJECT_TEST_SOCKET=/tmp/<name>/socket node -r tsx/cjs scripts/test-category-memory-projects.cjs
// Uses the same disposable PostgreSQL setup as test-project-continuity.cjs.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { Pool } = require('pg');
const { Kysely, PostgresDialect } = require('kysely');

const socket = process.env.PROJECT_TEST_SOCKET;
assert.match(socket || '', /^\/tmp\/[A-Za-z0-9_-]+\/socket$/);
const schema = 'test_' + randomUUID().replaceAll('-', '');
const pool = new Pool({ host: socket, port: 55481, user: 'cbob', database: 'postgres', options: '-c search_path=' + schema });
const db = new Kysely({ dialect: new PostgresDialect({ pool }) });

// Only replace external services in this test process. Exercise real SQL, validation and learning.
function stub(name, exports) {
  const filename = require.resolve('@/lib/' + name);
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}
stub('db/kysely', { getDb: async () => db, transaction: fn => db.transaction().execute(fn) });
const memory = require('@/lib/db/compat/category-memory');
const { migrateProjects } = require('@/lib/db/projects-migration');
const { linkChat } = require('@/lib/projects/store');
const project = { id: randomUUID(), owner: 1, org: null };
const link = thread => linkChat(db, project, thread);
const settings = {
  categoryMemoryEnabled: true, suggestionsEnabled: true, automaticCategoryCandidateExtractionEnabled: true,
  categoryCandidateExtractionThreshold: 2, categoryCandidateConfidenceThreshold: 0.85,
  categoryCandidateExtractionMaxTokens: 600, categoryMemoryMaxRetrievedItems: 5, categoryMemoryTokenBudget: 800,
};
const fact = { memoryType: 'decision', title: 'Final signoff', content: 'The team uses the Blue register for signoff.', confidence: 0.95, reusable: true };
let calls = 0, notifications = 0, duringInference;
stub('db/compat', {
  ...memory,
  getMemorySettings: async () => settings,
  listCategoryMemoryReviewerIds: async () => [2],
  createNotifications: async () => { notifications++; },
  async claimCategoryMemoryExtraction(input) {
    const event = await memory.claimCategoryMemoryExtraction(input);
    if (input.threadId === 'before-call') await link(input.threadId);
    return event;
  },
  async createCategoryMemorySuggestion(...args) {
    if (args[3] === 'before-save') await link(args[3]);
    return memory.createCategoryMemorySuggestion(...args);
  },
});
stub('llm-utils', { callLLMForJson: async () => {
  calls++;
  if (duringInference) await duringInference();
  return JSON.stringify({ candidates: [fact] });
} });
stub('openai', { createEmbedding: async () => [0] });
stub('vector-store', { getVectorStore: async () => ({ query: async () => ({ ids: [] }) }) });
stub('summarization', { countTokens: text => Math.ceil(text.length / 4) });
const { runCategoryMemoryCandidateLearning } = require('@/lib/category-memory-learning');
const { retrieveCategoryMemory } = require('@/lib/category-memory');
const learn = (threadId, role = 'user') => runCategoryMemoryCandidateLearning({
  userId: 1, role, categoryId: 1, threadId, sourceMessageId: threadId + role, surface: 'main-chat',
  recentMessages: [{ role: 'user', content: fact.content }, { role: 'assistant', content: 'Understood.' }],
});
const read = async () => (await retrieveCategoryMemory({ userId: 1, role: 'user', categoryId: 1, query: 'Signoff' })).promptContext;

async function run() {
  await pool.query('CREATE SCHEMA ' + schema);
  try {
    const ddl = readFileSync('src/lib/db/schema/postgres.sql', 'utf8');
    for (const table of [
      'organizations', 'users', 'organization_memberships', 'categories', 'super_user_categories',
      'user_subscriptions', 'threads', 'thread_categories', 'settings', 'category_memories',
      'category_memory_events', 'category_memory_extraction_events',
    ]) {
      const start = ddl.indexOf('CREATE TABLE IF NOT EXISTS ' + table + ' (');
      assert(start >= 0, table);
      await pool.query(ddl.slice(start, ddl.indexOf('\n);', start) + 3));
    }
    await pool.query(`
      CREATE TABLE site_projects(id text PRIMARY KEY, approved_revision text, live_revision text, draft_revision text);
      CREATE TABLE dev_review_projects(id uuid PRIMARY KEY);
      INSERT INTO users(email,role) VALUES ('owner@example.invalid','user'), ('reviewer@example.invalid','admin');
      INSERT INTO categories(name,slug,created_by) VALUES ('Finance','finance','test');
      INSERT INTO user_subscriptions(user_id,category_id,subscribed_by) VALUES(1,1,'test');
      INSERT INTO threads(id,user_id,title) SELECT id,1,id FROM unnest(ARRAY['private','before-call','during','before-save','ordinary']) AS id;
      INSERT INTO thread_categories(thread_id,category_id) SELECT id,1 FROM threads;
    `);
    await migrateProjects(db);
    await pool.query('INSERT INTO private_projects(id,owner,name) VALUES ($1,1,$2)', [project.id,'Cedar']);
    await link('private');
    for (const role of ['user', 'admin', 'super_admin']) {
      assert.equal((await learn('private', role)).outcome, 'ineligible');
    }
    assert.equal(calls, 0);
    assert.equal((await pool.query('SELECT * FROM category_memory_extraction_events')).rowCount, 0);

    assert.equal((await learn('before-call')).outcome, 'ineligible');
    assert.equal(calls, 0);
    duringInference = () => link('during');
    assert.equal((await learn('during')).outcome, 'ineligible');
    duringInference = undefined;
    assert.equal((await learn('before-save')).outcome, 'ineligible');
    assert.equal(calls, 2);
    assert.equal(notifications, 0);
    assert.deepEqual(await memory.listCategoryMemoryReviewQueue([1]), []);
    assert.equal((await pool.query('SELECT * FROM category_memory_events')).rowCount, 0);
    assert.equal((await pool.query("SELECT * FROM category_memory_extraction_events WHERE outcome='access_revoked' AND completed_at IS NOT NULL")).rowCount, 3);

    const ordinary = await learn('ordinary');
    assert.equal(ordinary.outcome, 'candidate_created');
    assert.equal((await learn('ordinary')).outcome, 'idempotent_skip');
    assert.equal(calls, 3);
    assert.equal(notifications, 1);
    assert.equal(await read(), '');
    await memory.transitionCategoryMemory(1, ordinary.itemId, 2, 'approve');
    assert.match(await read(), /Blue register/);
    const manual = await memory.createCategoryMemorySuggestion(1, 1, {
      memoryType: 'fact', title: 'Review cycle', content: 'Annual reviews take place in March.',
    });
    assert.equal(manual.status, 'suggested');
    assert.equal((await learn('private')).outcome, 'ineligible');
    assert.equal(calls, 3);
    assert.equal((await memory.listCategoryMemoryReviewQueue([1])).length, 1);
    console.log('PASS linked chats, concurrent links, ordinary learning, duplicate protection, approved retrieval and manual review');
  } finally {
    await pool.query('DROP SCHEMA ' + schema + ' CASCADE');
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => db.destroy());
