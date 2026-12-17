import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { platform } from '@alpacawork/core';
import { isUiLocale } from '@alpacawork/core/ui-language';

export function themeSource(value) {
  return value === 'light' || value === 'dark' ? value : 'system';
}

export function openDesktopPreferences(file, systemLanguage, log) {
  let saved;
  try {
    saved = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') {
      // JSON parse messages can include file contents, including the notification seed.
      log(new Error(`Could not read desktop preferences (${error.code ?? error.name})`));
    }
  }
  const savedSeed = saved?.notificationSeed;
  const hasSeed = typeof savedSeed === 'string' && /^[a-f0-9]{64}$/.test(savedSeed);
  const seed = hasSeed ? savedSeed : randomBytes(32).toString('hex');
  let appearance = {
    language: isUiLocale(saved?.appearance?.language) ? saved.appearance.language : systemLanguage,
    theme: themeSource(saved?.appearance?.theme),
  };
  function persist(next) {
    platform.files.writePrivate(file, JSON.stringify({ appearance: next, notificationSeed: seed }));
  }
  if (!hasSeed) {
    // Keep using system defaults until the person changes a choice.
    try { persist(saved?.appearance); }
    catch (error) { log(new Error('Could not save the desktop notification identity', { cause: error })); }
  }
  return {
    get appearance() { return appearance; },
    saveAppearance(key, value) {
      if (key === 'language' ? !isUiLocale(value) : key !== 'theme' || themeSource(value) !== value)
        throw new Error('Invalid desktop appearance');
      const next = { ...appearance, [key]: value };
      persist(next);
      appearance = next;
      return appearance;
    },
    notificationToken(origin) {
      return createHmac('sha256', seed).update(origin).digest('hex');
    },
  };
}

export function serverGuide(language) {
  const directory = isUiLocale(language) && language !== 'en' ? language + '/' : '';
  return 'https://github.com/alpacakit/alpacawork/blob/main/docs/' + directory + 'server.md';
}
