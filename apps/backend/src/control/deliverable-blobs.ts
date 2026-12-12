import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync,
  statfsSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { digestBytes, hasCode, isImmutableScratchName, platform, Problem, PROBLEM_CODE } from '@alpacawork/core';
import type { ControlStore } from '@alpacawork/db';
import { authorize, type Caller } from './authorize.js';
import { fileTooLarge } from '../agents-settings.js';

export const blobDirectory = (root: string) => join(root, '.alpacawork', 'blobs');
const hashName = /^[a-f0-9]{64}$/;

function ensureDirectory(path: string) {
  try { mkdirSync(path, { mode: 0o700 }); platform.files.syncDirectory(dirname(path)); }
  catch (error) { if (!hasCode(error, 'EEXIST')) throw error; }
  if (!lstatSync(path).isDirectory()) throw new Error('Invalid blob directory');
}

function verifiedBytes(path: string, digest: string, bytes: number) {
  const fd = platform.files.openNoFollow(path, constants.O_RDONLY);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size !== bytes) throw new Error('Unexpected blob size');
    const data = readFileSync(fd);
    if (digestBytes(data) !== digest) throw new Error('Blob digest mismatch');
    return data;
  } finally { closeSync(fd); }
}

/** Called within the version writer's transaction. The digest is always derived from the submitted bytes. */
export function putBlob(root: string, db: DatabaseSync, data: Uint8Array, limit: number, at: string) {
  if (!db.isTransaction) throw new Error('Storing a blob requires a write transaction');
  if (!(data instanceof Uint8Array)) throw new Problem(PROBLEM_CODE.invalidInput, 'File content is required');
  if (data.length > limit) throw fileTooLarge(limit);
  const digest = digestBytes(data), base = blobDirectory(root), shard = join(base, digest.slice(0, 2));
  ensureDirectory(base);
  ensureDirectory(shard);
  const path = join(shard, digest);
  if (lstatSync(path, { throwIfNoEntry: false })) {
    verifiedBytes(path, digest, data.length);
  } else {
    const fs = statfsSync(shard), available = fs.bavail * fs.bsize;
    if (available < data.length) throw new Problem(PROBLEM_CODE.ioFailure, 'Insufficient disk space for file', { available });
    const temporary = join(shard, 'tmp-' + randomUUID());
    const fd = platform.files.openNoFollow(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
    try {
      try { writeFileSync(fd, data); platform.files.syncFile(fd); } finally { closeSync(fd); }
      verifiedBytes(temporary, digest, data.length);
      renameSync(temporary, path);
      platform.files.syncDirectory(shard);
    } finally { try { unlinkSync(temporary); } catch (error) { if (!hasCode(error, 'ENOENT')) throw error; } }
  }
  db.prepare('INSERT INTO blobs(digest,bytes,stored_at) VALUES(?,?,?) ON CONFLICT(digest) DO NOTHING').run(digest, data.length, at);
  return digest;
}

export function readDeliverableFile(store: ControlStore, caller: Caller, id: number, number: number, label: string) {
  return store.read(db => {
    const row = db.prepare(`SELECT b.digest,b.bytes,t.external_id FROM deliverables d JOIN tasks t ON t.id=d.task_id
      JOIN deliverable_versions v ON v.deliverable_id=d.id JOIN version_parts vp ON vp.version_id=v.id
      JOIN deliverable_parts p ON p.id=vp.part_id JOIN blobs b ON b.digest=p.blob
      WHERE d.id=? AND v.number=? AND vp.label=?`).get(id, number, label);
    if (!row) throw new Problem(PROBLEM_CODE.notFound, 'File part does not exist');
    authorize(db, caller, { name: 'task.read' }, { task: String(row.external_id), quote: null });
    const digest = String(row.digest), base = blobDirectory(store.root), shard = join(base, digest.slice(0, 2));
    if (!lstatSync(base).isDirectory() || !lstatSync(shard).isDirectory()) throw new Error('Invalid blob directory');
    return verifiedBytes(join(shard, digest), digest, Number(row.bytes));
  });
}

/** Snapshot and restore take their file manifest from the frozen control database. */
export function copySnapshotBlobs(db: DatabaseSync, from: string, to: string) {
  for (const row of db.prepare('SELECT digest,bytes FROM blobs').iterate()) {
    const digest = String(row.digest);
    if (!hashName.test(digest)) throw new Error('Invalid snapshot blob digest');
    const prefix = digest.slice(0, 2), source = join(from, prefix), target = join(to, prefix);
    if (!lstatSync(from).isDirectory() || !lstatSync(source).isDirectory()) throw new Error('Invalid snapshot blob directory');
    const data = verifiedBytes(join(source, digest), digest, Number(row.bytes));
    ensureDirectory(to);
    ensureDirectory(target);
    platform.files.writePrivate(join(target, digest), data);
    verifiedBytes(join(target, digest), digest, data.length);
  }
}

/** Startup holds the database write lock, so every uncommitted publication is an abandoned one. */
export function cleanBlobDirectory(root: string, db: DatabaseSync) {
  const base = blobDirectory(root), stat = lstatSync(base, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isDirectory()) throw new Error('Invalid blob directory');
  const saved = db.prepare('SELECT 1 FROM blobs WHERE digest=?');
  for (const shard of readdirSync(base, { withFileTypes: true })) {
    if (!shard.isDirectory() || !/^[a-f0-9]{2}$/.test(shard.name)) continue;
    const path = join(base, shard.name);
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (isImmutableScratchName(entry.name) ||
          hashName.test(entry.name) && entry.name.startsWith(shard.name) && !saved.get(entry.name))
        unlinkSync(join(path, entry.name));
    }
  }
}
