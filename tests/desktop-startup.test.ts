import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { createConnectionChanges } from '../apps/desktop/electron/connection.js';
import { pageSettings } from '../apps/desktop/src/messages.js';

test('a pending discovery leaves connection settings usable and cannot overwrite a new choice', async () => {
  const changes = createConnectionChanges();
  const slow = Promise.withResolvers<string>();
  let address = 'previous';
  const discovery = changes.probe('waiting', () => address === 'previous', () => slow.promise, found => {
    address = found;
    return 'connected';
  });

  const foreground = await changes.apply('busy', () => {
    address = 'manual';
    return 'connected';
  });
  slow.resolve('previous');
  assert.equal(foreground, 'connected');
  assert.equal(await discovery, 'waiting');
  assert.equal(address, 'manual');
});

test('the bundled startup page can load its language on WebKit without Object.hasOwn', () => {
  const hasOwn = Object.getOwnPropertyDescriptor(Object, 'hasOwn');
  const document = { documentElement: { lang: '' }, querySelectorAll: () => [] };
  Reflect.deleteProperty(Object, 'hasOwn');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document });
  try {
    assert.equal(pageSettings(new URLSearchParams({ lang: 'ja-JP' })).locale, 'ja');
    assert.equal(document.documentElement.lang, 'ja');
    assert.equal(pageSettings(new URLSearchParams({ lang: 'constructor' })).locale, 'en');
  } finally {
    if (hasOwn) Object.defineProperty(Object, 'hasOwn', hasOwn);
    Reflect.deleteProperty(globalThis, 'document');
  }
});

test('the first-run screen retries discovery and opens settings while a server address is needed', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const html = readFileSync(new URL('../apps/desktop/src/waiting.html', import.meta.url), 'utf8');
  const { window } = new JSDOM(html, { url: 'http://tauri.localhost/waiting.html?lang=ja' });
  const { document } = window;
  const globals = { window, document, location: window.location, matchMedia: () => ({ matches: false }) };
  const original = Object.getOwnPropertyDescriptors(globalThis);
  const commands: string[] = [];
  let localState = 'notInstalled';
  window.__TAURI__ = {
    core: {
      async invoke(command: string) {
        commands.push(command);
        if (command === 'try_server_connection') return 'automatic';
        if (command === 'local_server_status') return { state: localState };
      },
    },
  };

  try {
    for (const [key, value] of Object.entries(globals)) {
      Object.defineProperty(globalThis, key, { configurable: true, value });
    }
    await import('../apps/desktop/src/waiting.js');
    await setImmediate();
    const settings = document.querySelector<HTMLButtonElement>('#settings')!;
    assert.equal(commands.at(-1), 'open_waiting_connection_settings');
    settings.click();
    assert.equal(commands.at(-1), 'open_waiting_connection_settings');

    localState = 'stopped';
    context.mock.timers.tick(3000);
    await setImmediate();
    assert.equal(commands.at(-1), 'local_server_status');
    assert.equal(commands.filter(command => command === 'open_waiting_connection_settings').length, 2);

    localState = 'serving';
    window.dispatchEvent(new window.Event('alpacawork:retry-connection'));
    await setImmediate();
    const afterConnection = commands.length;
    context.mock.timers.tick(15_000);
    await setImmediate();
    assert.equal(commands.length, afterConnection);
  } finally {
    for (const key of Object.keys(globals)) {
      if (original[key]) Object.defineProperty(globalThis, key, original[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
    window.close();
  }
});

test('a dropped file or link cannot replace the desktop page', () => {
  const script = readFileSync(new URL('../apps/desktop/src-tauri/src/file-drop.js', import.meta.url), 'utf8');
  const { window } = new JSDOM('', { url: 'https://workspace.example.test/', runScripts: 'outside-only' });
  try {
    window.eval(script);
    const carry = (type: string, types: string[]) => {
      const event = new window.Event(type, { cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: { types } });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    for (const type of ['dragenter', 'dragover', 'drop']) {
      assert.equal(carry(type, ['Files']), true, `${type} of a file`);
      assert.equal(carry(type, ['text/uri-list']), true, `${type} of a link`);
      assert.equal(carry(type, ['text/plain']), false, `${type} of dragged text`);
    }
  } finally {
    window.close();
  }
});

test('a desktop window restores the page theme when it becomes visible again', async () => {
  const script = readFileSync(new URL('../apps/desktop/src-tauri/src/webview.js', import.meta.url), 'utf8');
  const { window } = new JSDOM('<html data-theme-choice="dark">', {
    url: 'https://workspace.example.test/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const root = window.document.documentElement;
  let nativeTheme: string | null = null;
  let firstRequest = true;
  const failures: unknown[] = [];
  try {
    window.matchMedia = () => new window.EventTarget() as MediaQueryList;
    window.console.error = (...args: unknown[]) => failures.push(args.at(-1));
    window.__TAURI__ = {
      core: {
        async invoke(command: string, { theme }: { theme: string | null }) {
          assert.equal(command, 'set_window_theme');
          if (firstRequest) {
            firstRequest = false;
            throw new Error('The native appearance was temporarily unavailable');
          }
          nativeTheme = theme;
        },
      },
    };
    window.eval(script);
    await setImmediate();
    assert.equal(firstRequest, false);
    window.dispatchEvent(new window.PageTransitionEvent('pageshow'));
    await setImmediate();
    assert.equal(nativeTheme, 'dark', 'page show recovers from the initial rejected request');

    root.dataset.themeChoice = 'light';
    await setImmediate();
    assert.equal(nativeTheme, 'light');

    root.dataset.themeChoice = 'dark';
    await setImmediate();
    assert.equal(nativeTheme, 'dark');

    nativeTheme = null;
    window.dispatchEvent(new window.PageTransitionEvent('pageshow', { persisted: true }));
    await setImmediate();
    assert.equal(nativeTheme, 'dark', 'returning to a cached page restores its choice');

    nativeTheme = null;
    window.dispatchEvent(new window.Event('focus'));
    await setImmediate();
    assert.equal(nativeTheme, 'dark', 'refocusing reapplies the visible page choice');

    nativeTheme = null;
    window.document.dispatchEvent(new window.Event('visibilitychange'));
    await setImmediate();
    assert.equal(nativeTheme, 'dark', 'showing the page reapplies its choice without focus');

    root.dataset.themeChoice = 'system';
    await setImmediate();
    assert.equal(nativeTheme, null);
    assert.deepEqual(failures.map(String), ['Error: The native appearance was temporarily unavailable']);
  } finally {
    window.close();
  }
});
