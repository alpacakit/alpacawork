/**
 * Single authoritative Owner for reading the packaged v0.2.0 control baseline schema used by
 * the 0.1.15 -> 0.2.0 migration tool.
 *
 * Reads directly from `@alpacawork/db`'s packaged SQL (`packages/db/drizzle/control/...`, or the
 * bundled `assets/db/drizzle/control/...` inside a built backend), so the migrated database
 * always matches `databaseMigrationHistory()` and `CONTROL_VERSION` with zero duplicated SQL.
 */
import type { DatabaseSync } from 'node:sqlite';
import {
  CONTROL_VERSION,
  packagedMigrationFiles,
  standardMigrationHistorySQL,
} from '@alpacawork/db';

export type TargetBaselineSchema = {
  name: string;
  hash: string;
  folderMillis: number;
  expectedUserVersion: number;
  tableStatements: string[];
  seedStatements: string[];
  postDataStatements: string[];
};

function splitBaselineStatements(statements: readonly string[]): {
  tableStatements: string[];
  seedStatements: string[];
  postDataStatements: string[];
} {
  const tableStatements: string[] = [];
  const seedStatements: string[] = [];
  const postDataStatements: string[] = [];

  for (const raw of statements) {
    const stmt = raw.trim();
    if (!stmt) continue;
    if (/^CREATE\s+TABLE\b/i.test(stmt)) {
      tableStatements.push(stmt);
    } else if (/^INSERT\s+INTO\b/i.test(stmt)) {
      seedStatements.push(stmt);
    } else {
      postDataStatements.push(stmt);
    }
  }

  return { tableStatements, seedStatements, postDataStatements };
}

function parseExpectedUserVersion(statements: readonly string[]): number {
  let version: number | null = null;
  for (const stmt of statements) {
    for (const match of stmt.matchAll(/PRAGMA\s+user_version\s*=\s*(\d+)/gi)) {
      version = Number(match[1]);
    }
  }
  if (version === null || !Number.isInteger(version) || version <= 0) {
    throw new Error('Packaged control baseline SQL must set a positive PRAGMA user_version');
  }
  if (version !== CONTROL_VERSION) {
    throw new Error(`Packaged control baseline PRAGMA user_version (${version}) does not match CONTROL_VERSION (${CONTROL_VERSION})`);
  }
  return version;
}

let cachedSchema: TargetBaselineSchema | null = null;

export function loadV020BaselineSchema(): TargetBaselineSchema {
  if (cachedSchema) return cachedSchema;

  const files = packagedMigrationFiles('control');
  if (!files.length) {
    throw new Error('Expected at least one packaged control baseline migration');
  }
  const baseline = files[0]!;
  const split = splitBaselineStatements(baseline.sql);
  cachedSchema = {
    name: baseline.name,
    hash: baseline.hash,
    folderMillis: baseline.folderMillis,
    expectedUserVersion: parseExpectedUserVersion(files.flatMap(file => file.sql)),
    ...split,
  };
  return cachedSchema;
}

/**
 * Creates the standard Drizzle `__drizzle_migrations` table matching `@alpacawork/db`
 * and records the initial packaged control baseline migration row before standard migrations run.
 */
export function recordV020MigrationHistory(db: DatabaseSync, schema: TargetBaselineSchema, appliedAt: string): void {
  const ddl = standardMigrationHistorySQL('control');
  db.exec(ddl);
  const cols = db.prepare("PRAGMA table_info('__drizzle_migrations')").all().map(r => String(r.name));
  if (cols.includes('applied_at')) {
    db.prepare('INSERT INTO "__drizzle_migrations" (id, hash, created_at, name, applied_at) VALUES (1, ?, ?, ?, ?)')
      .run(schema.hash, schema.folderMillis, schema.name, appliedAt);
  } else {
    db.prepare('INSERT INTO "__drizzle_migrations" (id, hash, created_at, name) VALUES (1, ?, ?, ?)')
      .run(schema.hash, schema.folderMillis, schema.name);
  }
}
