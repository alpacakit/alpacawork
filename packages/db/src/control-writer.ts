/** Process lifetime ownership. Every writable connection borrows this one exclusive workspace writer. */
import { closeSync, constants, openSync, statSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Problem, PROBLEM_CODE, tryLock, unlock, hasCode } from '@alpacawork/core';
import { DatabaseSync } from 'node:sqlite';
import { controlDatabasePath, controlWriterPath } from './control-files.js';
import { hasUnfinishedCursor, reuseStatements } from './statements.js';
const owners = new Map<string, { fd: number; references: number; lifetime: boolean }>();
const serverWriters = new Map<string, DatabaseSync>();
const activeServerWriters = new WeakSet<DatabaseSync>();
const markSources = new WeakMap<DatabaseSync, symbol>();
function lockWriter(fd: number): void {
  if (!tryLock(fd)) throw new Problem(PROBLEM_CODE.conflict, 'Another serve writer owns this workspace', undefined,
    { reason: { kind: 'another_serve_writer_owns_workspace' } });
}
/** Read-only observation. A later writer race is resolved by the actual lifetime acquisition. */
export function assertControlWriterAvailable(root: string): void {
  statSync(join(root, '.alpacawork'));
  let fd: number;
  try { fd = openSync(controlWriterPath(root), constants.O_RDONLY); }
  catch (error) { if (hasCode(error, 'ENOENT')) return; throw error; }
  try { lockWriter(fd); unlock(fd); } finally { closeSync(fd); }
}
export function holdControlWriter(root: string, lifetime = true): () => void {
  const key = resolve(root), current = owners.get(key);
  if (current) {
    if (lifetime && current.lifetime) throw new Problem(PROBLEM_CODE.conflict, 'Workspace already has a serve writer in this process', undefined,
      { reason: { kind: 'workspace_already_has_serve_writer_process' } });
    if (lifetime) current.lifetime = true;
    current.references++;
  } else {
    statSync(join(key, '.alpacawork'));
    const fd = openSync(controlWriterPath(key), constants.O_RDWR | constants.O_CREAT, 0o600);
    try {
      lockWriter(fd);
    } catch (error) { closeSync(fd); throw error; }
    owners.set(key, { fd, references: 1, lifetime });
  }
  let held = true;
  return () => {
    if (!held) return; held = false;
    const owner = owners.get(key)!;
    if (lifetime) owner.lifetime = false;
    if (--owner.references === 0) { owners.delete(key); try { unlock(owner.fd); } finally { closeSync(owner.fd); } }
  };
}
/** Connections also take ownership in maintenance/library composition, before SQLite opens any file. */
export function controlConnectionLease(root: string): () => void { return holdControlWriter(root, false); }

/** Single Owner of the server's one process-lifetime control DB writer connection (S). */
export function serverWriter(root: string): DatabaseSync | undefined {
  return serverWriters.get(resolve(root));
}

export function registerServerWriter(root: string, db: DatabaseSync): () => void {
  const key = resolve(root);
  if (serverWriters.has(key)) {
    throw new Problem(PROBLEM_CODE.conflict, 'Server control writer is already open for this workspace', undefined,
      { reason: { kind: 'control_store_busy_or_closed' } });
  }
  serverWriters.set(key, db);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (serverWriters.get(key) === db) serverWriters.delete(key);
  };
}

/** Single Owner of in-process write exclusivity on the shared server writer connection S. */
export function acquireServerWriter(db: DatabaseSync): () => void {
  if (activeServerWriters.has(db)) {
    throw new Problem(PROBLEM_CODE.busy, 'Database is busy; retry later', undefined,
      { reason: { kind: 'database_busy' } });
  }
  activeServerWriters.add(db);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    activeServerWriters.delete(db);
  };
}

export function isServerWriterActive(db: DatabaseSync): boolean {
  return activeServerWriters.has(db);
}

/** `PRAGMA data_version` value paired with the opaque identity of the connection that produced it. */
export interface WriteMark {
  readonly value: number;
  readonly source: symbol;
}

/** Observed SQLite commit marks: external writes (S or observer in read-only mode) and any commit (observer). */
export interface ReadPointMarks {
  readonly external: WriteMark;
  readonly any: number;
}

/** Dedicated transaction-free read-only observer for SQLite commit marks. */
export interface ReadPointObserver {
  marks(): ReadPointMarks;
  writable(): boolean;
  close(): void;
}

/** Single Owner of deciding whether two `WriteMark` readings came from the same connection at the same version. */
export function sameWriteMark(a: WriteMark, b: WriteMark): boolean {
  return a.source === b.source && a.value === b.value;
}

function writeMark(db: DatabaseSync): number {
  return Number(db.prepare('PRAGMA data_version').get()?.data_version ?? 0);
}

function writeMarkSource(db: DatabaseSync): symbol {
  let token = markSources.get(db);
  if (!token) {
    token = Symbol('write-mark-source');
    markSources.set(db, token);
  }
  return token;
}

/** Single Owner of reading S's external `WriteMark` inside a server write lock. */
export function controlWriteMark(root: string): WriteMark {
  const writer = serverWriter(root);
  if (!writer) throw new Error('Server control writer is not open for this workspace');
  return { value: writeMark(writer), source: writeMarkSource(writer) };
}

/**
 * Single Owner of reading both commit marks (`external` and `any`) and deciding whether S supplies the external mark.
 * Opens an independent read-only connection directly without going through `ControlStore` so it never
 * borrows a connection inside a transaction and never exposes transaction entry points.
 * In read-only mode (no writable server writer), a single read from the observer feeds both marks.
 */
export function openReadPointObserver(
  root: string,
  options?: { readonly busyTimeoutMs?: number; readonly readOnly?: () => boolean },
): ReadPointObserver {
  const db = connectControlDatabase(root, { busyTimeoutMs: options?.busyTimeoutMs ?? 0 }, true);
  let closed = false;
  const isWritable = (): boolean => options?.readOnly?.() !== true && serverWriter(root) !== undefined;
  return {
    marks(): ReadPointMarks {
      if (closed) throw new Error('ReadPointObserver is closed');
      const any = writeMark(db);
      if (isWritable()) {
        return { external: controlWriteMark(root), any };
      }
      return { external: { value: any, source: writeMarkSource(db) }, any };
    },
    writable(): boolean {
      return isWritable();
    },
    close(): void {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}

/** Single Owner of reading the monotonic `record_changes` sequence from `sqlite_sequence` without throwing. */
export function recordSequence(db: DatabaseSync): number {
  try {
    const row = db.prepare(
      "SELECT CAST(seq AS TEXT) AS seq FROM sqlite_sequence WHERE name='record_changes'",
    ).get() as { seq?: unknown } | undefined;
    if (!row || typeof row.seq !== 'string' || !/^\d+$/.test(row.seq)) return 0;
    const value = Number(row.seq);
    return Number.isSafeInteger(value) ? value : 0;
  } catch {
    return 0;
  }
}

/** Single Owner of SQLite connection pragmas required for control database writes. */
export function prepareControlConnection(db: DatabaseSync): DatabaseSync {
  // Enable recursive triggers so REPLACE statements inside product writes also emit DELETE rows into record_changes.
  db.exec('PRAGMA recursive_triggers=ON');
  return db;
}

/** The connections one thread of a server has closed and keeps to lend again, apart by whether they can write. */
type Lending = { readonly reading: DatabaseSync[]; readonly writing: DatabaseSync[] };
const lendings = new Map<string, Lending>();

/**
 * From now until the returned release, closing a connection opened through `borrowControlConnection` keeps it for the
 * next borrower, so the file is opened and checked once rather than for every read and write. The release closes the
 * kept ones; one still lent then closes as usual. Only a process that owns the workspace for its lifetime keeps them.
 */
export function lendControlConnections(root: string): () => void {
  const key = resolve(root);
  if (lendings.has(key)) throw new Error('Control connections are already lent in this thread');
  const lending: Lending = { reading: [], writing: [] };
  lendings.set(key, lending);
  return () => {
    if (lendings.get(key) !== lending) return;
    lendings.delete(key);
    for (const db of [...lending.reading.splice(0), ...lending.writing.splice(0)]) db.close();
  };
}

/**
 * A kept connection that is still `current`, else a new one from `open`; without lending, always a new one. A borrower
 * gives it back by closing it. One that comes back inside a transaction or with an unfinished cursor is closed instead,
 * so no borrower starts at another's read point.
 */
export function borrowControlConnection(root: string, readOnly: boolean, current: (db: DatabaseSync) => boolean,
  open: () => DatabaseSync): DatabaseSync {
  const key = resolve(root), lending = lendings.get(key);
  if (!lending) return open();
  const kept = readOnly ? lending.reading : lending.writing;
  for (let db = kept.pop(); db; db = kept.pop()) {
    if (current(db)) return db;
    db.close();
  }
  const db = open(), close = db.close.bind(db);
  db.close = () => {
    // As SQLite answers a second close: keeping it twice would lend it to two borrowers at once.
    if (kept.includes(db)) throw new Error('database is not open');
    if (lendings.get(key) === lending && !db.isTransaction && !hasUnfinishedCursor(db) && current(db)) kept.push(db);
    else close();
  };
  return db;
}

/** The connection owns its borrowed writer until close, and releases it on every failed open. */
export function connectControlDatabase(root: string, options: { busyTimeoutMs: number }, readOnly = false): DatabaseSync {
  const releaseWriter = readOnly ? undefined : controlConnectionLease(root);
  let db: DatabaseSync;
  try {
    const filename = controlDatabasePath(root);
    if (!readOnly && !existsSync(filename)) closeSync(openSync(filename, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600));
    db = new DatabaseSync(filename, { readOnly, timeout: options.busyTimeoutMs });
  }
  catch (error) { releaseWriter?.(); throw error; }
  const sqliteClose = db.close.bind(db);
  db.close = () => { try { sqliteClose(); } finally { releaseWriter?.(); } };
  try {
    if (!readOnly) prepareControlConnection(db);
    reuseStatements(db);
  } catch (error) { db.close(); throw error; }
  return db;
}
/** Stopped maintenance must not borrow a still-open managed connection in its own process. */
export function assertControlQuiescent(root:string):void {
  const owner=owners.get(resolve(root));
  if(!owner?.lifetime||owner.references!==1)throw new Error('Managed SQLite connections must close before group maintenance');
}
