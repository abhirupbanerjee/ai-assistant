import assert from 'node:assert/strict';
import test from 'node:test';
import { DummyDriver, Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from 'kysely';
import type { DB } from '../db-types';
import type { CreateWorkspaceInput, CreatorRole, WorkspaceType } from '@/types/workspace';
import { buildWorkspaceInsert } from './workspace-create';

const input: CreateWorkspaceInput = { name: 'Workspace', type: 'embed', category_ids: [1] };
const metadata = { id: 'workspace-id', slug: 'workspace-slug', createdBy: 'admin@example.com', role: 'admin' as CreatorRole };

for (const role of ['admin', 'superuser', 'super_admin'] as const) {
  for (const type of ['embed', 'standalone'] as WorkspaceType[]) {
    test(`${role} ${type} creation supplies the DEFAULT organization on the insert`, () => {
      const row = buildWorkspaceInsert({ ...input, type }, { ...metadata, role }, 7);
      assert.equal(row.organization_id, 7);
      assert.equal(row.created_by_role, role);
      assert.equal(row.type, type);
    });
  }
}

test('explicit organization overrides the DEFAULT organization', () => {
  assert.equal(buildWorkspaceInsert({ ...input, organization_id: 12 }, metadata, 7).organization_id, 12);
  assert.equal(buildWorkspaceInsert({ ...input, organization_id: 12 }, metadata, null).organization_id, 12);
});

test('null organization uses the DEFAULT organization', () => {
  assert.equal(buildWorkspaceInsert({ ...input, organization_id: null }, metadata, 7).organization_id, 7);
});

test('missing DEFAULT organization fails before attempting an invalid insert', () => {
  assert.throws(() => buildWorkspaceInsert(input, metadata, null), /organization tenancy backfill/);
});

test('invalid organization ids are rejected rather than silently reassigned', () => {
  for (const organization_id of [0, -1, 1.5, NaN, Infinity]) {
    assert.throws(() => buildWorkspaceInsert({ ...input, organization_id }, metadata, 7), /valid organization/);
  }
});

test('existing workspace defaults and JSON serialization are preserved', () => {
  const row = buildWorkspaceInsert(input, metadata, 7);
  assert.equal(row.is_enabled, 1);
  assert.equal(row.access_mode, 'category');
  assert.equal(row.primary_color, '#2563eb');
  assert.equal(row.allowed_domains, '[]');
  assert.equal(row.suggested_prompts, null);
  assert.equal(row.daily_limit, 1000);
  assert.equal(row.session_limit, 50);
  assert.equal(row.web_search_enabled, 1);
  assert.equal(row.sources_enabled, 1);
  const custom = buildWorkspaceInsert({
    ...input, allowed_domains: ['example.com'], suggested_prompts: ['Hello'],
    temperature: 0, daily_limit: 0, session_limit: 0, voice_enabled: true,
    file_upload_enabled: true, web_search_enabled: false, sources_enabled: false,
    auth_required: true, access_mode: 'explicit',
  }, metadata, 7);
  assert.equal(custom.allowed_domains, '["example.com"]');
  assert.equal(custom.suggested_prompts, '["Hello"]');
  assert.equal(custom.temperature, 0);
  assert.equal(custom.daily_limit, 0);
  assert.equal(custom.session_limit, 0);
  assert.equal(custom.voice_enabled, 1);
  assert.equal(custom.file_upload_enabled, 1);
  assert.equal(custom.web_search_enabled, 0);
  assert.equal(custom.sources_enabled, 0);
  assert.equal(custom.auth_required, 1);
  assert.equal(custom.access_mode, 'explicit');
});

test('PostgreSQL insert explicitly binds organization_id (no live database required)', async () => {
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: db => new PostgresIntrospector(db),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  try {
    const query = db.insertInto('workspaces').values(buildWorkspaceInsert(input, metadata, 7)).compile();
    assert.match(query.sql, /^insert into "workspaces"/);
    const columns = query.sql.slice(query.sql.indexOf('(') + 1, query.sql.indexOf(')')).split(', ');
    const index = columns.indexOf('"organization_id"');
    assert.notEqual(index, -1);
    assert.equal(query.parameters[index], 7);
  } finally {
    await db.destroy();
  }
});
