/**
 * TaskRepository's writer ports, which in the control code only TaskTransition and the repository itself call.
 * Types cannot say so.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const control = resolve(import.meta.dirname, '../apps/backend/src/control');
const WRITER_PORTS = { pattern: /saveBatch\(|insertLogs\(|writer\.save\(task/, owners: new Set(['task-transition.ts', 'task-store.ts']) };

test('control code writes Tasks only through TaskTransition', () => {
  const files = readdirSync(control, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.ts'));
  assert.ok(files.some(file => WRITER_PORTS.owners.has(file)), 'the owners are among the searched files');
  const found = files.filter(file => !WRITER_PORTS.owners.has(file))
    .flatMap(file => readFileSync(join(control, file), 'utf8').split('\n').flatMap((line, index) =>
      WRITER_PORTS.pattern.test(line) ? [`${file}:${index + 1}: ${line.trim()}`] : []));
  assert.deepEqual(found, []);
});
