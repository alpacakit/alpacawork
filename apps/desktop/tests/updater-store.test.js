import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createUpdaterStore } from '../electron/updater-store.js';

test('desktop update preferences survive reopening and corrupt JSON can be replaced', t => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-update-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const store = createUpdaterStore(root);
  assert.equal(store.read().automatic, true);
  store.update({
    automatic: false,
    suppressedVersion: '0.2.1',
    unreachableSince: '2026-01-01T00:00:00.000Z',
    downloadedAt: '2026-01-02T00:00:00.000Z',
    downloadedVersion: '0.2.2',
  });
  assert.deepEqual(createUpdaterStore(root).read(), store.read());
  assert.deepEqual(readdirSync(root), ['desktop-update.json']);
  writeFileSync(join(root, 'desktop-update.json'), '{ incomplete');
  const recovered = createUpdaterStore(root);
  assert.equal(recovered.read().automatic, true);
  assert.equal(recovered.read().downloadedVersion, null);
  recovered.update({ automatic: false });
  assert.equal(createUpdaterStore(root).read().automatic, false);
});
