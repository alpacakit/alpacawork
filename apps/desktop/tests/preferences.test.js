import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openDesktopPreferences } from '../electron/preferences.js';

test('a chosen language and theme, and the notification identity, survive a restart', context => {
  const folder = mkdtempSync(join(tmpdir(), 'alpacawork-preferences-'));
  context.after(() => rmSync(folder, { recursive: true }));
  const file = join(folder, 'desktop-preferences.json');
  const open = () => openDesktopPreferences(file, 'en', error => { throw error; });

  const first = open();
  assert.deepEqual(first.appearance, { language: 'en', theme: 'system' });
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).appearance, undefined, 'defaults are not saved as choices');
  first.saveAppearance('language', 'ja');
  first.saveAppearance('theme', 'dark');

  const second = open();
  assert.deepEqual(second.appearance, { language: 'ja', theme: 'dark' });
  assert.equal(second.notificationToken('https://a.example'), first.notificationToken('https://a.example'));
});
