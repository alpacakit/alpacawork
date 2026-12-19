import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hiddenTitlebar, markHiddenTitlebar, titlebarOptions } from '../electron/titlebar.js';

test('only macOS hides the native title bar while keeping its traffic lights', () => {
  assert.equal(hiddenTitlebar('darwin'), true);
  assert.deepEqual(titlebarOptions('darwin'), { titleBarStyle: 'hidden' });
  for (const platform of ['win32', 'linux']) {
    assert.equal(hiddenTitlebar(platform), false);
    assert.deepEqual(titlebarOptions(platform), {});
  }
  const dataset = {};
  const previous = globalThis.document;
  try {
    globalThis.document = { documentElement: { dataset } };
    markHiddenTitlebar('linux');
    assert.equal(dataset.desktopTitlebar, undefined);
    markHiddenTitlebar('darwin');
    assert.equal(dataset.desktopTitlebar, 'hidden');
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});
