import { join } from 'node:path';
import { readJson, writeJson } from './json-file.js';

const defaults = {
  version: 1,
  automatic: true,
  suppressedVersion: null,
  unreachableSince: null,
  downloadedAt: null,
  downloadedVersion: null,
};

function version(value) {
  return typeof value === 'string' && value ? value : null;
}

function timestamp(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;
}

export function createUpdaterStore(userData) {
  const file = join(userData, 'desktop-update.json');
  const saved = readJson(file);
  let record = defaults;
  if (saved?.version === 1) {
    const downloadedAt = timestamp(saved.downloadedAt);
    const downloadedVersion = version(saved.downloadedVersion);
    record = {
      version: 1,
      automatic: typeof saved.automatic === 'boolean' ? saved.automatic : defaults.automatic,
      suppressedVersion: version(saved.suppressedVersion),
      unreachableSince: timestamp(saved.unreachableSince),
      downloadedAt: downloadedVersion ? downloadedAt : null,
      downloadedVersion: downloadedAt ? downloadedVersion : null,
    };
  }
  return {
    read: () => record,
    update(patch) {
      if (Object.entries(patch).every(([key, value]) => record[key] === value)) return;
      const next = { ...record, ...patch };
      writeJson(file, next);
      record = next;
    },
  };
}
