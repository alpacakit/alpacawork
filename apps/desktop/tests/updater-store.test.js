import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createUpdaterStore } from '../electron/updater-store.js';

function temporaryUserData(t) {
  const root = mkdtempSync(join(tmpdir(), 'desktop-update-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  return root;
}

test('desktop update preferences and the suppressed failure survive reopening', t => {
  const root = temporaryUserData(t);
  const store = createUpdaterStore(root);
  assert.equal(store.read().automatic, true);
  store.update({
    automatic: false,
    suppressedFailure: { version: '0.2.1', code: 'signature' },
    unreachableSince: '2026-01-01T00:00:00.000Z',
    downloadedAt: '2026-01-02T00:00:00.000Z',
    downloadedVersion: '0.2.2',
  });
  assert.deepEqual(createUpdaterStore(root).read(), store.read());
  assert.deepEqual(readdirSync(root), ['desktop-update.json']);
});

test('defaults are used in memory and corrupt settings are logged and kept before the first write', t => {
  const root = temporaryUserData(t);
  const file = join(root, 'desktop-update.json');
  const invalid = '{"automatic":false,';
  writeFileSync(file, invalid);
  const errors = [];
  const recovered = createUpdaterStore(root, error => errors.push(error));
  assert.equal(recovered.read().automatic, true);
  assert.match(errors[0].message, /Could not parse desktop update settings/);
  assert.equal(readFileSync(file, 'utf8'), invalid);

  recovered.update({ automatic: false });
  assert.equal(createUpdaterStore(root).read().automatic, false);
  const backup = readdirSync(root).find(name => name.startsWith('desktop-update.json.corrupt-'));
  assert.ok(backup);
  assert.equal(readFileSync(join(root, backup), 'utf8'), invalid);
  assert.ok(errors[1].message.includes(backup));
});
