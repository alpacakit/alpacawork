import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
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

test('the desktop builder config resolves an existing icon file', () => {
  assert.equal(typeof builderConfig.icon, 'string');
  assert.ok(existsSync(new URL(builderConfig.icon, new URL('../', import.meta.url))));
});
