import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectionRequest, initialMethod } from '../apps/desktop/src/connection.js';
import { pageSettings } from '../apps/desktop/src/messages.js';

test('the bundled startup page can load its language on WebKit without Object.hasOwn', () => {
  const hasOwn = Object.getOwnPropertyDescriptor(Object, 'hasOwn');
  const document = { documentElement: { lang: '' } };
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

test('connection settings start on the saved method and never save an empty URL', () => {
  const start = (current: string | null, extra = {}) =>
    initialMethod({ current, readFailed: false, localSetup: true, issue: '', ...extra });
  assert.equal(start(null), 'auto');
  assert.equal(start('http://192.168.1.20:5499/'), 'manual');
  assert.equal(start(null, { issue: 'localUnavailable' }), 'setup');
  assert.equal(start(null, { issue: 'localUnavailable', localSetup: false }), 'auto');
  assert.equal(start(null, { readFailed: true, issue: 'localUnavailable' }), 'auto');

  assert.deepEqual(connectionRequest('manual', '  ', 'ja'), { issue: 'required' });
  assert.deepEqual(connectionRequest('manual', ' http://h:1/ ', 'ja'), { command: 'save_server_url', args: { url: 'http://h:1/' } });
  assert.deepEqual(connectionRequest('auto', 'http://h:1/', 'ja'), { command: 'save_server_url', args: { url: null } });
  assert.deepEqual(connectionRequest('setup', '', 'ja'), { command: 'use_local_server', args: { language: 'ja' } });
});
