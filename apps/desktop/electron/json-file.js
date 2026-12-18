import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';

export function readJson(file, onInvalid = () => null) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    if (error instanceof SyntaxError) return onInvalid(error);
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
