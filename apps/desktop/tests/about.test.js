import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { aboutPanelOptions } from '../electron/about.js';
import { labels } from '../electron/labels.js';

test('app info shows the app version alone and the desktop app kind in every language', () => {
  for (const text of Object.values(labels)) {
    assert.ok(text.aboutKind);
    assert.deepEqual(aboutPanelOptions('1.2.3', text), {
      applicationName: 'alpacawork',
      applicationVersion: '1.2.3',
      version: '',
      credits: text.aboutKind,
      copyright: 'Copyright © alpacakit',
    });
  }
});

test('the desktop icon uses the PWA manifest normal icon', () => {
  const web = new URL('../../web/', import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL('public/manifest.webmanifest', web), 'utf8'));
  const icon = manifest.icons.find(item => item.sizes === '512x512' && item.purpose === 'any');
  assert.ok(icon);
  assert.deepEqual(
    readFileSync(new URL('../build/icon.png', import.meta.url)),
    readFileSync(new URL('public' + icon.src, web)),
  );
});
