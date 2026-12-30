/** The check list filters rows, folder counts, and folders without a row by the scope the rows are registered in. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openControlDatabase } from '@alpacawork/db';
import { findChecks, getCheck, listChecks } from '@alpacawork/backend/test-dist/control/check-catalog.js';
import { initializeControlFixture } from './helpers/control-fixture.ts';

function catalogFixture(t: import('node:test').TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'alpacawork-check-catalog-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const current = initializeControlFixture(root);
  const db = openControlDatabase(root, { busyTimeoutMs: 1000 });
  t.after(() => db.close());
  const project = (id: string) => String(db.prepare('SELECT id FROM tasks WHERE external_id=?').get(id)!.id);
  const insert = db.prepare(`INSERT INTO check_catalog_events(seq,project_task_id,entry,kind,definition,at,actor)
    VALUES (?,?,?,?,?,?,?)`);
  const at = '2026-09-25T00:00:00.000Z';
  let seq = 0;
  const event = (scope: string | null, entry: string, kind: string, definition: unknown) =>
    insert.run(++seq, scope === null ? null : project(scope), entry, kind, JSON.stringify(definition), at, '{"kind":"human"}');
  const folder = (scope: string | null, path: string, when: string) => event(scope, '/' + path, 'folder', { path, when });
  const added = (scope: string | null, id: string, path: string, text: string) =>
    event(scope, id, 'added', { path, text, when: 'When it matters', pass: 'It holds', how: 'self', from: [] });
  return { db, current, event, folder, added };
}

test('check list scope filters checks and counts folders by their registrations', t => {
  const { db, current, event, folder, added } = catalogFixture(t);
  folder(null, 'Quality', 'Quality work');
  added(null, 'K2', 'Quality', 'Global standalone');
  added(null, 'K4', 'Quality', 'Shared original');
  folder('P1', 'Local', 'Local work');
  added('P1', 'K6', 'Local', 'Parent local');
  added('P2', 'K7', 'Quality', 'Current own');
  event('P2', 'K8', 'followed', { global: 'K4', how: 'self' });
  added('P2', 'K9', 'Local', 'Current local');

  const ids = (under: string, options: { text?: string; scope?: 'global' | 'project' } = {}) =>
    listChecks(db, current, { under, ...options }).checks.map(check => check.id).sort();
  const counts = (options: { text?: string; scope?: 'global' | 'project' }) =>
    Object.fromEntries(listChecks(db, current, options).folders.map(each => [each.path, each.count]));

  assert.deepEqual(ids('Quality'), ['K2', 'K7', 'K8']);
  assert.deepEqual(ids('Local'), ['K6', 'K9']);
  assert.deepEqual(counts({}), { Quality: 3, Local: 2 });
  // Global includes both its independent and followed registrations.
  assert.deepEqual(ids('Quality', { scope: 'global' }), ['K2', 'K4']);
  assert.deepEqual(ids('Local', { scope: 'global' }), []);
  assert.deepEqual(counts({ scope: 'global' }), { Quality: 2 });
  // The project's list holds the current and ancestor projects' rows once, including the version following global K4.
  assert.deepEqual(ids('Quality', { scope: 'project' }), ['K7', 'K8']);
  assert.deepEqual(ids('Local', { scope: 'project' }), ['K6', 'K9']);
  assert.deepEqual(counts({ scope: 'project' }), { Quality: 2, Local: 2 });
  // A global number finds the project version that follows it, and the folder search keeps the selected scope's count.
  assert.deepEqual(ids('Quality', { scope: 'project', text: 'k4' }), ['K8']);
  assert.deepEqual(counts({ scope: 'global', text: 'quality' }), { Quality: 2 });
});

test('the sole global check stays visible when a project follows it', t => {
  const { db, current, event, folder, added } = catalogFixture(t);
  folder(null, 'Quality', 'Quality work');
  added(null, 'K2', 'Quality', 'Check for every project');
  event(current, 'K3', 'followed', { global: 'K2', how: 'test', command: 'test-quality' });

  const global = listChecks(db, current, { under: 'Quality', scope: 'global', text: 'k2' });
  assert.deepEqual(global.checks.map(({ id, project }) => ({ id, project })), [{ id: 'K2', project: null }]);
  assert.deepEqual(listChecks(db, current, { scope: 'global' }).folders.map(({ path, count }) => ({ path, count })),
    [{ path: 'Quality', count: 1 }]);
  assert.equal(getCheck(db, current, 'K2').check.how, 'self');
  assert.equal(getCheck(db, current, 'K2').replacement, undefined);
  assert.equal(getCheck(db, current, 'K3').check.command, 'test-quality');
  assert.deepEqual(listChecks(db, current, { under: 'Quality', scope: 'project' }).checks.map(check => check.id), ['K3']);
  assert.equal(findChecks(db, current, ['K2'])[0]?.id, 'K3');
});

test('project scope keeps the active override in the same order as all checks', t => {
  const { db, current, event, folder, added } = catalogFixture(t);
  folder(null, 'Quality', 'Quality work');
  added(null, 'K2', 'Quality', 'Check for every project');
  event('P1', 'K3', 'followed', { global: 'K2', how: 'self' });
  added(current, 'K4', 'Quality', 'A project check');
  event(current, 'K5', 'followed', { global: 'K2', how: 'test', command: 'test-quality' });

  const ids = (scope?: 'global' | 'project') =>
    listChecks(db, current, { under: 'Quality', scope }).checks.map(check => check.id);
  assert.deepEqual(ids('project'), ['K5', 'K4']);
  assert.deepEqual(ids(), ids('project'));
  assert.deepEqual(ids('global'), ['K2']);
  assert.deepEqual(listChecks(db, current, { scope: 'project' }).folders.map(({ path, count }) => ({ path, count })),
    [{ path: 'Quality', count: 2 }]);
  const parent = getCheck(db, current, 'K3');
  assert.equal(parent.check.id, 'K3');
  const [effective] = findChecks(db, current, ['K3']);
  assert.deepEqual(parent.replacement, { id: effective!.id, path: effective!.path });
});

test('a folder stays listed before it has checks unless a scope filters it out', t => {
  const root = mkdtempSync(join(tmpdir(), 'alpacawork-check-catalog-empty-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const current = initializeControlFixture(root);
  const db = openControlDatabase(root, { busyTimeoutMs: 1000 });
  t.after(() => db.close());
  const insert = db.prepare(`INSERT INTO check_catalog_events(seq,project_task_id,entry,kind,definition,at,actor)
    VALUES (?,?,?,?,?,?,?)`);
  const at = '2026-09-25T00:00:00.000Z';
  insert.run(1, null, '/Empty', 'folder', JSON.stringify({ path: 'Empty', when: 'Waiting for its first check' }), at, '{"kind":"human"}');
  insert.run(2, null, '/Used', 'folder', JSON.stringify({ path: 'Used', when: 'Used' }), at, '{"kind":"human"}');
  insert.run(3, null, 'K1', 'added', JSON.stringify({ path: 'Used', text: 'Global check', when: 'Used', pass: 'Holds', how: 'self', from: [] }),
    at, '{"kind":"human"}');

  const paths = (options: { scope?: 'global' | 'project' } = {}) =>
    listChecks(db, current, options).folders.map(folder => folder.path).sort();
  assert.deepEqual(paths(), ['Empty', 'Used']);
  assert.deepEqual(listChecks(db, current, {}).folders.find(folder => folder.path === 'Empty')!.count, 0);
  assert.deepEqual(paths({ scope: 'global' }), ['Used']);
  assert.deepEqual(paths({ scope: 'project' }), []);
});

test('a search also finds a check by its pass condition, and only then says that condition', t => {
  const { db, current, event, folder } = catalogFixture(t);
  folder('P2', 'Screens', 'Screen work');
  const added = (id: string, text: string, pass: string) =>
    event('P2', id, 'added', { path: 'Screens', text, when: 'When a screen changes', pass, how: 'self', from: [] });
  added('K1', 'Nothing shifts', 'Every frame of a fold is recorded');
  added('K2', 'Each frame is drawn once', 'No frame is dropped');
  const found = (text: string) => listChecks(db, current, { text }).checks.map(check => [check.id, check.pass]);
  assert.deepEqual(found('EVERY FRAME'), [['K1', 'Every frame of a fold is recorded']]);
  assert.deepEqual(found('frame'), [['K1', 'Every frame of a fold is recorded'], ['K2', undefined]]);
  assert.deepEqual(found('missing'), []);
});
