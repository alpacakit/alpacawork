import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createWindowStateStore, workspaceRestore } from '../electron/window-state.js';

const primary = { workArea: { x: 0, y: 0, width: 1440, height: 900 } };
const secondary = { workArea: { x: -1280, y: 0, width: 1280, height: 800 } };
const server = new URL('https://desk.example.invalid');
const state = {
  bounds: { x: -1200, y: 50, width: 1000, height: 600 },
  url: server.href + '?task=one#history',
  minimized: true,
  backgroundRestore: true,
};

test('an update restores the previous workspace once in the background', t => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-window-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const store = createWindowStateStore(root);
  assert.equal(store.consume(), null);
  store.save(state);
  const restored = workspaceRestore(store.consume(), server, [primary, secondary], primary);
  assert.equal(restored.backgroundRestore, true);
  assert.equal(restored.minimized, true);
  assert.equal(restored.url.href, state.url);
  assert.deepEqual(restored.bounds, state.bounds);
  assert.deepEqual(store.consume(), { ...state, backgroundRestore: false });
});

test('restoration fits the window to a remaining display and binds the saved route to the verified server', () => {
  const restore = workspaceRestore({ ...state, url: 'https://other.invalid/elsewhere' }, server, [primary], primary);
  assert.equal(restore.url.href, server.href);
  assert.deepEqual(restore.bounds, { ...state.bounds, x: 0 });
  const invalid = workspaceRestore({ ...state, bounds: { ...state.bounds, width: -1 } }, server, [primary], primary);
  assert.equal(invalid.bounds, undefined);
});
