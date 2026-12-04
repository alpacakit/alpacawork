import assert from 'node:assert/strict';
import { test } from 'node:test';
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
