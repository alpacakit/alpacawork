import { randomUUID } from 'node:crypto';
import { renameSync } from 'node:fs';
import { join } from 'node:path';
import { readJson, writeJson } from './json-file.js';
import { isPermanentFailure } from './update-policy.js';

const defaults = {
  version: 1,
  automatic: true,
  suppressedFailure: null,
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

export function createUpdaterStore(userData, fault = console.error) {
  const file = join(userData, 'desktop-update.json');
  let invalid = false;
  const saved = readJson(file, error => {
    invalid = true;
    fault(new Error(`Could not parse desktop update settings at ${file}`, { cause: error }));
    return null;
  });
  let record = defaults;
  if (saved?.version === 1) {
    const downloadedAt = timestamp(saved.downloadedAt);
    const downloadedVersion = version(saved.downloadedVersion);
    const suppressedVersion = version(saved.suppressedFailure?.version);
    const code = saved.suppressedFailure?.code;
    record = {
      version: 1,
      automatic: typeof saved.automatic === 'boolean' ? saved.automatic : defaults.automatic,
      suppressedFailure: suppressedVersion && isPermanentFailure(code) ? { version: suppressedVersion, code } : null,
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
      // Use defaults in memory after a read failure. Keep the original bytes
      // before the first replacement, and abort the write if that move fails.
      if (invalid) {
        const destination = file + '.corrupt-' + randomUUID();
        renameSync(file, destination);
        invalid = false;
        fault(new Error(`Preserved corrupt desktop update settings at ${destination}`));
      }
      writeJson(file, next);
      record = next;
    },
  };
}
