import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { closeSync, constants, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { issueRunCredential } from '@alpacawork/backend/test-dist/control/credentials.js';
import { prepareVersion } from '@alpacawork/backend/test-dist/control/deliverable-versions.js';
import { writeDeliverable } from '@alpacawork/backend/test-dist/control/deliverables.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { deliverablePartPath } from '@alpacawork/contract';
import { ControlStore } from '@alpacawork/db';
import { RUN_FILES, runFolder } from '@alpacawork/contract/run';
import { tryLock } from '@alpacawork/core';
import { cliRun } from './helpers/http-cli.ts';
import { taskFlow } from './task-flow.fixture.ts';

async function readPart(url: string, version: string, label: string) {
  const [id, number] = version.split('@');
  const response = await fetch(new URL(deliverablePartPath(id, Number(number), label), url));
  assert.equal(response.status, 200);
  return Buffer.from(await response.arrayBuffer());
}

test('CLI links a deliverable, records the version checked and its evidence, and addresses the NG once', async t => {
  const f = await taskFlow(t);
  const { id: task, runId } = await f.work(await f.task('Review the export'));
  // Keep the fixture owner running while the server reconciles its workspace.
  const folder = runFolder(f.root, runId);
  mkdirSync(folder, { recursive: true });
  const lock = openSync(join(folder, RUN_FILES.managerLock), constants.O_RDWR | constants.O_CREAT, 0o600);
  t.after(() => closeSync(lock));
  assert.equal(tryLock(lock), true);
  const env = { ALPACAWORK_RUN: runId, ALPACAWORK_RUN_TOKEN: issueRunCredential(f.root, runId),
    XDG_CONFIG_HOME: join(f.root, 'config'), XDG_STATE_HOME: join(f.root, 'state') };
  const server = await startServer(f.root, 0);
  const cli = async (...args: string[]) => {
    const result = await cliRun(server.url, args, env);
    assert.equal(result.code, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const replay = async (...args: string[]) => {
    const command = [...args, '--op-id', randomUUID()];
    const receipt = await cli(...command);
    assert.deepEqual(await cli(...command), receipt);
    return receipt;
  };
  try {
    const file = join(f.root, 'export.bin'), evidence = join(f.root, 'inspection.txt');
    const draft = Buffer.from([0, 255, 13, 10]), fixed = Buffer.from([0, 255, 13, 10, 42]);
    writeFileSync(file, draft);
    const first = await replay('deliverable', 'add', '--new', 'Export', '--file', file + '=data');
    assert.equal(first.version, first.id + '@1');
    // A version added while the turn runs belongs to that turn.
    assert.equal((await cli('deliverable', 'get', first.id, '--versions'))[0].turn.number, 1);
    assert.equal((await cli('deliverable', 'get', first.id)).version.turn.number, 1);
    const checks = await cli('task', 'checklist', 'add', '--new', '--text', 'Inspect the export',
      '--pass', 'The final byte is present', '--how', 'self');
    const item = checks.groups[0].items[0].id;
    const linked = await cli('task', 'checklist', 'link', first.id, '--item', item);
    assert.deepEqual(linked.deliverables, [first.id]);

    writeFileSync(evidence, 'Missing final byte');
    const ng = await cli('task', 'checklist', 'ng', item, '--note', 'Truncated export',
      '--saw', first.version, '--evidence', evidence + '=inspection');
    assert.equal(ng.item.status, 'ng');
    const seq = ng.events.at(-1).seq;
    const proof = ng.verdictVersions[1]?.version;
    assert.match(proof, /^D\d+@1$/);
    assert.deepEqual(ng.verdictVersions, [
      { seq, role: 'subject', version: first.version }, { seq, role: 'evidence', version: proof },
    ]);
    assert.deepEqual(await readPart(server.url, proof, 'inspection'), Buffer.from('Missing final byte'));

    writeFileSync(file, fixed);
    const second = await replay('deliverable', 'add', first.id, '--based-on', first.version,
      '--file', file + '=data', '--addresses', item);
    assert.equal(second.version, first.id + '@2');
    assert.deepEqual(second.addresses, [seq]);
    assert.deepEqual(await readPart(server.url, first.version, 'data'), draft);
    assert.deepEqual(await readPart(server.url, second.version, 'data'), fixed);
    writeFileSync(evidence, 'All five bytes present');
    const ok = await replay('task', 'checklist', 'ok', item, '--note', 'Complete export',
      '--saw', second.version, '--evidence', evidence + '=inspection');
    assert.equal(ok.item.status, 'ok');
    const passed = ok.events.at(-1).seq;
    assert.deepEqual(ok.verdictVersions.slice(2), [
      { seq: passed, role: 'subject', version: second.version },
      { seq: passed, role: 'evidence', version: proof.split('@')[0] + '@2' },
    ]);
    assert.deepEqual(await cli('task', 'checklist', 'get', item), ok);
    const view = await cli('task', 'get', '--task', task);
    assert.deepEqual(view.deliverables, [first.id + ' Export — @2 (data)']);
  } finally { await server.close(); }
});

test('a picture tells its size in every version and comparison, a file of another kind none', async t => {
  const f = await taskFlow(t);
  const task = await f.plan('Draw the flow');
  const server = await startServer(f.root, 0);
  try {
    const drawing = join(f.root, 'flow.svg'), text = join(f.root, 'flow.txt');
    writeFileSync(drawing, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 400"/>');
    writeFileSync(text, 'flow');
    const cli = async (...args: string[]) => {
      const result = await cliRun(server.url, ['deliverable', ...args]);
      assert.equal(result.code, 0, result.stderr);
      return JSON.parse(result.stdout);
    };
    const { id } = await cli('add', '--task', task, '--new', 'Flow', '--file', drawing + '=picture', '--file', text + '=words');
    const sizes = (parts: { label: string; pixels?: number[] }[]) => parts.map(({ label, pixels }) => [label, pixels]);
    assert.deepEqual(sizes((await cli('get', id)).parts), [['picture', [800, 400]], ['words', undefined]]);
    writeFileSync(drawing, '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"/>');
    await cli('add', id, '--file', drawing + '=picture');
    const [pair] = (await cli('get', id, '--from', '1', '--to', '2')).parts;
    assert.deepEqual([pair.from.pixels, pair.to.pixels], [[800, 400], [20, 10]]);
  } finally { await server.close(); }
});

test('REST adds a version only when the multipart request carries its file bytes', async t => {
  const f = await taskFlow(t);
  const task = await f.plan('Publish a file');
  const server = await startServer(f.root, 0);
  try {
    const body = new FormData();
    body.set('input', JSON.stringify({ task, new: 'Export',
      parts: [{ kind: 'file', role: 'whole', label: 'data', path: 'export.bin' }] }));
    const add = () => fetch(new URL('/api/commands/deliverable/add', server.url), {
      method: 'POST', headers: { 'X-Alpacawork-Op-Id': randomUUID() }, body,
    });
    const missing = await add();
    assert.equal(missing.status, 400, await missing.text());
    const bytes = new Uint8Array([0, 128, 255, 13, 10]);
    body.set('file0', new Blob([bytes]), 'export.bin');
    const response = await add();
    const result = await response.text();
    assert.equal(response.status, 200, result);
    const { id, version } = JSON.parse(result);
    assert.equal(version, id + '@1');
    assert.deepEqual(await readPart(server.url, version, 'data'), Buffer.from(bytes));
  } finally { await server.close(); }
});

test('CLI uploads a folder with colliding relative file labels as one version', async t => {
  const f = await taskFlow(t);
  const task = await f.plan('Publish a folder');
  const folder = join(f.root, 'bundle=files');
  const env = { XDG_CONFIG_HOME: join(f.root, 'config'), XDG_STATE_HOME: join(f.root, 'state') };
  const folders = ['first copy', 'first-copy', 'second', ...Array.from({ length: 7 }, (_, index) => 'view' + index)];
  for (const name of folders) {
    mkdirSync(join(folder, name), { recursive: true });
    writeFileSync(join(folder, name, 'view.txt'), name);
  }
  const server = await startServer(f.root, 0);
  try {
    const result = await cliRun(server.url, ['deliverable', 'add', '--task', task, '--new', 'Bundle', '--file', folder], env);
    assert.equal(result.code, 0, result.stderr);
    const { id, version, changed } = JSON.parse(result.stdout);
    assert.equal(version, id + '@1');
    assert.equal(changed.length, 10);
    assert.deepEqual(changed.slice(0, 3), ['first-copy-view.txt', 'first-copy-view.txt-2', 'second-view.txt']);
    const summary = await cliRun(server.url, ['task', 'get', '--task', task], env);
    assert.equal(summary.code, 0, summary.stderr);
    assert.deepEqual(JSON.parse(summary.stdout).deliverables, [id + ' Bundle — @1 (' + changed.slice(0, 8).join(', ') + ', and 2 more)']);
    for (const [index, label] of changed.slice(0, 3).entries())
      assert.deepEqual(await readPart(server.url, version, label), Buffer.from(folders[index]!));
  } finally { await server.close(); }
});

test('CLI exports a file and a folder with the same name without overwriting either', async t => {
  const f = await taskFlow(t);
  const task = await f.plan('Publish colliding paths');
  const store = new ControlStore(f.root);
  const longPrefix = 'あ'.repeat(84), longOne = longPrefix + 'あ', longTwo = longPrefix + 'い';
  let version: string;
  try {
    const parts = [
      { kind: 'file', role: 'whole', label: 'fixture', path: 'fixture', bytes: Buffer.from('top level file\n') },
      { kind: 'file', role: 'whole', label: 'pull', path: 'fixture/octo_app/pull-42.diff', bytes: Buffer.from('pull request diff\n') },
      { kind: 'file', role: 'whole', label: 'other', path: 'fixture-2', bytes: Buffer.from('other file\n') },
      { kind: 'file', role: 'whole', label: 'long-one', path: longOne, bytes: Buffer.from('long file one\n') },
      { kind: 'file', role: 'whole', label: 'long-two', path: longTwo, bytes: Buffer.from('long file two\n') },
      { kind: 'file', role: 'whole', label: 'long-one-child', path: longOne + '/child.txt', bytes: Buffer.from('long child one\n') },
      { kind: 'file', role: 'whole', label: 'long-two-child', path: longTwo + '/child.txt', bytes: Buffer.from('long child two\n') },
    ] as const;
    const { body } = await writeDeliverable(store, { kind: 'human' }, randomUUID(), {
      kind: 'add', target: { task, name: 'Colliding paths' }, ...prepareVersion(f.root, { parts }),
    });
    version = 'D' + body.id + '@' + body.number;
  } finally { store.close(); }
  const server = await startServer(f.root, 0);
  try {
    const destination = join(f.root, 'export');
    const env = { XDG_CONFIG_HOME: join(f.root, 'config'), XDG_STATE_HOME: join(f.root, 'state') };
    const result = await cliRun(server.url, ['deliverable', 'export', version, '--to', destination], env);
    assert.equal(result.code, 0, result.stderr);
    const output = JSON.parse(result.stdout) as { id: string; files: { label: string; path: string }[] };
    assert.equal(output.id, version);
    assert.deepEqual(output.files, [
      { label: 'fixture', path: 'fixture-3' },
      { label: 'pull', path: 'fixture/octo_app/pull-42.diff' },
      { label: 'other', path: 'fixture-2' },
      { label: 'long-one', path: longPrefix + '-2' },
      { label: 'long-two', path: longPrefix + '-3' },
      { label: 'long-one-child', path: longOne + '/child.txt' },
      { label: 'long-two-child', path: longTwo + '/child.txt' },
    ]);
    assert.equal(readFileSync(join(destination, 'fixture-3'), 'utf8'), 'top level file\n');
    assert.equal(readFileSync(join(destination, 'fixture/octo_app/pull-42.diff'), 'utf8'), 'pull request diff\n');
    assert.equal(readFileSync(join(destination, 'fixture-2'), 'utf8'), 'other file\n');
    assert.equal(readFileSync(join(destination, longPrefix + '-2'), 'utf8'), 'long file one\n');
    assert.equal(readFileSync(join(destination, longPrefix + '-3'), 'utf8'), 'long file two\n');
    assert.equal(readFileSync(join(destination, longOne, 'child.txt'), 'utf8'), 'long child one\n');
    assert.equal(readFileSync(join(destination, longTwo, 'child.txt'), 'utf8'), 'long child two\n');
  } finally { await server.close(); }
});
