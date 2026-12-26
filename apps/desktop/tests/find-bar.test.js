import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { createFindBar } from '../electron/find-bar.js';
import { findBarChannels as channels } from '../electron/find-bar-channels.js';

function openPage() {
  const page = new EventEmitter();
  page.highlighted = null;
  page.findInPage = (text, options) => { page.highlighted = { text, ...options }; };
  page.stopFindInPage = () => { page.highlighted = null; };
  page.focus = () => { page.focused = true; };
  return page;
}

test('closing the search or loading another document clears the matches and gives the page the keyboard', () => {
  const page = openPage();
  const shown = new Set();
  const window = Object.assign(new EventEmitter(), {
    webContents: page,
    getContentSize: () => [800, 600],
    contentView: { addChildView: view => shown.add(view), removeChildView: view => shown.delete(view) },
  });
  const ipc = new EventEmitter();
  const contents = Object.assign(new EventEmitter(), {
    ipc, send() {}, focus: () => { page.focused = false; }, setWindowOpenHandler() {}, loadURL: async () => {},
  });
  const view = { webContents: contents, setBorderRadius() {}, setBounds() {} };
  const findBar = createFindBar(window, { createView: () => view, url: 'find', text: () => ({}), fault: assert.fail });

  const leave = {
    close: () => ipc.emit(channels.close),
    load: () => page.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false }),
  };
  for (const end of Object.values(leave)) {
    findBar.show();
    ipc.emit(channels.search, {}, 'task');
    page.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
    assert.equal(shown.has(view), true);
    assert.equal(page.highlighted.text, 'task');
    end();
    assert.equal(shown.size, 0);
    assert.equal(page.highlighted, null);
    assert.equal(page.focused, true);
  }
});
