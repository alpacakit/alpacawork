import { prepareVersion, type VersionInput } from '@alpacawork/backend/test-dist/control/deliverable-versions.js';
import type { DeliverableMutation } from '@alpacawork/backend/test-dist/control/deliverables.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ControlStore } from '@alpacawork/db';
import { digestBytes, Problem, PROBLEM_CODE } from '@alpacawork/core';
import { blobDirectory, cleanBlobDirectory, prepareBlob } from '@alpacawork/backend/test-dist/control/deliverable-blobs.js';
import { readDeliverable, readDeliverableFile, writeDeliverable } from '@alpacawork/backend/test-dist/control/deliverables.js';
import { restoreGroupMember, snapshotGroup } from '@alpacawork/backend/test-dist/release/recovery-data.js';
import { copyWorkspace, createOriginal, profiles, removeWorkspace } from '../scripts/dev-fixtures/fixture.ts';

test('versioning preserves whole parts and historical bytes through rollback, cleanup and restore', async t => {
  const temp = mkdtempSync(join(tmpdir(), 'deliverable-store-'));
  const original = createOriginal({ ...profiles.small, seed: 'version-history' }, join(temp, 'cache')).root;
  const root = join(temp, 'workspace');
  copyWorkspace(original, root);
  t.after(() => { rmSync(join(temp, 'backup'), { recursive: true, force: true }); removeWorkspace(root); removeWorkspace(original); rmSync(temp, { recursive: true }); });
  const store = new ControlStore(root);
  const human = { kind: 'human' } as const;
  const task = String(store.connection.prepare("SELECT external_id FROM tasks WHERE kind='task' LIMIT 1").get()!.external_id);
  type Mutation = DeliverableMutation<VersionInput>;
  const write = async (mutation: Mutation, op = randomUUID()) => writeDeliverable(store, human, op, mutation.kind === 'add'
    ? { ...mutation, ...prepareVersion(root, mutation) } : mutation);
  const file = (label: string, bytes: string) => ({ kind: 'file', role: 'whole', label, path: 'view.png', bytes: Buffer.from(bytes) } as const);
  const snapshot = join(temp, 'backup'), first = file('preview', 'first');
  const blobPath = (base: string, content: string) => {
    const digest = digestBytes(content);
    return join(base, digest.slice(0, 2), digest);
  };
  try {
    const op = randomUUID();
    const add: Mutation = { kind: 'add', target: { task, name: 'Preview' }, parts: [
      first, { ...file('detail', 'detail'), role: 'change', source: { label: 'preview', area: [0, 0, 1, 1] } },
      { kind: 'url', role: 'whole', ref: 'https://example.test', label: 'page' }] };
    const { id } = (await write(add, op)).body;
    assert.equal((await write(add, op)).replayed, true);
    const addPart = (parts: Extract<Mutation, { kind: 'add' }>['parts']) => write({ kind: 'add', target: { id }, parts });
    const same = await addPart([first]);
    assert.deepEqual(same.body.carried, ['preview', 'page']);
    const prior = readDeliverable(store, human, id, 1).parts;
    assert.deepEqual(readDeliverable(store, human, id).parts.map(p => p.part_id), prior.filter(p => p.role === 'whole').map(p => p.part_id));
    assert.equal((await write({ kind: 'add', target: { id }, basedOn: 1, drop: ['page'], parts: [file('preview', 'new')] })).body.number, 3);
    assert.deepEqual(readDeliverable(store, human, id).parts.map(p => p.label), ['preview']);
    assert.equal(readDeliverableFile(store, human, id, 1, 'preview').toString(), 'first');
    assert.equal(readDeliverableFile(store, human, id, 3, 'preview').toString(), 'new');
    assert.throws(() => readDeliverableFile(store, { kind: 'program', stage: 'condition', project: null, previewActor: human, attemptId: 'test' }, id, 1, 'preview'));
    await assert.rejects(addPart([{ ...first, label: 'bad label' }]), /label/);
    await assert.rejects(addPart([{ ...first, role: 'change' }]), error => error instanceof Problem && error.code === PROBLEM_CODE.invalidInput);
    await assert.rejects(addPart([{ ...first, bytes: undefined!, digest: digestBytes(first.bytes) } as typeof first]), /content/);
    await assert.rejects(addPart([file('duplicate', 'abandoned')]), /path/);
    assert.equal(store.connection.prepare('SELECT 1 FROM blobs WHERE digest=?').get(digestBytes('abandoned')), undefined);
    const orphan = blobPath(blobDirectory(root), 'abandoned');
    assert(existsSync(orphan));
    store.write(db => cleanBlobDirectory(root, db));
    assert.equal(existsSync(orphan), false);
    await write({ kind: 'drop', id, reason: 'Replaced' });
    const archived = readDeliverable(store, human, id).deliverable;
    await write({ kind: 'drop', id, reason: 'Second request' });
    assert.deepEqual(readDeliverable(store, human, id).deliverable, archived);
    await assert.rejects(addPart([]), /dropped/);
    await write({ kind: 'declare', task, name: 'Preview' });
    await assert.rejects(write({ kind: 'update', id, restore: true }),
      error => error instanceof Problem && error.code === PROBLEM_CODE.conflict);
    await write({ kind: 'update', id, name: 'Original', restore: true });
    assert.equal((await addPart([])).body.number, 4);
  } finally { store.close(); }
  await snapshotGroup(root, snapshot);
  const live = blobPath(blobDirectory(root), 'first'), backup = blobPath(join(snapshot, 'blobs'), 'first');
  assert.equal(statSync(live).ino, statSync(backup).ino);
  rmSync(live);
  restoreGroupMember(root, snapshot, 'control');
  assert.equal(readFileSync(live, 'utf8'), 'first');
  rmSync(live);
  writeFileSync(live, 'wrong', { mode: 0o600 });
  const other = join(temp, 'other-link');
  linkSync(live, other);
  restoreGroupMember(root, snapshot, 'control');
  assert.equal(readFileSync(live, 'utf8'), 'first');
  assert.equal(readFileSync(other, 'utf8'), 'wrong');
  const restored = statSync(live).ino;
  restoreGroupMember(root, snapshot, 'control');
  assert.equal(statSync(live).ino, restored);
  rmSync(backup);
  writeFileSync(backup, 'wrong', { mode: 0o600 });
  restoreGroupMember(root, snapshot, 'control');
  assert.equal(readFileSync(live, 'utf8'), 'first');
  writeFileSync(live, 'stale');
  assert.throws(() => restoreGroupMember(root, snapshot, 'control'), /digest mismatch/);
  assert.equal(readFileSync(live, 'utf8'), 'stale');
});

test('resending a file repairs its corrupt blob without changing other links', t => {
  const root = mkdtempSync(join(tmpdir(), 'deliverable-repair-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = Buffer.from('sample');
  mkdirSync(join(root, '.alpacawork'));
  const { digest } = prepareBlob(root, data, data.length);
  const path = join(blobDirectory(root), digest.slice(0, 2), digest);
  const backup = join(root, 'backup');
  linkSync(path, backup);
  writeFileSync(path, 'broken');
  prepareBlob(root, data, data.length);
  assert.deepEqual(readFileSync(path), data);
  assert.equal(readFileSync(backup, 'utf8'), 'broken');
});
