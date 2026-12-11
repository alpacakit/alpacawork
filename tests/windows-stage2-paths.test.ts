import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  isAbsolutePath,
  isHomeRelativePath,
  isValidPortableSegment,
  isWindowsReservedName,
} from '@alpacawork/contract/paths';
import { folderNameProblem } from '@alpacawork/contract';
import { validTaskFileName } from '@alpacawork/contract/inputs';
import { FileJournal } from '@alpacawork/backend/test-dist/control/file-journal.js';
import { saveTaskAttachment } from '@alpacawork/backend/test-dist/control/task-files.js';
import { FileWriter } from '@alpacawork/backend/test-dist/raw/storage.js';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { validateSetupLocations, workspaceArgument } from '@alpacawork/backend/test-dist/workspace.js';
import { initializeControlFixture } from './helpers/control-fixture.ts';

test('contract path rules accept POSIX and Windows drive absolute paths and reject unsafe Windows names', () => {
  for (const ok of ['/tmp/work', 'C:\\Users\\demo\\work', 'D:/projects/app', 'z:\\a']) {
    assert.equal(isAbsolutePath(ok), true, ok);
  }
  for (const bad of ['', 'relative/path', '~/work', '\\\\server\\share\\ws', '//server/share/ws', 'C:relative', 'C:']) {
    assert.equal(isAbsolutePath(bad), false, bad);
  }
  assert.equal(isHomeRelativePath('~/code'), true);
  assert.equal(isHomeRelativePath('~\\code'), true);
  assert.equal(isHomeRelativePath('~'), true);
  assert.equal(isHomeRelativePath('/home/a'), false);

  for (const reserved of ['CON', 'con', 'prn.txt', 'AUX.tar.gz', 'NUL ', 'COM1', 'com9.log', 'COM¹', 'LPT²', 'CONIN$', 'CONOUT$.md']) {
    assert.equal(isWindowsReservedName(reserved), true, reserved);
    assert.equal(isValidPortableSegment(reserved), false, reserved);
    assert.equal(folderNameProblem(reserved), 'invalid', reserved);
  }
  for (const invalid of ['tail.', 'tail ', 'a:b', 'a*b', 'a?b', 'a<b', 'a>b', 'a|b', 'a"b']) {
    assert.equal(isValidPortableSegment(invalid), false, invalid);
    assert.equal(folderNameProblem(invalid), 'invalid', invalid);
  }
  assert.equal(validTaskFileName('notes/CON.md'), false);
  assert.equal(validTaskFileName('notes/trailing .md'), true);
  assert.equal(validTaskFileName('notes/trailing.'), false);
  assert.equal(validTaskFileName('notes/作業メモ.md'), true);
});

test('file journal rejects Windows-unsafe names and case-insensitive collisions; attachments sanitize and disambiguate', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'alpacawork-win-names-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const writer = new FileWriter(root);
  writeFileSync(join(root, 'config.yaml'), 'agents: {}\n');
  let project: string;
  try { project = initializeControlFixture(root); } finally { writer.close(); }
  const task = (await new ControlTaskCommands(root, { kind: 'human' }).create({
    parentId: project, userRequested: null, tasks: [{ title: 'Naming' }],
  })).tasks[0]!;
  const journal = new FileJournal(root);
  const grant = () => ({ task: task.id, actor: { kind: 'human' as const } });

  assert.throws(() => journal.putTaskFile({
    opId: globalThis.crypto.randomUUID(),
    task: task.id,
    name: 'CON.md',
    bytes: Buffer.from('nope'),
    result: { ok: true },
    grant,
  }), /Invalid Task file path/);

  assert.throws(() => journal.putTaskFile({
    opId: globalThis.crypto.randomUUID(),
    task: task.id,
    name: 'bad:name.md',
    bytes: Buffer.from('nope'),
    result: { ok: true },
    grant,
  }), /Invalid Task file path/);

  journal.putTaskFile({
    opId: globalThis.crypto.randomUUID(),
    task: task.id,
    name: 'Report.md',
    bytes: Buffer.from('first'),
    result: { ok: true },
    grant,
  });

  assert.throws(() => journal.putTaskFile({
    opId: globalThis.crypto.randomUUID(),
    task: task.id,
    name: 'report.md',
    bytes: Buffer.from('collision'),
    result: { ok: true },
    grant,
  }), { code: 'conflict' });

  const req = globalThis.crypto.randomUUID();
  const reserved = await saveTaskAttachment(root, task.id, req, 'CON.txt', Buffer.from('one'), globalThis.crypto.randomUUID(), grant);
  const reservedName = reserved.path.split('/').at(-1)!;
  assert.equal(reservedName.toLowerCase().startsWith('con.'), false);
  assert.equal(existsSync(join(root, 'tasks', task.id, reserved.path)), true);

  const first = await saveTaskAttachment(root, task.id, req, 'Photo.png', Buffer.from('a'), globalThis.crypto.randomUUID(), grant);
  const second = await saveTaskAttachment(root, task.id, req, 'photo.png', Buffer.from('b'), globalThis.crypto.randomUUID(), grant);
  assert.notEqual(first.path.toLowerCase(), second.path.toLowerCase());
});

test('workspace argument expands home and setup location validation checks containment', t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'alpacawork-ws-loc-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, 'home');
  mkdirSync(home);
  assert.equal(workspaceArgument('~/data', dir, home), join(home, 'data'));
  assert.throws(() => validateSetupLocations(join(dir, 'ws'), join(dir, 'ws', 'releases'), false));
  assert.doesNotThrow(() => validateSetupLocations(join(dir, 'ws'), join(dir, 'ws-releases'), false));
});
