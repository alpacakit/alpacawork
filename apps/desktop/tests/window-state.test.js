import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createWindowStateStore, createWorkspaceRestoration, workspaceRestore } from '../electron/window-state.js';

const primary = { workArea: { x: 0, y: 0, width: 1440, height: 900 } };
const secondary = { workArea: { x: -1280, y: 0, width: 1280, height: 800 } };
const server = new URL('https://desk.example.invalid');
const state = {
  bounds: { x: -1200, y: 50, width: 1000, height: 600 },
  url: server.href + '?task=one#history',
  minimized: true,
  backgroundRestore: true,
};

function recordingWindow() {
  const calls = [];
  const window = Object.assign(new EventEmitter(), {
    show: () => calls.push('show'),
    showInactive: () => calls.push('showInactive'),
    minimize: () => calls.push('minimize'),
  });
  return { window, calls };
}

test('only a background restart restores a minimized workspace without focusing it', t => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-window-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const store = createWindowStateStore(root);
  assert.equal(store.consume(), null);
  store.save(state);
  const startup = createWorkspaceRestoration();
  startup.remember(store.consume());
  const restored = workspaceRestore(startup.read(), server, [primary, secondary], primary);
  assert.equal(restored.url.href, state.url);
  assert.deepEqual(restored.bounds, state.bounds);

  const background = recordingWindow();
  startup.show(background.window, { connected: true });
  assert.deepEqual(background.calls, ['showInactive', 'minimize']);
  assert.equal(startup.read(), null);

  const saved = store.consume();
  assert.deepEqual(saved, { ...state, backgroundRestore: false });
  const normal = recordingWindow();
  startup.remember(saved);
  startup.show(normal.window, { connected: true });
  assert.deepEqual(normal.calls, ['show']);
});

test('focusing the waiting window opens the connected workspace in view', () => {
  const startup = createWorkspaceRestoration();
  startup.remember(state);
  const waiting = recordingWindow();
  startup.show(waiting.window, { connected: false });
  assert.deepEqual(waiting.calls, ['showInactive', 'minimize']);
  waiting.window.emit('focus');

  const connected = recordingWindow();
  startup.show(connected.window, { connected: true });
  assert.deepEqual(connected.calls, ['show']);
});

test('restoration fits the window to a remaining display and binds the saved route to the verified server', () => {
  const restore = workspaceRestore({ ...state, url: 'https://other.invalid/elsewhere' }, server, [primary], primary);
  assert.equal(restore.url.href, server.href);
  assert.deepEqual(restore.bounds, { ...state.bounds, x: 0 });
  const invalid = workspaceRestore({ ...state, bounds: { ...state.bounds, width: -1 } }, server, [primary], primary);
  assert.equal(invalid.bounds, undefined);
});
