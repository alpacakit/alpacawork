/** An installation record written before the owner field is upgraded in memory when read. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InstallationStore } from '../apps/backend/test-dist/installation/store.js';

test('a version 4 record reads as version 5 with the owner as a string and is not rewritten', t => {
  const root = mkdtempSync(join(tmpdir(), 'installation-record-migration-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'installation.json'), uid = process.getuid!();
  const record = { version: 4, home: join(root, 'home'), uid, nodeExecutable: join(root, 'node'),
    releases: join(root, 'releases'), workspace: join(root, 'workspace'),
    workspaceIdentity: '00000000-0000-4000-8000-000000000001', service: null };
  const bytes = JSON.stringify(record) + '\n';
  writeFileSync(path, bytes, { mode: 0o600 });
  const store = new InstallationStore(path);
  const read = store.read();
  assert(read);
  assert.equal(read.version, 5);
  assert.equal(read.owner, String(uid));
  assert.equal('uid' in read, false);
  assert.equal(read.workspace, record.workspace);
  assert.equal(readFileSync(path, 'utf8'), bytes, 'reading does not rewrite the record');
  writeFileSync(path, JSON.stringify({ ...record, version: 3 }) + '\n', { mode: 0o600 });
  assert.throws(() => store.read(), (error: { reason?: { cause?: { kind?: string } } }) =>
    error.reason?.cause?.kind === 'installation_record_invalid');
});
