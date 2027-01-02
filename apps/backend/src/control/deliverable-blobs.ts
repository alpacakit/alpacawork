import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  renameSync, statfsSync, unlinkSync, writeFileSync, type Stats } from 'node:fs';
import { dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { deepFreeze, digestBytes, hasCode, isImmutableScratchName, platform, Problem, PROBLEM_CODE } from '@alpacawork/core';
import type { ControlStore } from '@alpacawork/db';
import { authorize, type Caller } from './authorize.js';
import { mediaFacts } from './media-facts.js';
import { fileTooLarge } from '../agents-settings.js';

export const blobDirectory = (root: string) => join(root, '.alpacawork', 'blobs');
/** What a stored part that is a picture or a video says of itself, as `mediaFacts` reads it. */
export const partMediaFacts = (root: string, { blob, path }: Record<string, unknown>) =>
  typeof blob === 'string' && typeof path === 'string' ? mediaFacts(join(blobDirectory(root), blob.slice(0, 2), blob), path) : {};
const hashName = /^[a-f0-9]{64}$/;

function ensureDirectory(path: string) {
  try { mkdirSync(path, { mode: 0o700 }); platform.files.syncDirectory(dirname(path)); }
  catch (error) { if (!hasCode(error, 'EEXIST')) throw error; }
  if (!lstatSync(path).isDirectory()) throw new Error('Invalid blob directory');
}

class CorruptBlob extends Error {}

function publishVerified(source: string, destination: string, stat: Stats) {
  platform.files.publish(source, destination);
  const link = lstatSync(destination);
  if (!link.isFile() || link.dev !== stat.dev || link.ino !== stat.ino || link.size !== stat.size)
    throw new Error('Blob changed during publication');
}

function verifiedBytes(path: string, digest: string, bytes: number) {
  const fd = platform.files.openNoFollow(path, constants.O_RDONLY);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('Invalid blob file');
    if (stat.size !== bytes) throw new CorruptBlob('Unexpected blob size');
    const data = readFileSync(fd);
    if (digestBytes(data) !== digest) throw new CorruptBlob('Blob digest mismatch');
    return { data, stat };
  } finally { closeSync(fd); }
}

type PreparedBlob = { digest: string; bytes: number };
// The open ControlStore excludes other processes. Invalidate outstanding preparations
// if a startup sweep in this process removes a publication before its transaction.
let prepared = new WeakSet<PreparedBlob>();

export function prepareBlob(root: string, data: Uint8Array, limit: number): PreparedBlob {
  if (!(data instanceof Uint8Array)) throw new Problem(PROBLEM_CODE.invalidInput, 'File content is required');
  if (data.length > limit) throw fileTooLarge(limit);
  const digest = digestBytes(data), base = blobDirectory(root), shard = join(base, digest.slice(0, 2));
  ensureDirectory(base);
  ensureDirectory(shard);
  const path = join(shard, digest);
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (existing && !existing.isFile()) throw new Error('Invalid blob file');
  let replace = false;
  if (existing) {
    try { verifiedBytes(path, digest, data.length); }
    catch (error) {
      if (!(error instanceof CorruptBlob)) throw error;
      replace = true;
    }
  }
  if (!existing || replace) {
    const fs = statfsSync(shard), available = fs.bavail * fs.bsize;
    if (available < data.length) throw new Problem(PROBLEM_CODE.ioFailure, 'Insufficient disk space for file', { available });
    const temporary = join(shard, 'tmp-' + randomUUID());
    const fd = platform.files.openNoFollow(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
    try {
      try { platform.user.restrictPrivate(temporary); writeFileSync(fd, data); platform.files.syncFile(fd); }
      finally { closeSync(fd); }
      const { stat } = verifiedBytes(temporary, digest, data.length);
      if (replace) renameSync(temporary, path);
      else {
        try { publishVerified(temporary, path, stat); }
        catch (error) {
          if (!hasCode(error, 'EEXIST')) throw error;
          verifiedBytes(path, digest, data.length);
        }
      }
    } finally { try { unlinkSync(temporary); } catch (error) { if (!hasCode(error, 'ENOENT')) throw error; } }
  }
  platform.files.syncDirectory(shard);
  const blob = deepFreeze({ digest, bytes: data.length });
  prepared.add(blob);
  return blob;
}

export function registerBlob(db: DatabaseSync, blob: PreparedBlob, at: string) {
  if (!db.isTransaction) throw new Error('Storing a blob requires a write transaction');
  if (!prepared.has(blob)) throw new Problem(PROBLEM_CODE.conflict, 'Blob preparation expired. Retry the upload.');
  const { digest, bytes } = blob;
  db.prepare('INSERT INTO blobs(digest,bytes,stored_at) VALUES(?,?,?) ON CONFLICT(digest) DO NOTHING').run(digest, bytes, at);
  return digest;
}

export function openDeliverableFile(store: ControlStore, caller: Caller, id: number, number: number, label: string) {
  return store.read(db => {
    const row = db.prepare(`SELECT b.digest,b.bytes,p.path,t.external_id FROM deliverables d JOIN tasks t ON t.id=d.task_id
      JOIN deliverable_versions v ON v.deliverable_id=d.id JOIN version_parts vp ON vp.version_id=v.id
      JOIN deliverable_parts p ON p.id=vp.part_id JOIN blobs b ON b.digest=p.blob
      WHERE d.id=? AND v.number=? AND vp.label=?`).get(id, number, label);
    if (!row) throw new Problem(PROBLEM_CODE.notFound, 'File part does not exist', undefined,
      { reason: { kind: 'deliverable_part_does_not_exist' } });
    authorize(db, caller, { name: 'task.read' }, { task: String(row.external_id), quote: null });
    const digest = String(row.digest), base = blobDirectory(store.root), shard = join(base, digest.slice(0, 2));
    if (!lstatSync(base).isDirectory() || !lstatSync(shard).isDirectory()) throw new Error('Invalid blob directory');
    const fd = platform.files.openNoFollow(join(shard, digest), constants.O_RDONLY);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size !== row.bytes) throw new CorruptBlob('Unexpected blob size');
      return { fd, size: stat.size, digest, name: String(row.path) };
    } catch (error) { closeSync(fd); throw error; }
  });
}

export function readDeliverableFile(store: ControlStore, caller: Caller, id: number, number: number, label: string) {
  const { fd, digest } = openDeliverableFile(store, caller, id, number, label);
  try {
    const data = readFileSync(fd);
    if (digestBytes(data) !== digest) throw new CorruptBlob('Blob digest mismatch');
    return data;
  } finally { closeSync(fd); }
}

/** Snapshot and restore take their file manifest from the frozen control database. */
export function copySnapshotBlobs(db: DatabaseSync, from: string, to: string) {
  for (const row of db.prepare('SELECT digest,bytes FROM blobs').iterate()) {
    const digest = String(row.digest);
    if (!hashName.test(digest)) throw new Error('Invalid snapshot blob digest');
    const prefix = digest.slice(0, 2), source = join(from, prefix), target = join(to, prefix);
    if (!lstatSync(from).isDirectory() || !lstatSync(source).isDirectory()) throw new Error('Invalid snapshot blob directory');
    const origin = join(source, digest), destination = join(target, digest);
    const bytes = Number(row.bytes), stat = lstatSync(origin, { throwIfNoEntry: false });
    let verified: Buffer | undefined;
    ensureDirectory(to);
    ensureDirectory(target);
    const existing = lstatSync(destination, { throwIfNoEntry: false });
    if (existing) {
      if (!existing.isFile()) throw new Error('Invalid snapshot blob target');
      if (existing.size === bytes && existing.dev === stat?.dev && existing.ino === stat.ino) continue;
      try { verifiedBytes(destination, digest, bytes); continue; }
      catch (error) { if (!(error instanceof CorruptBlob)) throw error; }
    }
    if (!stat?.isFile() || stat.size !== bytes) throw new CorruptBlob('Unexpected snapshot blob type or size');
    if (existing) verified = verifiedBytes(origin, digest, bytes).data;
    const publishTo = existing ? join(target, 'tmp-' + randomUUID()) : destination;
    try {
      publishVerified(origin, publishTo, stat);
    } catch (error) {
      if (!hasCode(error, 'EXDEV')) throw error;
      platform.files.writePrivate(destination, verified ?? verifiedBytes(origin, digest, bytes).data);
      verifiedBytes(destination, digest, bytes);
      continue;
    }
    if (existing) {
      try { renameSync(publishTo, destination); }
      finally { if (lstatSync(publishTo, { throwIfNoEntry: false })) unlinkSync(publishTo); }
    }
    platform.files.syncDirectory(target);
  }
}

/** The write lock prevents registration during the sweep. */
export function cleanBlobDirectory(root: string, db: DatabaseSync) {
  if (!db.isTransaction) throw new Error('Cleaning blobs requires a write transaction');
  const base = blobDirectory(root), stat = lstatSync(base, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isDirectory()) throw new Error('Invalid blob directory');
  const saved = db.prepare('SELECT 1 FROM blobs WHERE digest=?');
  for (const shard of readdirSync(base, { withFileTypes: true })) {
    if (!shard.isDirectory() || !/^[a-f0-9]{2}$/.test(shard.name)) continue;
    const path = join(base, shard.name);
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (isImmutableScratchName(entry.name)) unlinkSync(join(path, entry.name));
      else if (hashName.test(entry.name) && entry.name.startsWith(shard.name) && !saved.get(entry.name)) {
        unlinkSync(join(path, entry.name));
        prepared = new WeakSet();
      }
    }
  }
}
