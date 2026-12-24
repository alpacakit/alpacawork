import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drawTitlebar, titlebarOptions } from '../electron/titlebar.js';

test('platforms other than macOS keep their native title bar and an untouched page', () => {
  for (const platform of ['win32', 'linux']) {
    assert.deepEqual(titlebarOptions(platform), {});
    drawTitlebar(platform, { insertCSS: () => assert.fail('the page must stay as it is') });
  }
});
