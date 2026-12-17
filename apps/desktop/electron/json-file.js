import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';

export function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

export function writeJson(file, value) {
  const pending = file + '.' + randomUUID();
  try {
    writeFileSync(pending, JSON.stringify(value) + '\n', { mode: 0o600, flag: 'wx' });
    renameSync(pending, file);
  } finally {
    rmSync(pending, { force: true });
  }
}
