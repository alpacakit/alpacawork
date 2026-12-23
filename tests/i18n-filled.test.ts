import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

test('every shipped translation catalog is filled', () => {
  const result = spawnSync(process.execPath, ['check-filled.ts'], { cwd: new URL('../packages/i18n/', import.meta.url), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});
