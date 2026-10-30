import type Database from 'better-sqlite3';

// Kept separate from the PostgreSQL module so the hybrid SQLite initializer does
// not load Kysely or start a PostgreSQL connection just to inspect a CHECK clause.
const REQUIRED_TYPES = ['image', 'pdf', 'docx', 'xlsx', 'pptx', 'md', 'mp3', 'wav', 'html', 'zip'];

/** Expand the existing CHECK once, preserving columns, extra types, indexes and triggers. */
export function migrateSqliteOutputFileTypes(
  database: Database.Database,
  table: 'thread_outputs' | 'workspace_outputs',
): boolean {
  return database.transaction(() => {
    const definition = database.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(table) as { sql: string } | undefined;
    if (!definition) return false;

    // Do NOT probe with inserts: a missing parent thread raises a foreign-key
    // error, which the former migrations misread as unsupported file formats.
    const check = /CHECK\s*\(\s*"?file_type"?\s+IN\s*\(([^)]*)\)\s*\)/i;
    const match = definition.sql.match(check);
    if (!match) throw new Error(`Cannot safely upgrade ${table}: unrecognized file_type constraint`);
    const existing = Array.from(match[1].matchAll(/'((?:[^']|'')*)'/g), value => value[1].replaceAll("''", "'"));
    const required = table === 'workspace_outputs' ? [...REQUIRED_TYPES, 'chart'] : REQUIRED_TYPES;
    const needsUpgrade = required.some(type => !existing.includes(type));

    if (needsUpgrade) {
      const allowed = [...new Set([...existing, ...required])].map(type => `'${type.replaceAll("'", "''")}'`).join(', ');
      const temporary = `${table}_format_upgrade`;
      const ddl = definition.sql.replace(check, `CHECK (file_type IN (${allowed}))`)
        .replace(/^CREATE TABLE(?: IF NOT EXISTS)?\s+(?:"[^"]+"|\w+)/i, `CREATE TABLE "${temporary}"`);
      if (ddl === definition.sql || !ddl.startsWith(`CREATE TABLE "${temporary}"`)) {
        throw new Error(`Cannot safely rebuild ${table}`);
      }
      const dependents = database.prepare("SELECT sql FROM sqlite_master WHERE tbl_name = ? AND type IN ('index', 'trigger') AND sql IS NOT NULL")
        .all(table) as Array<{ sql: string }>;
      database.exec(ddl);
      database.exec(`INSERT INTO "${temporary}" SELECT * FROM "${table}"`);
      database.exec(`DROP TABLE "${table}"`);
      database.exec(`ALTER TABLE "${temporary}" RENAME TO "${table}"`);
      for (const dependent of dependents) database.exec(dependent.sql);
    }

    // Must happen AFTER widening the constraint. Previously this repair was
    // attempted before ZIP was legal and its failure was silently ignored.
    database.prepare(`UPDATE "${table}" SET file_type = 'zip'
      WHERE file_type IN ('html', 'md') AND lower(filename) LIKE '%.zip'`).run();
    return needsUpgrade;
  }).immediate();
}
