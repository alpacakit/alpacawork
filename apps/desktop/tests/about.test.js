import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import pkg from '../package.json' with { type: 'json' };
import { aboutPanelOptions } from '../electron/about.js';
import { labels } from '../electron/labels.js';

const builderConfig = readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8');

test('app info uses package metadata, matching copyright, and localized descriptions', () => {
  const copyright = builderConfig.match(/^copyright: "(.+)"$/m)?.[1];
  assert.ok(copyright);
  for (const text of Object.values(labels)) {
    assert.ok(text.aboutDescription);
    assert.deepEqual(aboutPanelOptions('1.2.3', text), {
      applicationName: pkg.productName,
      applicationVersion: '1.2.3',
      version: '',
      credits: text.aboutDescription,
      copyright,
      authors: [pkg.author],
      website: pkg.homepage,
    });
  }
  assert.equal(aboutPanelOptions('1.2.3', labels.en, '/tmp/icon.png').iconPath, '/tmp/icon.png');
});

test('the desktop icon uses the PWA manifest normal icon', () => {
  const web = new URL('../../web/', import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL('public/manifest.webmanifest', web), 'utf8'));
  const icon = manifest.icons.find(item => item.sizes === '512x512' && item.purpose === 'any');
  assert.ok(icon);
  assert.equal(builderConfig.match(/^icon: (.+)$/m)?.[1], '../web/public' + icon.src);
});
