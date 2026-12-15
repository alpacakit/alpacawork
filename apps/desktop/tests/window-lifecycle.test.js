import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { createWindowLifecycle } from '../electron/window-lifecycle.js';

function openWindow(lifecycle) {
  const window = new EventEmitter();
  window.webContents = new EventEmitter();
  lifecycle.watch(window);
  return window;
}

function closeWindow(window) {
  let prevented = false;
  window.emit('close', { preventDefault: () => { prevented = true; } });
  if (!prevented) window.emit('closed');
  return !prevented;
}

test('closing a window cancels its work, while quitting closes windows even during setup', async () => {
  let stoppedRecovery = 0;
  const lifecycle = createWindowLifecycle(() => { stoppedRecovery++; });
  const main = openWindow(lifecycle);
  const settings = openWindow(lifecycle);
  const first = Promise.withResolvers();
  let installing;
  const install = lifecycle.install(settings, signal => {
    installing = signal;
    return first.promise;
  });

  assert.equal(closeWindow(settings), false);
  assert.equal(installing.aborted, true);
  assert.equal(lifecycle.signalFor(settings).aborted, false);
  assert.equal(lifecycle.signalFor(main).aborted, false);
  assert.equal(stoppedRecovery, 0);
  first.resolve();
  await install;

  assert.equal(closeWindow(settings), true);
  assert.equal(lifecycle.signalFor(settings).aborted, true);
  assert.equal(lifecycle.signalFor(main).aborted, false);
  const reopened = openWindow(lifecycle);
  const last = Promise.withResolvers();
  const pending = lifecycle.install(reopened, signal => {
    installing = signal;
    return last.promise;
  });
  lifecycle.quit();
  assert.equal(stoppedRecovery, 1);
  assert.equal(installing.aborted, true);
  assert.equal(lifecycle.signalFor(main).aborted, true);
  assert.equal(closeWindow(main), true);
  assert.equal(closeWindow(reopened), true);
  last.resolve();
  await pending;
});
