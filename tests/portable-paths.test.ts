import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isAbsolutePath, isHomeRelativePath, pathRoot } from '@alpacawork/contract/paths';
import { folderNameProblem } from '@alpacawork/contract';
import { validTaskFileName } from '@alpacawork/contract/inputs';
import { platform } from '@alpacawork/core';
import { FileJournal } from '@alpacawork/backend/test-dist/control/file-journal.js';
import { saveTaskAttachment } from '@alpacawork/backend/test-dist/control/task-files.js';
import { FileWriter } from '@alpacawork/backend/test-dist/raw/storage.js';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { fileReference } from '@alpacawork/backend/test-dist/analysis/deliverables.js';
import { absolutePath } from '@alpacawork/backend/test-dist/installation/files.js';
import { validateSetupLocations, workspaceArgument } from '@alpacawork/backend/test-dist/workspace.js';
import { initializeControlFixture } from './helpers/control-fixture.ts';

test('contract path helpers recognize POSIX and Windows drive roots and keep naming checks structural', () => {
  assert.equal(pathRoot('/tmp/work'), '/');
  assert.equal(pathRoot('C:\\Users\\demo\\work'), 'C:\\');
  assert.equal(pathRoot('D:/projects/app'), 'D:/');
  assert.equal(pathRoot('z:\\a'), 'z:\\');
  for (const ok of ['/tmp/work', 'C:\\Users\\demo\\work', 'D:/projects/app', 'z:\\a']) {
    assert.equal(isAbsolutePath(ok), true, ok);
  }
  for (const bad of ['', 'relative/path', '~/work', '\\\\server\\share\\ws', '//server/share/ws', 'C:relative', 'C:', '/a\0b']) {
    assert.equal(pathRoot(bad), null, bad);
    assert.equal(isAbsolutePath(bad), false, bad);
  }
  assert.equal(isHomeRelativePath('~/code'), true);
  assert.equal(isHomeRelativePath('~\\code'), true);
  assert.equal(isHomeRelativePath('~'), true);
  assert.equal(isHomeRelativePath('/home/a'), false);

  // Structural checks only in contract; host-specific naming rules live in platform.paths.validName.
  assert.equal(folderNameProblem('CON'), null);
  assert.equal(folderNameProblem('note: 2'), null);
  assert.equal(folderNameProblem('a/b'), 'slash');
  assert.equal(folderNameProblem('a\\b'), 'slash');
  assert.equal(folderNameProblem('..'), 'dots');
  assert.equal(validTaskFileName('notes/CON.md'), true);
  assert.equal(validTaskFileName('notes/2026-12-11T09:44:37.log'), true);
  assert.equal(validTaskFileName('notes/作業メモ.md'), true);
  assert.equal(validTaskFileName('notes/../secret.md'), false);
  assert.equal(validTaskFileName('notes\\bad.md'), false);
  assert.equal(validTaskFileName('/abs/file.md'), false);
  assert.equal(validTaskFileName('C:\\abs\\file.md'), false);
});

test('POSIX hosts preserve existing POSIX filenames, case sensitivity, and attachment reads/deletes', async t => {
  if (process.platform === 'win32') return;
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'alpacawork-posix-names-')));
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

  // Probe whether the temp filesystem distinguishes case (macOS APFS defaults to case-insensitive).
  const probe = join(root, '.case-probe');
  writeFileSync(probe, 'x');
  const caseSensitiveFs = !existsSync(join(root, '.CASE-PROBE'));
  rmSync(probe);

  const names = caseSensitiveFs
    ? ['CON.md', '2026-12-11T09:44:37.log', 'Report.md', 'report.md']
    : ['CON.md', '2026-12-11T09:44:37.log', 'Report.md'];
  for (const name of names) {
    journal.putTaskFile({
      opId: globalThis.crypto.randomUUID(),
      task: task.id,
      name,
      bytes: Buffer.from(`content:${name}`),
      result: { ok: true },
      grant,
    });
    assert.equal(journal.readTaskFile(task.id, name).toString('utf8'), `content:${name}`);
  }

  // Backslash is rejected structurally on all hosts, and POSIX keeps main's absolutePath rule.
  assert.equal(platform.paths.caseInsensitiveNames, false);
  assert.equal(platform.paths.validName('a\\b'), false);
  assert.throws(() => absolutePath('/tmp/a\\b'));
  assert.throws(() => journal.putTaskFile({
    opId: globalThis.crypto.randomUUID(),
    task: task.id,
    name: 'notes\\bad.md',
    bytes: Buffer.from('bad'),
    result: { ok: true },
    grant,
  }));
  const checkWriter = new FileWriter(root);
  try {
    assert.throws(() => checkWriter.directory('tasks\\T1'));
  } finally { checkWriter.close(); }

  // Workspace root creation through a symlink resolves the real directory and restricts it to 0700.
  const realEmpty = join(root, 'empty-real');
  const linkedRoot = join(root, 'empty-link');
  mkdirSync(realEmpty, { mode: 0o755 });
  chmodSync(realEmpty, 0o755);
  symlinkSync(realEmpty, linkedRoot);
  assert.throws(() => platform.user.restrictPrivate(linkedRoot, { directory: true }));
  const linkedWriter = FileWriter.createFresh(linkedRoot);
  try {
    assert.equal(statSync(realEmpty).mode & 0o777, 0o700);
  } finally { linkedWriter.close(); }

  const req = globalThis.crypto.randomUUID();
  const saved = await saveTaskAttachment(root, task.id, req, 'report:v2.txt', Buffer.from('one'), globalThis.crypto.randomUUID(), grant);
  assert.equal(existsSync(join(root, 'tasks', task.id, saved.path)), true);

  assert.equal(platform.paths.workspaceLocationIssue('//server/share/alpacawork'), null);
  const claudeManaged = platform.paths.managedAgentConfigPaths('claude');
  assert(claudeManaged);
  assert.equal(claudeManaged.some(path => path.endsWith('/managed-settings.json')), true);
  assert.equal(claudeManaged.some(path => path.endsWith('/managed-settings.d')), true);
  assert.equal(claudeManaged.some(path => path.endsWith('/managed-mcp.json')), true);
  assert.equal(claudeManaged.some(path => path.endsWith('/CLAUDE.md')), true);
});

test('workspace argument, setup containment, and deliverable references enforce host path boundaries', t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'alpacawork-ws-loc-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, 'home');
  mkdirSync(home);
  assert.equal(workspaceArgument('~/data', dir, home), join(home, 'data'));
  for (const foreign of ['C:/work', 'D:\\work', '//server/share'])
    assert.throws(() => workspaceArgument(foreign, dir, home), /Windows drive and UNC path syntax/);
  assert.throws(() => validateSetupLocations(join(dir, 'ws'), join(dir, 'ws', 'releases'), false));
  assert.doesNotThrow(() => validateSetupLocations(join(dir, 'ws'), join(dir, 'ws-releases'), false));

  assert.equal(fileReference(dir, 'T1', 'notes/report.md'), join(dir, 'tasks', 'T1', 'notes', 'report.md'));
  assert.equal(fileReference(dir, 'T1', '../T2/secret.md'), null);
  assert.equal(fileReference(dir, 'T1', '.'), null);
  assert.equal(fileReference(dir, 'T1', 'https://example.com/report.md'), null);
  assert.equal(fileReference(dir, 'T1', join(dir, 'outside.md')), join(dir, 'outside.md'));
});
