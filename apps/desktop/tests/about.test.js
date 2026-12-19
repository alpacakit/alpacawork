import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PROJECT_META } from '@alpacawork/contract/project';
import builderConfig from '../electron-builder.config.mjs';
import { aboutPanelOptions } from '../electron/about.js';
import { labels } from '../electron/labels.js';

test('aboutPanelOptions formats localized descriptions and clears the AppKit build string', () => {
  for (const text of Object.values(labels)) {
    assert.ok(text.aboutDescription);
    assert.deepEqual(aboutPanelOptions('1.2.3', text), {
      applicationName: PROJECT_META.name,
      applicationVersion: '1.2.3',
      version: '',
      credits: text.aboutDescription,
      copyright: PROJECT_META.copyright,
      authors: [PROJECT_META.author],
      website: PROJECT_META.homepageUrl,
    });
  }
  assert.equal(aboutPanelOptions('1.2.3', labels.en, '/tmp/icon.png').iconPath, '/tmp/icon.png');
});

test('the desktop builder config packages the PWA icon and the shaped macOS Dock icon', () => {
  const manifest = JSON.parse(readFileSync(new URL('public/manifest.webmanifest', new URL('../../web/', import.meta.url)), 'utf8'));
  const icon = manifest.icons.find(item => item.sizes === '512x512' && item.purpose === 'any');
  assert.ok(icon);
  assert.equal(builderConfig.icon, `../web/public${icon.src}`);
  assert.ok(existsSync(new URL(builderConfig.icon, new URL('../', import.meta.url))));
  assert.equal(builderConfig.mac.icon, 'build/icon-macos.png');
  const macIcon = readFileSync(new URL('../' + builderConfig.mac.icon, import.meta.url));
  assert.equal(macIcon.toString('ascii', 1, 4), 'PNG');
  assert.equal(macIcon.readUInt32BE(16), 1024);
  assert.equal(macIcon.readUInt32BE(20), 1024);
});
