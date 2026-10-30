import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { migrateSqliteOutputFileTypes } from './sqlite-output-migrations';

for (const table of ['thread_outputs', 'workspace_outputs'] as const) {
  test(`${table}: atomic upgrade preserves ZIP/audio, custom schema and indexes; replay is a no-op`, () => {
    const db = new Database(':memory:');
    try {
      db.pragma('foreign_keys = ON');
      db.exec(`CREATE TABLE parents(id TEXT PRIMARY KEY); INSERT INTO parents VALUES ('real');
        CREATE TABLE audit(value TEXT);
        CREATE TABLE ${table} (
          id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT REFERENCES parents(id), filename TEXT NOT NULL,
          file_type TEXT NOT NULL CHECK(file_type IN ('md','html','mp3','wav','custom')),
          custom_column TEXT NOT NULL DEFAULT 'preserve'
        );
        CREATE INDEX idx_custom_output ON ${table}(filename);
        CREATE TRIGGER output_audit AFTER INSERT ON ${table} BEGIN INSERT INTO audit VALUES(new.filename); END;
        INSERT INTO ${table}(thread_id,filename,file_type) VALUES
          ('real','site.zip','html'), ('real','old.ZIP','md'), ('real','audio.mp3','mp3'),
          ('real','audio.wav','wav'), ('real','other.bin','custom');`);
      assert.equal(migrateSqliteOutputFileTypes(db, table), true);
      const rows = db.prepare(`SELECT filename,file_type,custom_column FROM ${table} ORDER BY id`).all();
      assert.deepEqual(rows, [
        { filename: 'site.zip', file_type: 'zip', custom_column: 'preserve' },
        { filename: 'old.ZIP', file_type: 'zip', custom_column: 'preserve' },
        { filename: 'audio.mp3', file_type: 'mp3', custom_column: 'preserve' },
        { filename: 'audio.wav', file_type: 'wav', custom_column: 'preserve' },
        { filename: 'other.bin', file_type: 'custom', custom_column: 'preserve' },
      ]);
      const version = db.pragma('schema_version', { simple: true });
      assert.equal(migrateSqliteOutputFileTypes(db, table), false);
      assert.equal(db.pragma('schema_version', { simple: true }), version);
      assert.deepEqual(db.prepare(`SELECT filename,file_type,custom_column FROM ${table} ORDER BY id`).all(), rows);
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM audit').get() as { n: number }).n, 5);
      db.prepare(`INSERT INTO ${table}(thread_id,filename,file_type) VALUES ('real','new.zip','zip')`).run();
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM audit').get() as { n: number }).n, 6);
      assert.throws(() => db.prepare(`INSERT INTO ${table}(thread_id,filename,file_type) VALUES ('missing','test.mp3','mp3')`).run(), /FOREIGN KEY/);
      assert.equal((db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='index' AND name='idx_custom_output'").get() as { n: number }).n, 1);
      assert.deepEqual(db.pragma('foreign_key_check'), []);
    } finally { db.close(); }
  });
}

test('an already-current schema is never rebuilt just because no parent thread exists', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys = ON');
    db.exec(`CREATE TABLE threads(id TEXT PRIMARY KEY);
      CREATE TABLE thread_outputs(id INTEGER PRIMARY KEY, thread_id TEXT REFERENCES threads(id), filename TEXT,
        file_type TEXT CHECK(file_type IN ('image','pdf','docx','xlsx','pptx','md','mp3','wav','html','zip')));`);
    const version = db.pragma('schema_version', { simple: true });
    assert.equal(migrateSqliteOutputFileTypes(db, 'thread_outputs'), false);
    assert.equal(db.pragma('schema_version', { simple: true }), version);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM thread_outputs').get() as { n: number }).n, 0);
    assert.equal(migrateSqliteOutputFileTypes(db, 'workspace_outputs'), false);
  } finally { db.close(); }
});

test('failed SQLite copies roll back the complete table upgrade, including schema and rows', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys = OFF');
    db.exec(`CREATE TABLE parents(id TEXT PRIMARY KEY);
      CREATE TABLE thread_outputs(id INTEGER PRIMARY KEY, thread_id TEXT REFERENCES parents(id), filename TEXT,
        file_type TEXT CHECK(file_type IN ('md')));
      INSERT INTO thread_outputs VALUES (1, 'orphan', 'keep.md', 'md');`);
    db.pragma('foreign_keys = ON');
    const schema = db.prepare("SELECT sql FROM sqlite_master WHERE name='thread_outputs'").get();
    assert.throws(() => migrateSqliteOutputFileTypes(db, 'thread_outputs'), /FOREIGN KEY/);
    assert.equal(db.inTransaction, false);
    assert.deepEqual(db.prepare("SELECT sql FROM sqlite_master WHERE name='thread_outputs'").get(), schema);
    assert.deepEqual(db.prepare('SELECT * FROM thread_outputs').all(), [{ id: 1, thread_id: 'orphan', filename: 'keep.md', file_type: 'md' }]);
    assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name='thread_outputs_format_upgrade'").get(), undefined);
  } finally { db.close(); }
});

test('SQLite startup uses schema-based upgrades rather than foreign-key-sensitive insert probes', () => {
  const source = readFileSync('src/lib/db/index.ts', 'utf8');
  assert.ok(source.includes("migrateSqliteOutputFileTypes(database, 'thread_outputs')"));
  assert.ok(source.includes("migrateSqliteOutputFileTypes(database, 'workspace_outputs')"));
  assert.ok(!source.includes('__migration_test'));
});
