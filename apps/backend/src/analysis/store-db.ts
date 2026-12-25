import { closeSync, openSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { hasCode } from '@alpacawork/core';

export const SCHEMA_VERSION = 3;
// Bump when any materialized analysis rule changes.
export const LOGIC_VERSION = 2;
const tables = ['analysis_tasks', 'analysis_runs', 'analysis_units', 'analysis_process', 'analysis_messages'] as const;
export type FactTable = typeof tables[number];

export type AnalysisMeta = {
  workspace_id: string; restore_id: string; schema_version: number; logic_version: number; tally_since: number;
  record_schema_cookie: number; last_record_seq: number; last_synced_at: string; last_rebuilt_at: string;
};
const schema = `
  CREATE TABLE analysis_meta (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    workspace_id TEXT NOT NULL, restore_id TEXT NOT NULL, schema_version INTEGER NOT NULL, logic_version INTEGER NOT NULL,
    tally_since INTEGER NOT NULL, record_schema_cookie INTEGER NOT NULL, last_record_seq INTEGER NOT NULL CHECK(last_record_seq>=0),
    last_synced_at TEXT NOT NULL, last_rebuilt_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE analysis_tasks (id TEXT PRIMARY KEY, stamp TEXT NOT NULL, fact TEXT NOT NULL CHECK(json_valid(fact))) STRICT, WITHOUT ROWID;
  CREATE TABLE analysis_runs (id TEXT PRIMARY KEY, stamp TEXT NOT NULL, fact TEXT NOT NULL CHECK(json_valid(fact))) STRICT, WITHOUT ROWID;
  ${tables.slice(2).map(table => `CREATE TABLE ${table} (id TEXT PRIMARY KEY, fact TEXT NOT NULL CHECK(json_valid(fact))) STRICT, WITHOUT ROWID;`).join('\n')}
`;

export function derivedFileMark(path: string) {
  try {
    const { dev, ino, size, mtimeNs, ctimeNs } = statSync(path, { bigint: true });
    return [dev, ino, size, mtimeNs, ctimeNs].join(':');
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error;
    return null;
  }
}

export function createDerived(path: string) {
  closeSync(openSync(path, 'wx', 0o600));
  const db = new DatabaseSync(path);
  try {
    db.exec(schema);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function readMeta(db: DatabaseSync) {
  return db.prepare('SELECT * FROM analysis_meta WHERE singleton=1').get() as AnalysisMeta | undefined;
}

export function hasStoreSchema(db: DatabaseSync) {
  const count = db.prepare(`SELECT count(*) AS count FROM sqlite_schema WHERE type='table'
    AND name IN ('analysis_meta',${tables.map(table => `'${table}'`).join(',')})`).get()?.count;
  return count === tables.length + 1;
}

export function isCorrupt(error: unknown) {
  // SQLITE_CORRUPT and SQLITE_NOTADB, including extended result codes.
  return error instanceof Error && 'errcode' in error && typeof error.errcode === 'number' &&
    [11, 26].includes(error.errcode & 0xff);
}

export function writeMeta(db: DatabaseSync, meta: AnalysisMeta) {
  const columns = ['workspace_id', 'restore_id', 'schema_version', 'logic_version', 'tally_since',
    'record_schema_cookie', 'last_record_seq', 'last_synced_at', 'last_rebuilt_at'] as const;
  db.prepare(`INSERT INTO analysis_meta (singleton,${columns.join(',')})
    VALUES (1,${columns.map(() => '?').join(',')})
    ON CONFLICT(singleton) DO UPDATE SET ${columns.map(column => `${column}=excluded.${column}`).join(',')}`)
    .run(...columns.map(column => meta[column]));
}

export function writeFacts(db: DatabaseSync, table: FactTable, stamped = false) {
  const remove = db.prepare(`DELETE FROM ${table} WHERE id=?`);
  const save = stamped ? db.prepare(`INSERT INTO ${table} (id,stamp,fact) VALUES (?,?,?)
    ON CONFLICT(id) DO UPDATE SET stamp=excluded.stamp,fact=excluded.fact`)
    : db.prepare(`INSERT INTO ${table} (id,fact) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET fact=excluded.fact`);
  return (id: string, fact: unknown, stamp?: string) => {
    if (fact === undefined) remove.run(id);
    else if (stamped) save.run(id, stamp!, JSON.stringify(fact));
    else save.run(id, JSON.stringify(fact));
  };
}

export function storedFacts(db: DatabaseSync, table: FactTable) {
  return db.prepare(`SELECT * FROM ${table}`).iterate();
}
