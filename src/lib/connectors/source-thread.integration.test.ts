import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect, sql } from 'kysely';
import { Pool } from 'pg';
import type { DB } from '../db/db-types';
import { createThread } from '../db/compat/threads';
import { getThreadSourcePolicy, saveThreadSourcePolicy } from '../db/compat/knowledge-read';

// Opt-in disposable PostgreSQL over a private Unix socket. Never read DATABASE_URL.
const socket = process.env.THREAD_SOURCE_TEST_SOCKET;
test('uncategorized chat source settings survive reopening without changing existing scopes', { skip: !socket }, async t => {
  assert.match(socket!, /^\/tmp\/[a-zA-Z0-9_-]+$/);
  const schema = 'qa_sources_' + randomUUID().replaceAll('-', '');
  const pool = new Pool({ host: socket, port: 55473, database: 'thread_source_test',
    max: 4, options: '-c search_path=' + schema });
  const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
  t.after(async () => {
    try { await sql.raw('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE').execute(db); }
    finally { await db.destroy(); }
  });
  await sql.raw('CREATE SCHEMA ' + schema).execute(db);
  await sql.raw(`
    CREATE TABLE users(id int PRIMARY KEY, email text, role text, active_organization_id int);
    CREATE TABLE organizations(id int PRIMARY KEY, status text);
    CREATE TABLE organization_memberships(user_id int, organization_id int, status text, role text);
    CREATE TABLE threads(id text PRIMARY KEY, user_id int, organization_id int, title text, selected_model text,
      created_at text, updated_at text, is_summarized int, total_tokens int, is_pinned int,
      thread_kind text DEFAULT 'owned', shared_by_user_id int);
    CREATE TABLE thread_categories(thread_id text, category_id int);
    CREATE TABLE categories(id int, organization_id int);
    CREATE TABLE thread_source_policies(thread_id text PRIMARY KEY, organization_id int, owner_id int, policy text,
      revision int, provider_bindings text, binding_id text, updated_at text);
    INSERT INTO users VALUES (1,'qa@example.test','user',2),(2,'other@example.test','user',2);
    INSERT INTO organizations VALUES (1,'active'),(2,'active');
    INSERT INTO organization_memberships VALUES (1,1,'active','member'),(1,2,'active','member'),(2,2,'active','member');
    INSERT INTO categories VALUES (1,1),(2,2);
    INSERT INTO threads(id,user_id,organization_id) VALUES ('legacy',1,NULL),('foreign',1,1),('other',2,NULL),
      ('shared',1,NULL),('protected',1,NULL),('wrong-policy',1,2);
    UPDATE threads SET thread_kind='shared_copy',shared_by_user_id=2 WHERE id='shared';
    INSERT INTO thread_source_policies(thread_id,organization_id,owner_id,revision,policy) VALUES
      ('protected',1,1,1,'{}'),('wrong-policy',1,1,1,'{}');
  `).execute(db);
  const previous = process.env.DATABASE_PROVIDER;
  process.env.DATABASE_PROVIDER = 'postgres';
  t.after(() => { if (previous === undefined) delete process.env.DATABASE_PROVIDER; else process.env.DATABASE_PROVIDER = previous; });
  const p = { userId: 1, organizationId: 2 };
  const factory = async () => db;
  const read = (id: string) => getThreadSourcePolicy(p, id, factory);
  const save = (id: string) => saveThreadSourcePolicy(p, id, {version:1, mode:'auto', webEnabled:false}, null, 0, {}, factory);
  const create = (categories: number[]) => createThread(1, 'QA', categories, null, null, fn => db.transaction().execute(fn));
  const fresh = await create([]);
  assert.equal(fresh.organization_id, 2);
  assert.equal((await create([1])).organization_id, 1);
  const mixed = await create([1,2]);
  assert.equal(mixed.organization_id, null);
  for (const id of ['other','foreign','shared','protected','wrong-policy',mixed.id]) {
    await assert.rejects(read(id), { code:'THREAD_NOT_FOUND' });
    await assert.rejects(save(id), { code:'THREAD_NOT_FOUND' });
  }
  for (const id of [fresh.id,'legacy']) {
    assert.equal((await read(id)).revision,0);
    if (id === 'legacy') assert.equal((await db.selectFrom('threads').select('organization_id').where('id','=',id).executeTakeFirstOrThrow()).organization_id,null);
    const saved = await Promise.allSettled([save(id), save(id)]);
    assert.equal(saved.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(saved.find(r=>r.status==='rejected')?.reason.code,'SOURCE_POLICY_STALE');
    assert.equal((await read(id)).policy.webEnabled,false);
    await assert.rejects(getThreadSourcePolicy({ userId:2, organizationId:2 },id,factory), {code:'THREAD_NOT_FOUND'});
  }
  await sql`UPDATE users SET active_organization_id=1 WHERE id=1`.execute(db);
  await assert.rejects(read('legacy'), {code:'ACTIVE_ORGANIZATION_REQUIRED'});
  await assert.rejects(getThreadSourcePolicy({userId:1,organizationId:1},'legacy',factory), {code:'THREAD_NOT_FOUND'});
});
