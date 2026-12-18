import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PROJECT_META } from '@alpacawork/contract/project';
import builderConfig from '../electron-builder.config.mjs';
import { aboutPanelOptions } from '../electron/about.js';
import { labels } from '../electron/labels.js';

test('app info and builder config share canonical project metadata and localized descriptions', () => {
  assert.equal(builderConfig.productName, PROJECT_META.name);
  assert.equal(builderConfig.copyright, PROJECT_META.copyright);
  assert.deepEqual(builderConfig.publish, {
    provider: 'github',
    owner: PROJECT_META.repository.owner,
    repo: PROJECT_META.repository.name,
  });
  assert.equal(builderConfig.linux.maintainer, PROJECT_META.author);
  assert.equal(builderConfig.linux.vendor, PROJECT_META.repository.owner);
  assert.equal(builderConfig.nsis.uninstallUrlInfoAbout, PROJECT_META.homepageUrl);
  assert.equal(builderConfig.nsis.uninstallUrlHelp, PROJECT_META.issuesUrl);
  assert.equal(builderConfig.nsis.uninstallUrlUpdateInfo, PROJECT_META.releasesUrl);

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

test('the desktop icon uses the PWA manifest normal icon', () => {
  const web = new URL('../../web/', import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL('public/manifest.webmanifest', web), 'utf8'));
  const icon = manifest.icons.find(item => item.sizes === '512x512' && item.purpose === 'any');
  assert.ok(icon);
  assert.equal(builderConfig.icon, '../web/public' + icon.src);
});
