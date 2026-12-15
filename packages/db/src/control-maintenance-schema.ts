/** Stopped readers accept authenticated Drizzle prefixes without advancing them. */
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { drizzle } from 'drizzle-orm/node-sqlite';
import { CONTROL_VERSION } from './control-migrations.js';
import { databaseMigrationHistory, migrateDatabase } from './migrate.js';

type NormalizedSchemaRow = readonly [type: string, name: string, table: string, sql: string];

/** Normalize SQL whitespace and delimiter spacing outside string literals, quoted identifiers, and comments. */
function normalizeSchemaSql(sql: string): string {
  const out: string[] = [];
  let i = 0, plainStart = 0;
  const flushPlain = (end: number) => {
    if (end <= plainStart) return;
    out.push(sql.slice(plainStart, end).replace(/\s+/g, ' ').replace(/\s*([(),])\s*/g, '$1'));
  };
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      flushPlain(i);
      const start = i++;
      while (i < sql.length) {
        if (sql[i] === ch) {
          if (sql[i + 1] === ch) { i += 2; continue; }
          i++;
          break;
        }
        i++;
      }
      out.push(sql.slice(start, i));
      plainStart = i;
      continue;
    }
    if (ch === '[') {
      flushPlain(i);
      const start = i++;
      while (i < sql.length && sql[i] !== ']') i++;
      if (i < sql.length) i++;
      out.push(sql.slice(start, i));
      plainStart = i;
      continue;
    }
    if (ch === '-' && sql[i + 1] === '-') {
      flushPlain(i);
      const start = i;
      i += 2;
      while (i < sql.length && sql[i] !== '\n') i++;
      out.push(sql.slice(start, i));
      plainStart = i;
      continue;
    }
    if (ch === '/' && sql[i + 1] === '*') {
      flushPlain(i);
      const start = i;
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      if (i < sql.length) i += 2;
      out.push(sql.slice(start, i));
      plainStart = i;
      continue;
    }
    i++;
  }
  flushPlain(sql.length);
  return out.join('').trim();
}

function normalizedControlSchemaRows(db: DatabaseSync): NormalizedSchemaRow[] {
  return db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name, type").all()
    .map(row => [
      String(row.type),
      String(row.name),
      String(row.tbl_name),
      normalizeSchemaSql(String(row.sql ?? '')),
    ] as const);
}

const fingerprintOfRows = (rows: readonly NormalizedSchemaRow[]): string =>
  createHash('sha256').update(JSON.stringify(rows)).digest('hex');

export function controlSchemaFingerprint(db: DatabaseSync): string {
  return fingerprintOfRows(normalizedControlSchemaRows(db));
}

let cachedShipped: { readonly rows: readonly NormalizedSchemaRow[]; readonly fingerprint: string } | undefined;

function shippedControlSchema(): { readonly rows: readonly NormalizedSchemaRow[]; readonly fingerprint: string } {
  if (!cachedShipped) {
    const db = new DatabaseSync(':memory:');
    try {
      migrateDatabase(drizzle({ client: db }), 'control');
      const rows = normalizedControlSchemaRows(db);
      cachedShipped = { rows, fingerprint: fingerprintOfRows(rows) };
    } finally {
      db.close();
    }
  }
  return cachedShipped;
}

/** Fingerprint of the shipped control DB schema built solely from bundled migrations (computed once per process). */
export function shippedControlSchemaFingerprint(): string {
  return shippedControlSchema().fingerprint;
}

/** Names of schema objects in `db` that differ from, are missing from, or are added beyond the shipped control schema. */
export function controlSchemaDifference(db: DatabaseSync): string[] {
  const shipped = new Map(shippedControlSchema().rows.map(row => [`${row[0]}:${row[1]}`, row]));
  const actual = new Map(normalizedControlSchemaRows(db).map(row => [`${row[0]}:${row[1]}`, row]));
  const diff = new Set<string>();
  for (const [key, expected] of shipped) {
    const got = actual.get(key);
    if (!got || got[2] !== expected[2] || got[3] !== expected[3]) diff.add(expected[1]);
  }
  for (const [key, got] of actual) {
    if (!shipped.has(key)) diff.add(got[1]);
  }
  return [...diff].sort();
}

export function validateMaintenanceControlSchema(db: DatabaseSync): number {
  if (!databaseMigrationHistory(db, 'control').length) throw new Error('Existing control database has no migration history');
  if (db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').get())
    throw new Error('Control database integrity check failed');
  return CONTROL_VERSION;
}
