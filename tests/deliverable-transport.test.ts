import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { collectHttpRoutes } from '@alpacakit/channels/http';
import { commandCatalog } from '@alpacawork/contract/commands';
import { INITIAL_RESTORE_ID, RECOVERY_PROTOCOL } from '@alpacawork/contract/recovery';
import { ControlStore } from '@alpacawork/db';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { serverCommands, serverCommandTree } from '@alpacawork/backend/test-dist/receiver/entries.js';
import { copyWorkspace, createOriginal, profiles, removeWorkspace } from '../scripts/dev-fixtures/fixture.ts';
import { commandUpload, deliverableFileResponse } from '@alpacawork/backend/test-dist/receiver/deliverable-transport.js';
import { main } from '@alpacawork/cli/test-dist/cli.js';

const routes = new Map<string, { parse: (input: Record<string, unknown>) => unknown; parseQuery: (params: Record<string, string[]>) => unknown }>();
collectHttpRoutes(commandCatalog.tree).forEach(route => routes.set(route.method + ' /api' + route.path, route.input));
const origin = 'http://127.0.0.1:1';
const post = (body: FormData) => new Request(origin, { method: 'POST', body });

test('CLI files, retries, verdict pins and exports use the registered routes and authenticated multipart requests', async t => {
  const root = mkdtempSync(join(tmpdir(), 'deliverable-cli-'));
  const env = process.env, exit = process.exitCode;
  t.after(() => {
    process.env = env;
    process.exitCode = exit;
    rmSync(root, { recursive: true, force: true });
  });
  process.env = { HOME: root, XDG_STATE_HOME: root, XDG_CONFIG_HOME: root, ALPACAWORK_WORKSPACE: root,
    ALPACAWORK_SERVER: origin, ALPACAWORK_RUN: 'R1', ALPACAWORK_RUN_TOKEN: 'a'.repeat(64) };
  const source = join(root, 'source'), crop = join(root, 'crop.png');
  mkdirSync(join(source, 'nested'), { recursive: true });
  const raw = Buffer.from([0, 255, 1, 13, 10]);
  writeFileSync(join(source, 'nested', 'page.png'), raw);
  writeFileSync(crop, 'crop');
  const calls: { path: string; input: unknown; uploads: Uint8Array[]; id: string | null }[] = [];
  const task = 'T' + 1;
  t.mock.method(process.stdout, 'write', () => true);
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const request = new Request(url, init);
    const path = new URL(url).pathname;
    assert.equal(request.headers.get('Authorization'), 'Alpacawork-Run R1:' + 'a'.repeat(64));
    if (path === '/api/runtime/recovery') return Response.json({ protocol: RECOVERY_PROTOCOL, restoreId: INITIAL_RESTORE_ID });
    if (path === '/api/deliverables/D1/versions/1/parts/nested-page.png') return new Response(raw);
    const route = routes.get(request.method + ' ' + path)!;
    const form = request.headers.get('content-type')?.startsWith('multipart/') ? await commandUpload(request, 100) : null;
    const input = request.method === 'GET' ? route.parseQuery(Object.fromEntries(
      [...new URL(url).searchParams].map(([k, v]) => [k, [v]]))) : route.parse(form?.values ?? await request.json());
    calls.push({ path, input, uploads: form?.uploads ?? [], id: request.headers.get('X-Alpacawork-Op-Id') });
    if (path.endsWith('/checklist/get')) return Response.json({ task, item: { how: 'self', status: 'unchecked', version: 2, generation: 0 }, review: null });
    if (path.endsWith('/export')) return Response.json({ id: 'D1@1', files: [{ label: 'nested-page.png', path: 'nested/page.png' }] });
    return Response.json({ id: 'D1' });
  });
  const add = ['deliverable', 'add', 'D1', '--file', source, '--change-file', crop + '=cut@nested-page.png:0,1,2,3',
    '--addresses', 'C2', '--addresses', '42', '--based-on', 'D1@1', '--op-id', 'repeat'];
  for (let attempt = 0; attempt < 2; attempt++) assert.equal(await main([...add]), 0);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(calls[0]!.id, 'repeat');
  assert.deepEqual(calls[0]!.uploads, [Uint8Array.from(raw), Uint8Array.from(Buffer.from('crop'))]);
  assert.deepEqual(calls[0]!.input, { id: 'D1', basedOn: 'D1@1', addresses: ['C2', '42'], parts: [
    { kind: 'file', role: 'whole', label: 'nested-page.png', path: 'nested/page.png' },
    { kind: 'file', role: 'change', label: 'cut', path: 'crop.png', source: { label: 'nested-page.png', area: [0, 1, 2, 3] } },
  ] });
  assert.equal(await main(['task', 'checklist', 'link', '--item', 'C2', 'D1', '--remove']), 0);
  assert.deepEqual(calls.at(-1)!.input, { item: 'C2', deliverable: 'D1', remove: true });
  assert.equal(await main(['task', 'checklist', 'ng', '--item', 'C2', '--saw', 'D1@1', '--note', 'overflow',
    '--evidence', crop + '=cut@D1@1#nested-page.png:1,2,3,4>D2']), 0);
  assert.deepEqual(calls.at(-1)!.input, { item: 'C2', version: 2, generation: 0, note: 'overflow', saw: ['D1@1'],
    evidence: [{ label: 'cut', path: 'crop.png', target: 'D2', source: { version: 'D1@1', label: 'nested-page.png', area: [1, 2, 3, 4] } }] });
  assert.deepEqual(calls.at(-1)!.uploads, [Uint8Array.from(Buffer.from('crop'))]);
  assert.equal(await main(['deliverable', 'get', 'D1', '--versions', '--only', 'marked', '--limit', '10']), 0);
  assert.deepEqual(calls.at(-1)!.input, { id: 'D1', versions: true, only: 'marked', limit: 10 });
  assert.equal(await main(['deliverable', 'get', '--task', task, '--item', 'C2']), 0);
  assert.deepEqual(calls.at(-1)!.input, { task, item: 'C2' });
  const destination = join(root, 'export');
  mkdirSync(destination);
  assert.equal(await main(['deliverable', 'export', 'D1@1', '--to', destination]), 0);
  assert.deepEqual(readFileSync(join(destination, 'nested/page.png')), raw);
});

test('multipart rejects duplicate, missing-index, text and oversized file fields and forged JSON content', async () => {
  for (const fields of [['file0', 'file0'], ['file1'], ['extra'], ['input']]) {
    const form = new FormData();
    form.set('input', '{}');
    for (const key of fields) form.append(key, new Blob(['a']), 'a');
    await assert.rejects(commandUpload(post(form), 1));
  }
  const form = new FormData();
  form.set('input', '{}');
  form.set('file0', 'text');
  await assert.rejects(commandUpload(post(form), 10));
  form.set('file0', new Blob(['long']), 'a');
  await assert.rejects(commandUpload(post(form), 1));
  const verdict = routes.get('POST /api/commands/task/checklist/ok')!;
  const pinned = { item: 'C1', version: 1, generation: 0, note: 'Checked' };
  assert.throws(() => verdict.parse({ ...pinned, saw: ['D1'] }));
  assert.throws(() => verdict.parse({ ...pinned, evidence: [{ label: 'a', path: 'a', bytes: [1] }] }));
  const add = routes.get('POST /api/commands/deliverable/add')!;
  for (const extra of [{ bytes: [0] }, { digest: 'a'.repeat(64) }, { blob: 'a'.repeat(64) }])
    assert.throws(() => add.parse({ id: 'D1', parts: [{ kind: 'file', label: 'a', path: 'a', role: 'whole', ...extra }] }));
  const get = routes.get('GET /api/commands/deliverable/get')!;
  assert.throws(() => get.parseQuery({ id: ['D1'], only: ['changed'] }));
  assert.throws(() => get.parseQuery({ id: ['D1'], versions: ['true'], only: ['changed'] }));
  assert.throws(() => get.parseQuery({ id: ['D1'], all: ['true'] }));
  assert.throws(() => get.parseQuery({ task: ['T1'], check: ['C2'] }));
  assert.throws(() => get.parseQuery({ task: ['T1'], item: ['K2'] }));
  assert.doesNotThrow(() => get.parseQuery({ id: ['D1'], from: ['1'], to: ['2'], only: ['changed'] }));
  assert.doesNotThrow(() => get.parseQuery({ id: ['D1'], checks: ['true'], all: ['true'] }));
});

test('registered entries persist one version per operation and serve authorized historical parts', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'deliverable-http-'));
  const original = createOriginal({ ...profiles.small, seed: 'deliverable-http' }, join(dir, 'cache')).root;
  const root = join(dir, 'workspace');
  copyWorkspace(original, root);
  t.after(() => { removeWorkspace(root); removeWorkspace(original); rmSync(dir, { recursive: true }); });
  const store = new ControlStore(root);
  const task = String(store.connection.prepare("SELECT external_id FROM tasks WHERE kind='task' LIMIT 1").get()!.external_id);
  store.close();
  const human = { kind: 'human' } as const;
  const invoke = async (name: string, input: Record<string, unknown>, opId = name, uploads: Uint8Array[] = [], historyAvailable = true) => {
    const command = serverCommandTree.commands.find(spec => spec.id === 'deliverable/' + name)!;
    const { implementation } = serverCommands.get(command.method + ' ' + command.path)!;
    const context = { root, caller: () => human, opId, uploads,
      versionTurns: async () => {
        if (!historyAvailable) throw new Problem(PROBLEM_CODE.unavailable, "History projection is unavailable");
        return new Map();
      } };
    const values = command.parse(input);
    const prepared = await implementation.prepareWrite?.(root, values, context);
    return command.handler(values, { ...context, ...prepared });
  };
  const { id } = await invoke('declare', { task, name: 'Preview' }) as { id: string };
  const add = (data: string) => invoke('add', { id, parts: [
    { label: 'video', kind: 'file', role: 'whole', path: 'clip.mp4' },
  ] }, 'upload', [Buffer.from(data)]);
  const first = await add('abcd');
  assert.deepEqual(await add('abcd'), first);
  await assert.rejects(add('changed'));
  await assert.rejects(invoke('get', { id, versions: true }, 'unavailable', [], false), /History projection is unavailable/);
  const history = await invoke('get', { id, versions: true, only: 'marked' }) as { number: number; turn: unknown }[];
  assert.deepEqual(history.map(({ number, turn }) => ({ number, turn })), [{ number: 1, turn: null }]);
  await invoke('add', { id, change: 'Reviewed', basedOn: id + '@1' }, 'second');
  await invoke('get', { id, from: 1, to: 2 });
  const frame = await invoke('get', { id, version: 1 }) as { version: { turn: unknown } };
  assert.equal(frame.version.turn, null);
  await invoke('get', { task });
  assert.equal((await invoke('get', { task, item: 'C2' }) as { item: string }).item, 'C2');
  assert.deepEqual(await invoke('export', { id: id + '@1' }), { id: id + '@1', files: [{ label: 'video', path: 'clip.mp4' }] });
  const request = new Request(origin, { headers: { range: 'bytes=1-2' } });
  const range = deliverableFileResponse(root, human, request, id, '1', 'video');
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('content-range'), 'bytes 1-2/4');
  assert.equal(await range.text(), 'bc');
  const invalid = new Request(origin, { headers: { range: 'bytes=4-' } });
  assert.equal(deliverableFileResponse(root, human, invalid, id, '1', 'video').status, 416);
  assert.throws(() => deliverableFileResponse(root, { kind: 'program', stage: 'condition', project: null, previewActor: human,
    attemptId: 'denied' }, request, id, '1', 'video'));
  await invoke('drop', { id, reason: 'Superseded' });
  await invoke('update', { id, restore: true, name: 'Restored' });
});
