import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { historyDetailSchema, historyListSchema, historyRestorePlanSchema, historyRestoreResultSchema } from '@alpacawork/contract';
import { runNumber } from '@alpacawork/contract/run';
import { ControlStore } from '@alpacawork/db';
import { recordGitReference } from '@alpacawork/backend/test-dist/control/change-history-record.js';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { ControlTaskStore } from '@alpacawork/backend/test-dist/control/task-store.js';
import { callerWorkspace, conversationHeaders } from './coordinator-caller.fixture.ts';
import { assignResponsible, currentTaskHash } from './helpers/control-fixture.ts';
import { commandFetch } from './helpers/command-fetch.ts';

test('change history reads committed settings and protects a confirmed restore across edits and retries', async t => {
  const fixture = callerWorkspace(t);
  const commands = new ControlTaskCommands(fixture.root, { kind: 'human' });
  const own = (await commands.create({ parentId: fixture.project, userRequested: false,
    tasks: [{ title: 'Review the release process' }] })).tasks[0]!;
  const placement = await assignResponsible(fixture.root, own, 'codex');
  const run = fixture.heldRun({ task: own.id, placementId: placement.id });
  const authorization = `Alpacawork-Run ${run.env.ALPACAWORK_RUN}:${run.env.ALPACAWORK_RUN_TOKEN}`;
  const url = await fixture.start();
  const project = fixture.project;
  const rootPath = 'change-history';
  const get = (path: string, headers?: HeadersInit) =>
    fetch(new URL(`/api/${path}`, url), { headers, signal: AbortSignal.timeout(10_000) });
  const post = (path: string, value: object, opId = randomUUID(), extra?: HeadersInit) => {
    const headers = new Headers(extra);
    headers.set('Content-Type', 'application/json');
    headers.set('X-Alpacawork-Op-Id', opId);
    return commandFetch(new URL(`/api/${path}`, url), { method: 'POST', headers, body: JSON.stringify(value),
      signal: AbortSignal.timeout(10_000) });
  };
  const ok = async (request: Promise<Response>): Promise<unknown> => {
    const response = await request;
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const save = async (policy: string) => ok(post('commands/task/update', {
    task: project, expectedTaskHash: currentTaskHash(fixture.root, project), values: { project_policy: policy },
    reason: 'Save project policy in test',
  }));
  const list = (limit: number, before?: number) =>
    ok(get(`${rootPath}?project=${project}&kind=project-policy&limit=${limit}${before === undefined ? '' : `&before=${before}`}`))
      .then(body => historyListSchema.parse(body));
  const plan = (seq: number) => ok(post(`${rootPath}/restore-plan`, { mode: 'undo', seq }))
    .then(body => historyRestorePlanSchema.parse(body));
  const current = () => new ControlTaskStore(fixture.root).get(project).then(task => task.values.project_policy);

  await save('Ask for a sign-off before the release.');
  const coordinator = conversationHeaders(randomUUID());
  await ok(post('commands/task/update', {
    task: project, expectedTaskHash: currentTaskHash(fixture.root, project), values: { project_policy: 'Ask for a sign-off before the release.' },
  }, randomUUID(), coordinator));
  await ok(post('commands/task/update', {
    task: project, expectedTaskHash: currentTaskHash(fixture.root, project), values: { project_summary: 'Review the release process.' },
  }, randomUUID(), coordinator));
  const update = { task: project, expectedTaskHash: currentTaskHash(fixture.root, project),
    values: { project_policy: 'Ask for a sign-off before the canary and the release.' } };
  assert.equal((await post('commands/task/update', update, randomUUID(), { authorization })).status, 403);
  const refused = await post('commands/task/update', update, randomUUID(), coordinator);
  assert.equal(refused.status, 400);
  assert.equal((await refused.json()).error.issues[0].path, 'reason');
  const refusedCreation = await post('commands/task/new', {
    kind: 'project', parent: project, color: '#39659b', title: 'Project with a policy', values: update.values,
  }, randomUUID(), coordinator);
  assert.equal(refusedCreation.status, 400);
  assert.equal((await refusedCreation.json()).error.issues[0].path, 'reason');
  assert.equal((await list(10)).entries.length, 1, 'only the first save changed the policy');
  assert.equal(await current(), 'Ask for a sign-off before the release.');
  await ok(post('commands/task/update', update));
  const page = await list(1);
  assert.equal(page.entries.length, 1);
  const entry = page.entries[0]!;
  assert.equal(entry.target.id, project);
  assert.equal(page.nextBefore, entry.seq);
  assert.ok((await list(1, page.nextBefore!)).entries[0]!.seq < entry.seq);
  const detail = historyDetailSchema.parse(await ok(get(`${rootPath}/${entry.seq}`)));
  assert.deepEqual(detail.reason, { status: 'missing' });
  assert.ok(detail.changes.some(change => change.before === 'Ask for a sign-off before the release.'
    && change.after === 'Ask for a sign-off before the canary and the release.'));
  assert.equal((await get(rootPath, { authorization })).status, 403);
  assert.equal((await get(`${rootPath}/${entry.seq}`, { authorization })).status, 403);

  const pullRequest = (number: number) => `https://github.com/example/release/pull/${number}`;
  const store = new ControlStore(fixture.root);
  try {
    store.write(db => {
      for (const number of [17, 18]) {
        recordGitReference(db, { at: 1_700_000_000_000, project, actor: 'run', task: own.id, type: 'pr',
          ref: pullRequest(number), action: 'created', source: { runId: runNumber(run.env.ALPACAWORK_RUN!), branch: null } });
      }
    });
  } finally { store.close(); }
  const all = (limit: number, before?: number) =>
    ok(get(`${rootPath}?project=${project}&limit=${limit}${before === undefined ? '' : `&before=${before}`}`))
      .then(body => historyListSchema.parse(body));
  const currentPage = await all(2);
  assert.deepEqual(currentPage.entries.map(row => row.target.kind), ['project-policy', 'project-policy']);
  const lateObserved = await all(1, currentPage.nextBefore!);
  assert.equal(lateObserved.entries[0]!.target.id, pullRequest(18));
  assert.equal((await all(1, lateObserved.nextBefore!)).entries[0]!.target.id, pullRequest(17));
  const earlierPoint = historyRestorePlanSchema.parse(await ok(post(`${rootPath}/restore-plan`, {
    seq: lateObserved.entries[0]!.seq, mode: 'point',
  })));
  assert.deepEqual(earlierPoint.items.map(item => item.entry.seq), [entry.seq]);
  const search = (q: string) =>
    ok(get(`${rootPath}?project=${project}&q=${encodeURIComponent(q)}`)).then(body => historyListSchema.parse(body));
  assert.deepEqual((await search('PR #1')).entries.map(row => row.target.id), [pullRequest(18), pullRequest(17)]);
  assert.deepEqual((await search('17')).entries.map(row => row.target.id), [pullRequest(17)]);

  const confirmation = await plan(entry.seq);
  const selection = confirmation.items.filter(item => item.status === 'ready')
    .map(({ entry, expected }) => ({ seq: entry.seq, expected }));
  assert.equal(selection.length, 1);
  const intent = { ...confirmation.request, token: confirmation.token, items: selection, reason: 'Restore project policy in test' };
  assert.equal((await post(`${rootPath}/restore`, intent, randomUUID(), { authorization })).status, 403);
  await save('Record the sign-off in the release notes.');
  assert.equal((await post(`${rootPath}/restore`, intent)).status, 409);
  assert.equal(await current(), 'Record the sign-off in the release notes.');

  const fresh = await plan((await list(1)).entries[0]!.seq);
  const input = { ...fresh.request, token: fresh.token,
    items: fresh.items.filter(item => item.status === 'ready').map(({ entry, expected }) => ({ seq: entry.seq, expected })) };
  const opId = randomUUID();
  const staleEditHash = currentTaskHash(fixture.root, project);
  const result = historyRestoreResultSchema.parse(await ok(post(`${rootPath}/restore`, input, opId)));
  assert.equal(result.restored.length, 1);
  assert.deepEqual(historyDetailSchema.parse(await ok(get(`${rootPath}/${result.restored[0]}`))).reason, { status: 'missing' });
  assert.equal(await current(), 'Ask for a sign-off before the canary and the release.');
  assert.deepEqual(await ok(post(`${rootPath}/restore`, input, opId)), result);
  assert.deepEqual((await list(2)).entries.map(row => row.action), ['restored', 'updated']);
  assert.equal((await post('commands/task/update', {
    task: project, expectedTaskHash: staleEditHash, values: { project_policy: 'Stale editor overwrite' },
    reason: 'Stale edit in test',
  })).status, 409);
  assert.equal(await current(), 'Ask for a sign-off before the canary and the release.');

  const archived = (await commands.create({ kind: 'project', parentId: 'P1', userRequested: false,
    tasks: [{ title: 'Archived project' }] })).tasks[0]!.id;
  await ok(post('commands/task/update', {
    task: archived, expectedTaskHash: currentTaskHash(fixture.root, archived), values: { project_policy: 'Archived policy' },
    reason: 'Set archived project policy in test',
  }));
  const rows = historyListSchema.parse(await ok(get(`${rootPath}?project=${archived}&kind=project-policy`)));
  const active = await plan(rows.entries[0]!.seq);
  await commands.lifecycle({ id: archived, action: 'archive', expectedTaskHash: currentTaskHash(fixture.root, archived) });
  assert.equal((await plan(active.request.seq)).items[0]!.status, 'unsupported');
  assert.equal((await post(`${rootPath}/restore`, {
    ...active.request, token: active.token, reason: 'Restore archived project policy in test',
    items: active.items.map(({ entry, expected }) => ({ seq: entry.seq, expected })),
  })).status, 409);
  assert.equal((await new ControlTaskStore(fixture.root).get(archived)).values.project_policy, 'Archived policy');
});
