/**
 * Single authoritative Owner for the v0.2.0 target control database schema used by
 * the 0.1.15 -> 0.2.0 migration tool.
 *
 * When packaged control migrations already ship the single v0.2.0 baseline with all 7
 * Run ID columns defined as INTEGER REFERENCES runs(id), this module reads that packaged
 * SQL directly so the migrated database matches `databaseMigrationHistory()` byte-for-byte.
 * Until the store branch merges into this branch, it uses the bundled v0.2.0 baseline SQL.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import type { DatabaseSync } from 'node:sqlite';
import { packagedMigrations, standardMigrationHistorySQL } from '@alpacawork/db';
import { CONTROL_0_1_15_MIGRATIONS } from './state.js';
import { V020_BASELINE_NAME, V020_BASELINE_SQL } from './v020-baseline-sql.js';

export type TargetBaselineSchema = {
  name: string;
  sql: string;
  hash: string;
  folderMillis: number;
  expectedUserVersion: number;
  fromPackagedMigrations: boolean;
  tableStatements: string[];
  seedStatements: string[];
  postDataStatements: string[];
};

const STATEMENT_BREAKPOINT = '--> statement-breakpoint';

function parseFolderMillis(migrationName: string): number {
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})_/.exec(migrationName);
  if (!match) {
    throw new Error(`Invalid migration folder timestamp prefix: ${migrationName}`);
  }
  return Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6]),
  );
}

function splitBaselineStatements(sql: string): {
  tableStatements: string[];
  seedStatements: string[];
  postDataStatements: string[];
} {
  const tableStatements: string[] = [];
  const seedStatements: string[] = [];
  const postDataStatements: string[] = [];

  for (const chunk of sql.split(STATEMENT_BREAKPOINT)) {
    const stmt = chunk.trim();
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

function parseExpectedUserVersion(sql: string): number {
  let version: number | null = null;
  for (const match of sql.matchAll(/PRAGMA\s+user_version\s*=\s*(\d+)/gi)) {
    version = Number(match[1]);
  }
  if (version === null || !Number.isInteger(version) || version <= 0) {
    throw new Error('v0.2.0 baseline SQL must set a positive PRAGMA user_version');
  }
  return version;
}

function hasAllIntegerRunIdColumns(sql: string): boolean {
  return /\bhead_run_id\s+INTEGER\b/i.test(sql)
    && /\babout_run_id\s+INTEGER\b/i.test(sql)
    && /\bboundary_run_id\s+INTEGER\b/i.test(sql)
    && /\bactor_run_id\s+INTEGER\b/i.test(sql)
    && /\bsubject_run_id\s+INTEGER\b/i.test(sql);
}

function hasRetiredMigrationEvidenceTables(sql: string): boolean {
  return /\bCREATE\s+TABLE\s+"?control_migration_(?:sources|evidence)"?\b/i.test(sql);
}

function resolvePackagedControlDrizzleDir(): string | null {
  try {
    const req = createRequire(import.meta.url);
    const dbEntry = req.resolve('@alpacawork/db');
    let dir = dirname(dbEntry);
    for (let depth = 0; depth < 6; depth++) {
      const candidate = join(dir, 'drizzle', 'control');
      if (existsSync(candidate)) return candidate;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Returns true when the currently packaged `@alpacawork/db` control migrations are already
 * on the v0.2.0 single-baseline history (rather than the 23-file v0.1.15 history).
 */
export function isPackagedControlSchemaV020(): boolean {
  const packaged = packagedMigrations('control');
  const first = packaged[0];
  return packaged.length === 1
    && first !== undefined
    && !CONTROL_0_1_15_MIGRATIONS.includes(first.name)
    && first.name > CONTROL_0_1_15_MIGRATIONS[CONTROL_0_1_15_MIGRATIONS.length - 1]!;
}

let cachedSchema: TargetBaselineSchema | null = null;

export function loadV020BaselineSchema(): TargetBaselineSchema {
  if (cachedSchema) return cachedSchema;

  if (isPackagedControlSchemaV020()) {
    const packaged = packagedMigrations('control')[0]!;
    const drizzleDir = resolvePackagedControlDrizzleDir();
    if (drizzleDir) {
      const sqlFile = join(drizzleDir, packaged.name, 'migration.sql');
      if (existsSync(sqlFile)) {
        const sql = readFileSync(sqlFile, 'utf8');
        if (hasAllIntegerRunIdColumns(sql) && !hasRetiredMigrationEvidenceTables(sql)) {
          const split = splitBaselineStatements(sql);
          cachedSchema = {
            name: packaged.name,
            sql,
            hash: packaged.hash,
            folderMillis: parseFolderMillis(packaged.name),
            expectedUserVersion: parseExpectedUserVersion(sql),
            fromPackagedMigrations: true,
            ...split,
          };
          return cachedSchema;
        }
      }
    }
  }

  const sql = V020_BASELINE_SQL;
  const hash = createHash('sha256').update(sql).digest('hex');
  const split = splitBaselineStatements(sql);
  cachedSchema = {
    name: V020_BASELINE_NAME,
    sql,
    hash,
    folderMillis: parseFolderMillis(V020_BASELINE_NAME),
    expectedUserVersion: parseExpectedUserVersion(sql),
    fromPackagedMigrations: false,
    ...split,
  };
  return cachedSchema;
}

/**
 * Creates the standard Drizzle `__drizzle_migrations` table matching `@alpacawork/db`
 * and records the single v0.2.0 baseline migration row.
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
