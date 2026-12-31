import { commandFetch as fetch } from './helpers/command-fetch.ts';
/**
 * Who may do what, through the public HTTP entries: every HTTP act of authorize's table (ACTIONS, its only source)
 * tried by every caller over HTTP, as the server identifies them: a Run by its credential, the coordinator by its
 * conversation, with or without the user's words quoted, and a person. An act the table lets a caller do gets past
 * authorize and is refused, if at all, for facts the command checks after authorization. Versioned writes use a
 * stale version wherever possible. The pure decision is authorize.test.ts's.
 */
import { currentTaskLog } from './helpers/control-fixture.ts';
import { taskFlow, type Responsible, type Seat } from './task-flow.fixture.ts';
import { createFixtureRun } from './helpers/run-fixture.ts';
import { reconcileLinks } from './return-handling.fixture.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parse, stringify } from 'yaml';
import { problemSchema } from '@alpacawork/contract';
import { automationProgramListResultSchema, automationProgramSaveResultSchema } from '@alpacawork/contract/automation-program';
import { ACTIONS } from '@alpacawork/backend/test-dist/control/authorize.js';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { PlacementCommands } from '@alpacawork/backend/test-dist/control/placement-commands.js';
import { TaskReportService } from '@alpacawork/backend/test-dist/control/report.js';
import { TaskRequestService } from '@alpacawork/backend/test-dist/control/task-request.js';
import { issueRunCredential } from '@alpacawork/backend/test-dist/control/credentials.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { POLL_INTERVAL_MS } from '@alpacawork/backend/test-dist/poll-interval.js';
import { seedPolicy } from './helpers/policies.ts';

const human = { kind: 'human' } as const;
/** A version no Task, placement or config.yaml has: an allowed write is refused for it, after authorize. */
const STALE = 'a'.repeat(64);
/** The user's outside Codex conversation, where the coordinator speaks for the user. */
const CONVERSATION = 'control-actor-coordinator';
/** What the user said in the coordinator's live turn. */
const SAID = 'Please proceed with that';
/** A line of the project's policy, which the coordinator may quote too, though not as what the user said now. */
const POLICY = 'Delegated scope: you may revise previews without asking';

/** The Runs that call, by the Task they work on: F's is in another project; AG is a running project-P automation agent.run. */
const RUNS = ['A', 'C', 'W', 'S', 'H', 'R', 'F'] as const;
const AUTOMATION_RUNS = ['AG'] as const;
type Who = (typeof RUNS)[number] | (typeof AUTOMATION_RUNS)[number] | 'human' | 'coordinator' | 'policy' | 'utterance';
const everyone: Who[] = [...RUNS, ...AUTOMATION_RUNS, 'human', 'coordinator', 'policy', 'utterance'];
const coordinators: Who[] = ['coordinator', 'policy', 'utterance'];
const proxies: Who[] = ['human', 'coordinator', 'policy', 'utterance'];

/**
 * Project P (the fixture's, with a policy line) and project Q. In P: A, a top task whose responsible's Run works and
 * asked its children C and S; C with a worker W and a question to A it withdrew; the user's H, holding its question
 * to the user, with a worker that has no Run; the user's R, done and awaiting the review while its Run still runs, with a question it withdrew; the
 * user's R2, a review the user held; the user's E and A's E2, failed. In Q: F, at work. A dummy queued Run on C's worker
 * and one on A are what run stop stops. The server's own passes are off, so nothing launches or settles.
 */
async function actors(t: TestContext) {
  let cleanup!: () => void;
  let close: (() => Promise<void>) | undefined;
  const f = await taskFlow({ after: fn => { cleanup = fn; } });
  // No Run is launched in this test (scheduler passes are paused), so mark the fixture agent command absent.
  const configPath = join(f.root, 'config.yaml');
  const parsedConfig = parse(readFileSync(configPath, 'utf8')) as { agents: Record<string, { command?: string }> };
  parsedConfig.agents.fake.command = join(f.root, 'missing-agent');
  writeFileSync(configPath, stringify(parsedConfig), { mode: 0o600 });
  t.after(async () => {
    try { await close?.(); }
    finally { cleanup(); }
  });
  seedPolicy(f.root, f.project, `Development\n${POLICY}`);
  const other = (await f.commands.create({ kind: 'project', color: '#39659b', parentId: 'P1', userRequested: null,
    tasks: [{ title: 'Q' }] })).tasks[0].id as string;
  const A = await f.task('A'), a = await f.work(A);
  const C = await f.task('C', { parentId: A.id }), c = await f.work(C, a);
  const askedA = await f.ask(c);
  await f.withdraw(c, askedA);
  const worker = (await new PlacementCommands(f.root).placeMember({ taskId: C.id, profileKey: 'fake',
    expectedTaskHash: (await f.get(C.id)).hash, expectedResponsibleRevision: 1 }, human)).placement;
  const instructed = await new TaskRequestService(f.root).request({ task: C.id, agent: worker.id, body: 'Inspect',
    opId: randomUUID(), expectedTaskHash: (await f.get(C.id)).hash, expectedPlacementRevision: worker.revision },
  { kind: 'placement', placementId: C.placementId },
  { kind: 'run', runId: c.runId, placementId: C.placementId, taskId: C.id, role: 'owner', responsible: true });
  const w: Seat = { id: C.id, placementId: worker.id, runId: instructed.outcome.request.runId };
  f.start(w);
  const S = await f.task('S', { parentId: A.id }), s = await f.work(S, a);
  const H = await f.task('H', { parentId: A.id }), h = await f.work(H);
  const held = await f.ask(h, 'user');
  await f.person(H.id, 'held');
  const helper = (await new PlacementCommands(f.root).placeMember({ taskId: H.id, profileKey: 'fake',
    expectedTaskHash: (await f.get(H.id)).hash, expectedResponsibleRevision: 1 }, human)).placement;
  const R = await f.task('R', { userRequested: true }), r = await f.work(R);
  const askedUser = await f.ask(r, 'user');
  await f.withdraw(r, askedUser);
  await f.report(r, 'done');
  const R2 = await f.task('R2', { userRequested: true }), r2 = await f.work(R2);
  await f.report(r2, 'done');
  f.end(r2);
  await f.person(R2.id, 'held');
  const E = await f.task('E', { userRequested: true });
  f.end(await f.work(E), 'failed');
  const E3 = await f.task('Held user failure', { userRequested: true });
  f.end(await f.work(E3), 'failed');
  await f.person(E3.id, 'held');
  const E2 = await f.task('E2', { parentId: A.id });
  f.end(await f.work(E2, a), 'failed');
  const F = await f.task('F', { parentId: other }), runF = await f.work(F);
  reconcileLinks(f.root, other);
  assert.deepEqual(await Promise.all([A, C, S, H, R, R2, E, E2, F].map(task => f.state(task.id))),
    ['doing', 'doing', 'doing', 'held', 'waiting', 'held', 'error', 'error', 'doing']);
  const queued = (task: string, placementId: string) => f.store(runs => runs.write(tx => createFixtureRun(runs, tx, {
    task, placementId, requestId: randomUUID(), agent: 'fake', role: 'worker', resumes: null, continues: false,
    session: null, caller: null, cwd: f.root, launch: { adapter: 'codex', env: [], argv: ['unused'],
       path: '/bin', values: {} } }, 'Never launched')).id);
  const stops = { C: queued(C.id, worker.id), A: queued(A.id, `P${randomUUID()}`) };
  const agRunId = f.store(runs => runs.write(tx => {
    const created = tx.createAutomationRun({
      agent: 'fake',
      session: null,
      launch: { adapter: 'codex', env: [], argv: ['unused'], path: '/bin', values: {} },
      automation: {
        automationId: 'A1',
        runNumber: 1,
        previewId: null,
        operationId: randomUUID(),
        kind: 'agent',
        projectId: f.project,
        deadlineAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    }, 'Read-only automation agent run');
    tx.update({ ...created, state: 'running', started_at: new Date().toISOString(), pids: { manager: 1, agent: 2 } });
    return created.id;
  }));
  // The server's passes run every second: off for these tests, so no Run is launched, settled or found lost.
  const interval = globalThis.setInterval;
  globalThis.setInterval = ((callback: Parameters<typeof setInterval>[0], ms?: number, ...args: unknown[]) =>
    interval(callback, ms === POLL_INTERVAL_MS ? 3_600_000 : ms, ...args)) as typeof setInterval;
  let server: Awaited<ReturnType<typeof startServer>>;
  try { server = await startServer(f.root, 0, {
    verifyAutomationHttp: async url => url.hostname === 'example.invalid' ? null : 'http_destination_unreachable',
  }); } finally { globalThis.setInterval = interval; }
  close = () => server.close();
  const runs: Record<(typeof RUNS)[number], Seat> = { A: a, C: c, W: w, S: s, H: h, R: r, F: runF };
  const runIds: Record<(typeof RUNS)[number] | (typeof AUTOMATION_RUNS)[number], string> = {
    A: a.runId, C: c.runId, W: w.runId, S: s.runId, H: h.runId, R: r.runId, F: runF.runId, AG: agRunId,
  };
  /** Who calls: a Run by its credential, the coordinator by its conversation, or a person. */
  const headers = (who: Who): Record<string, string> => who === 'human' ? {}
    : coordinators.includes(who) ? { 'x-alpacawork-provider': 'codex', 'x-alpacawork-conversation': CONVERSATION }
    : { authorization: `Alpacawork-Run ${runIds[who as keyof typeof runIds]}:` +
      issueRunCredential(f.root, runIds[who as keyof typeof runIds]) };
  /** One request as `who`; a body that takes the user's words carries them for the coordinator that quotes. */
  const call = async (who: Who, request: Call) => {
    const quote = !request.quotes ? undefined : who === 'policy' ? POLICY : who === 'utterance' ? SAID : undefined;
    const body = request.body === undefined ? undefined
      : JSON.stringify({ ...request.body,
        // Only the target's own Run asks; a manager can return a held review without question options.
        ...(RUNS.includes(who as typeof RUNS[number]) && request.path === '/api/commands/task/report' && request.body.state === 'waiting' && request.body.task === runs[who as typeof RUNS[number]].id
          ? { askTo: 'user' } : {}), ...(quote === undefined ? {} : { quote }) });
    const response = await fetch(new URL(request.path, server.url), { method: request.method, body,
      headers: { 'content-type': 'application/json', ...headers(who), ...(request.method === 'GET' ? {} : request.execution ? { 'x-alpacawork-restore-id': 'initial' } : {
        'x-alpacawork-op-id': typeof request.body?.opId === 'string' ? request.body.opId : randomUUID() }),
      ...request.headers } });
    const text = await response.text();
    const refused = response.status === 403 ? problemSchema.parse(JSON.parse(text)).error : null;
    return { status: response.status, text, refused };
  };
  return { f, other, A, C, S, H, R, R2, E, E2, E3, F, worker, helper, runs, stops, held, askedA, askedUser, server, call };
}

/**
 * One request: what it sends, whether it carries the quoting coordinator's words (`--quote`, where its command takes
 * one), and what an allowed caller gets past authorize: by default the refusal of the stale version it names.
 */
type Call = { method: 'GET' | 'POST' | 'PUT'; path: string; body?: Record<string, unknown>; quotes?: boolean;
  headers?: Record<string, string>; execution?: true; allowed?: readonly number[] };
const get = (path: string): Call => ({ method: 'GET', path, allowed: [200] });
const post = (path: string, body: Record<string, unknown>, quotes = false): Call =>
  ({ method: 'POST', path, body: { ...body }, quotes });

function catalogFixture(h: Awaited<ReturnType<typeof actors>>) {
  const project = h.f.project;
  const send = async (who: Who, path: string, body: Record<string, unknown>) => {
    const result = await h.call(who, post(path, body));
    assert.equal(result.status, 200, result.text);
    return JSON.parse(result.text);
  };
  const revisions = async (scope: string) => JSON.parse((await h.call('human', get(`/api/commands/checklist/list?project=${scope}`))).text).projects;
  const promote = async () => {
    await send('human', '/api/commands/checklist/folder/set', { project: h.other, path: 'Code', when: 'Code changes', expectedRevision: 0 });
    const sources: { entry: string; revision: number }[] = [];
    for (const [scope, task] of [[project, h.C.id], [h.other, h.F.id]]) sources.push(await send('coordinator', '/api/commands/checklist/set', {
      project: scope, path: 'Code', text: `Shared ${scope}`, pass: 'Holds', how: 'self', when: 'Code changes', sourceTasks: [task],
      source: 'instruction', reason: 'Add shared check', expectedRevision: (await revisions(scope)).at(-1).revision }));
    const global = await send('coordinator', '/api/commands/checklist/promote', { project, checks: sources.map(each => each.entry),
      fit: sources.map(each => `${each.entry}@${each.revision}=Same here`), text: 'Shared', when: 'Code changes', pass: 'Holds', reason: 'Promote shared check',
      expectedRevision: (await revisions(project))[0].revision });
    return { sources, global };
  };
  return { send, revisions, promote };
}

test('every HTTP act of the table lets exactly its callers through the public entries, and names itself when it refuses', async t => {
  const h = await actors(t);
  const { A, C, H, R, R2, E, E2, E3, worker, f } = h;
  const task = (id: string) => ({ task: id, expectedTaskHash: STALE });
  const report = (id: string, fields: Record<string, unknown>) =>
    post('/api/commands/task/report', { ...task(id), ...(fields.state === 'done' ? { title: 'Report', description: 'The result is ready.' } : {}), opId: randomUUID(), ...fields }, true);
  const request = (id: string, fields: Record<string, unknown> = {}) => post('/api/commands/task/request',
    { ...task(id), instruction: 'Do the work', opId: randomUUID(), expectedPlacementRevision: 1, ...fields }, true);
  const settings = await (await fetch(new URL('/api/commands/config/get', h.server.url))).json() as
    { limits: Record<string, unknown>; agentsText: string };
  const files = [{ path: 'main.ts', source: `
export const config = { on: { event: 'signal' }, limits: { perDay: 1 } };
/** Review the result. */
export function run() { return { summary: 'Reviewed' }; }
` }];
  const draft = { under: f.project, name: 'Review completed tasks', files, reason: 'Synthetic setup' };
  const create = async (under: string) => {
    const result = await h.call('human', post('/api/commands/automation/new', { ...draft, under }));
    assert.equal(result.status, 200, result.text);
    return automationProgramSaveResultSchema.parse(JSON.parse(result.text)).automation;
  };
  const { id: automation, latest } = await create(f.project);
  const { id: foreignAutomation } = await create(h.other);
  const automationVersion = { automation, expectedHash: STALE };
  const getAutomation = get(`/api/commands/automation/get?automation=${automation}`);
  const automationRuns = get(`/api/commands/automation/run/list?automation=${automation}`);
  const automationList = get('/api/commands/automation/list');
  const scoped = await h.call('F', automationList);
  assert.equal(scoped.status, 200, scoped.text);
  assert.deepEqual(automationProgramListResultSchema.parse(JSON.parse(scoped.text)).automations.map(item => item.id), [foreignAutomation]);
  const catalog = catalogFixture(h);
  await catalog.send('human', '/api/commands/checklist/folder/set', { project: f.project, path: 'Code', when: 'Code changes', expectedRevision: 0 });
  const { global } = await catalog.promote();
  const rows: { act: string; refusals?: Partial<Record<Who, keyof typeof ACTIONS>>; call: Call; allow: readonly Who[]; notFound?: Who; note?: string; proxyAct?: string; runAct?: string }[] = [
    { act: 'automation.signal', call: post('/api/commands/automation/signal', { automation }), allow: ['A', 'C', 'W', 'S', 'R', ...proxies] },
    { act: 'automation.input', call: { ...get(`/api/commands/automation/input?task=${C.id}`), allowed: [404] },
      allow: everyone.filter(who => who !== 'F') },
    { act: 'automation.destination.set', call: { ...post('/api/commands/automation/destination/set', {
      under: f.project, name: 'Synthetic', url: 'https://example.invalid/fixture',
    }), allowed: [200] }, allow: ['human'] },
    { act: 'automation.destination.set.from_request', call: post('/api/commands/automation/destination/set', {
      under: f.project, name: 'Synthetic', sourceRequest: randomUUID(),
    }), allow: [], note: 'only the running screen coordinator, requires a delivered message' },
    { act: 'automation.hook.new', call: post('/api/commands/automation/hook/new', automationVersion), allow: proxies },
    { act: 'automation.hook.rotate', call: post('/api/commands/automation/hook/rotate', automationVersion), allow: ['human'] },
    { act: 'automation.hook.delete', call: post('/api/commands/automation/hook/delete', automationVersion), allow: ['human'] },
    { act: 'automation.hook.get', call: { ...get(`/api/automations/${automation}/hook`), allowed: [404] }, allow: ['human'] },
    { act: 'automation.operate', call: post('/api/commands/automation/operate', { operation: 'automation.disable', input: {} }), allow: [] },
    { act: 'sdk.write', call: { ...post('/api/commands/sdk/task/create', { projectId: f.project, title: 'SDK actor check' }), allowed: [200] }, allow: ['human'] },
    { act: 'automation.run.stop', call: { ...post('/api/commands/automation/run/stop', {
      automation, number: 1, expectedRunVersion: 1,
    }), allowed: [404] }, allow: proxies },
    { act: 'automation.run.now', call: post('/api/commands/automation/run/now', { automation }), allow: ['A', 'C', 'W', 'S', 'R', ...proxies] },
    { act: 'automation.types', call: get('/api/commands/automation/types'), allow: everyone },
    { act: 'automation.get', call: getAutomation, allow: everyone, notFound: 'F' },
    { act: 'automation.list', call: automationList, allow: everyone },
    { act: 'automation.calendar', call: get('/api/commands/automation/calendar?start=2026-12-01T00:00:00Z&end=2026-12-08T00:00:00Z'), allow: everyone },
    { act: 'automation.run.list', call: automationRuns, allow: everyone, notFound: 'F' },
    { act: 'automation.preview', call: { ...post('/api/commands/automation/preview', { automation }), allowed: [200] }, allow: everyone.filter(who => who !== 'AG'), notFound: 'F' },
    { act: 'automation.run.get', call: { ...get(`/api/commands/automation/run/get?automation=${automation}&number=1`), allowed: [404] }, allow: everyone, notFound: 'F' },
    { act: 'automation.try', call: post('/api/commands/automation/try', { automation, previewHash: STALE }), allow: ['A', 'C', 'W', 'S', 'R', ...proxies] },
    { act: 'automation.new', call: { ...post('/api/commands/automation/new', draft), allowed: [200] }, allow: ['A', 'C', 'W', 'S', 'R', ...proxies] },
    { act: 'automation.save', call: post('/api/commands/automation/save', { ...automationVersion, files, reason: 'Synthetic save' }), allow: ['A', 'C', 'W', 'S', 'R', ...proxies] },
    { act: 'automation.rename', call: post('/api/commands/automation/rename', { ...automationVersion, name: 'New name', reason: 'Synthetic rename' }), allow: proxies },
    { act: 'automation.versions', call: get(`/api/commands/automation/versions?automation=${automation}`), allow: everyone, notFound: 'F' },
    { act: 'automation.pull', call: get(`/api/commands/automation/pull?automation=${automation}`), allow: everyone, notFound: 'F' },
    { act: 'automation.destination.list', call: get(`/api/commands/automation/destination/list?under=${f.project}`), allow: everyone.filter(who => who !== 'F') },
    { act: 'automation.enable', call: post('/api/commands/automation/enable', { ...automationVersion, reason: 'Synthetic enable' }), allow: ['A', 'C', 'W', 'S', 'R', ...proxies] },
    { act: 'automation.approval.set', call: post('/api/commands/automation/approval/set', { ...automationVersion, approval: 'auto', reason: 'Synthetic approval' }), allow: ['human'] },
    { act: 'scoped-settings.read', call: get('/api/commands/scoped-settings/get'), allow: everyone },
    { act: 'scoped-settings.read', call: get(`/api/commands/scoped-settings/get?project=${f.project}`), allow: everyone, notFound: 'F', note: 'a Run reads its own project\'s' },
    { act: 'scoped-settings.set', call: post('/api/commands/scoped-settings/set', { project: f.project, expectedRevision: 99, values: { 'push.done': true } }), allow: proxies },
    { act: 'scoped-settings.set', call: post('/api/commands/settings/set', { key: 'limits.run_minutes', value: 30, expectedRevision: '99' }), allow: proxies, note: 'through settings set' },
    { act: 'scoped-settings.set.person', call: post('/api/commands/scoped-settings/set', { expectedRevision: 99, values: { 'automations.edit_approval': 'auto' }, reason: 'Synthetic approval' }), allow: ['human'] },
    { act: 'automation.result.set', call: { ...post('/api/commands/automation/result/set', { automation, choice: 'list' }), allowed: [200] }, allow: proxies },
    { act: 'automation.result.read', call: { ...post('/api/commands/automation/result/read', { automation, number: 1 }), allowed: [200, 404] }, allow: ['human'] },
    { act: 'automation.pass', call: { ...get('/api/commands/automation/pass/get?pass=00000000-0000-4000-8000-000000000000'), allowed: [404] }, allow: ['human'] },
    { act: 'automation.pass', call: { ...post('/api/commands/automation/pass/as-written', { pass: '00000000-0000-4000-8000-000000000000' }), allowed: [200] }, allow: ['human'] },
    { act: 'automation.disable', call: { ...post('/api/commands/automation/disable', { automation, reason: 'Synthetic disable' }), allowed: [200] }, allow: ['A', 'C', 'W', 'S', 'R', ...proxies] },
    { act: 'automation.restore', call: post('/api/commands/automation/restore', { ...automationVersion, version: latest.digest, reason: 'Synthetic restore' }), allow: proxies },
    { act: 'automation.delete', call: post('/api/commands/automation/delete', { ...automationVersion, reason: 'Synthetic delete' }), allow: proxies },
    { act: 'task.read', call: get(`/api/commands/task/get?task=${C.id}`), allow: everyone.filter(who => who !== 'F'),
      note: 'a Run reads its own project only' },
    { act: 'task.list', call: get('/api/commands/task/list'), allow: everyone },
    { act: 'field.list', call: get('/api/commands/field/list'), allow: everyone },
    { act: 'field.set', call: { ...post('/api/commands/field/set', { field: 'actor_note', title: 'Note', type: 'text' }, true), allowed: [200] },
      allow: proxies, note: 'a definition every project shares' },
    { act: 'field.delete', call: { ...post('/api/commands/field/delete', { field: 'never_defined' }, true), allowed: [404] },
      allow: proxies },
    { act: 'field.use', call: post('/api/commands/field/use', { task: f.project, inherit: true, expectedTaskHash: STALE }, true),
      allow: ['A', 'C', 'S', 'R', ...proxies], note: 'its own project\'s, by a responsible Run not held' },
    { act: 'field.use', call: post('/api/commands/field/use', { task: h.other, inherit: true, expectedTaskHash: STALE }, true),
      allow: ['F', ...proxies], note: 'another project\'s' },
    { act: 'check.project', call: post('/api/commands/checklist/folder/set', { project: f.project, path: 'Code', when: 'Code edits', reason: 'Edit folder for test', expectedRevision: 999 }),
      allow: ['A', 'C', 'W', 'S', 'R', ...proxies] },
    { act: 'check.promote', call: post('/api/commands/checklist/promote', { project: f.project, checks: ['K1', 'K2'], fit: ['K1@1=A', 'K2@2=B'],
      text: 'Shared', when: 'Code changes', pass: 'Holds', reason: 'Promote checks', expectedRevision: 999 }), allow: ['A', 'C', 'S', 'R', ...proxies] },
    { act: 'check.global', call: post('/api/commands/checklist/delete', { project: f.project, check: global.entry, reason: 'Delete global check', expectedRevision: 999 }),
      allow: proxies, refusals: { H: 'check.project', F: 'check.project', AG: 'check.project' } },
    { act: 'checklist.manage', call: { ...post('/api/commands/task/checklist/add', { task: C.id, checks: ['K1'] }), allowed: [404] },
      allow: ['C'] },
    { act: 'checklist.result', call: { ...post('/api/commands/task/checklist/ok', { task: C.id, item: 'C1', version: 1, generation: 0, note: 'Checked' }), allowed: [404] },
      allow: ['C', 'W'] },
    { act: 'task.new.child', call: post('/api/commands/task/new', { title: 'New', parent: C.id, fromUser: false,
      expectedParentHash: STALE }, true), allow: ['C'], note: 'below the Run\'s own Task, internal' },
    { act: 'task.new.child', call: post('/api/commands/task/new', { title: 'New', parent: H.id, fromUser: false,
      expectedParentHash: STALE }, true), allow: [], note: 'not below a held Task by its Run' },
    { act: 'task.new', call: post('/api/commands/task/new', { title: 'New', parent: f.project, fromUser: false,
      expectedParentHash: STALE }, true), allow: proxies },
    { act: 'task.new.from_user', call: post('/api/commands/task/new', { title: 'New', parent: f.project, fromUser: true,
      expectedParentHash: STALE }, true), allow: proxies },
    { act: 'task.new.project', call: post('/api/commands/task/new', { title: 'New', kind: 'project', color: '#39659b', parent: f.project,
      expectedParentHash: STALE }, true), allow: proxies },
    { act: 'task.update.title', call: post('/api/commands/task/update', { ...task(C.id), title: 'Renamed' }, true),
      allow: ['C', 'A', ...proxies] },
    { act: 'task.update.values', call: post('/api/commands/task/update', { ...task(C.id), values: { notes: 'New notes' } }, true),
      allow: ['C', 'A', ...proxies] },
    { act: 'task.update.values', call: post('/api/commands/task/update', { ...task(H.id), values: { notes: 'New notes' } }, true),
      allow: ['A', ...proxies], note: 'a held Task\'s Run writes no values' },
    { act: 'task.update.values', call: post('/api/commands/task/update', { ...task(f.project), values: { project_summary: 'New summary' } }, true),
      allow: proxies },
    { act: 'task.update.analysisSubject', call: post('/api/commands/task/update',
      { ...task(C.id), analysisSubject: { kind: 'cause', key: 'look_feel' } }, true), allow: ['C', 'A', ...proxies] },
    { act: 'task.update.cwd', call: post('/api/commands/task/update', { ...task(f.project), cwd: tmpdir() }, true),
      allow: proxies },
    { act: 'task.update.color', call: post('/api/commands/task/update', { ...task(f.project), color: '#abcdef' }, true),
      allow: proxies },
    { act: 'task.update.alias', call: post('/api/commands/task/update', { ...task(f.project), alias: 'q' }, true),
      allow: proxies },
    { act: 'dependency.write', call: post('/api/commands/dependency/set', { ...task(C.id), after: [h.S.id] }, true),
      allow: ['A', ...proxies] },
    { act: 'task.update.userRequested', call: post('/api/commands/task/update', { ...task(C.id), fromUser: true }, true),
      allow: proxies },
    { act: 'task.move', call: post('/api/commands/task/move', { ...task(C.id), parent: h.S.id }, true), allow: ['A', ...proxies],
      note: 'below the parent Run\'s own Task' },
    { act: 'task.move', call: post('/api/commands/task/move', { ...task(C.id), parent: f.project }, true), allow: proxies,
      note: 'out from below the parent Run\'s own Task' },
    ...(['archive', 'delete', 'restore'] as const).map(action =>
      ({ act: `task.${action}`, call: post(`/api/commands/task/${action}`, task(C.id), true),
        allow: proxies })),
    { act: 'task.checkpoint', call: report(C.id, { state: 'doing', values: { notes: 'Latest snapshot' } }), allow: ['C'] },
    { act: 'task.checkpoint', call: report(H.id, { state: 'doing', values: { notes: 'Latest snapshot' } }), allow: [], note: 'not while held' },
    { act: 'task.report.doing', call: report(C.id, { state: 'doing' }), allow: ['C'] },
    { act: 'task.report.doing', proxyAct: 'task.report.restore', runAct: 'task.report.restore', call: report(H.id, { state: 'doing' }), allow: ['H', 'A', ...proxies],
      note: 'the Run works on; the user\'s proxy returns the hold' },
    { act: 'task.report.waiting', proxyAct: 'task.review',
      call: report(C.id, { state: 'waiting', title: 'Which way?', description: 'A or B' }),
      allow: ['C', ...proxies], note: 'a Run asks; the proxy submits for review (the transition checks state)' },
    { act: 'task.report.waiting', proxyAct: 'task.review',
      call: report(H.id, { state: 'waiting', title: 'Which way?', description: 'A or B' }),
      allow: ['H', ...proxies], note: 'a held Run asks; a non-Run submission still faces the stale version and state checks' },
    { act: 'task.review', runAct: 'task.report.waiting',
      call: report(C.id, { state: 'waiting', title: 'Review result', description: 'Snapshot submission' }),
      allow: ['C', ...proxies], note: 'the same waiting transport identifies a distinct non-Run review act' },
    { act: 'task.report.waiting', proxyAct: 'task.report.restore', runAct: 'task.report.restore', call: report(R2.id, { state: 'waiting' }), allow: proxies,
      note: 'the user\'s proxy returns a held review' },
    { act: 'task.report.done', call: report(C.id, { state: 'done' }), allow: ['C'] },
    { act: 'task.report.done', proxyAct: 'task.confirm', call: report(H.id, { state: 'done' }), allow: proxies,
      note: 'the user proxy completes a held question; the held Run cannot report done' },
    { act: 'task.confirm', runAct: 'task.report.done', call: { ...report(R.id, { state: 'done' }), allowed: [400, 409] },
      allow: ['R', ...proxies], note: 'a review is approved through task decide' },
    { act: 'task.decide', call: post('/api/commands/task/decide',
      { ...task(C.id), decision: 'adopted' }, true),
      allow: ['A', 'C', ...proxies], note: 'the task owner can judge member work and its parent can judge the task result' },
    { act: 'task.report.stopped', call: report(C.id, { state: 'stopped' }), allow: ['C', 'A', ...proxies] },
    { act: 'task.report.stopped', call: report(H.id, { state: 'stopped' }), allow: ['A', ...proxies] },
    { act: 'task.report.stopped.user', call: report(E3.id, { state: 'stopped' }), allow: proxies,
      note: 'holding a user failure preserves who may stop it' },
    { act: 'task.report.stopped.user', call: report(E.id, { state: 'stopped' }), allow: proxies,
      note: 'the user\'s request that failed' },
    { act: 'task.report.stopped.user', call: report(R.id, { state: 'stopped' }), allow: proxies },
    { act: 'task.report.restore', call: report(H.id, { state: 'todo' }), allow: ['A', ...proxies],
      note: 'managers restore a hold; the source is checked after the version' },
    { act: 'task.report.held', call: report(R.id, { state: 'held' }), allow: proxies },
    { act: 'task.withdraw', call: report(C.id, { withdraw: h.askedA }), allow: ['C'] },
    { act: 'task.withdraw', call: report(H.id, { withdraw: h.held }), allow: ['H'], note: 'while held too' },
    { act: 'task.comment', call: post('/api/commands/task/comment', { ...task(C.id), title: 'Note' }, true), allow: everyone.filter(who => who !== 'F' && who !== 'AG') },
    { act: 'task.comment', call: post('/api/commands/task/comment', { ...task(H.id), title: 'Note' }, true), allow: everyone.filter(who => who !== 'F' && who !== 'AG'),
      note: 'records throughout the project, even while the Run own Task is held' },
    { act: 'task.comment.urgent', call: post('/api/commands/task/comment', { ...task(C.id), title: 'Note', urgent: 'Now' }, true),
      allow: ['C'] },
    { act: 'task.comment.urgent', call: post('/api/commands/task/comment', { ...task(H.id), title: 'Note', urgent: 'Now' }, true),
      allow: ['H'], note: 'an urgent note is a record too' },
    { act: 'task.request', call: request(C.id), allow: ['A', ...proxies] },
    { act: 'task.request', call: request(A.id), allow: ['human', ...coordinators],
      note: 'the coordinator instructs a top Task\'s responsible without the user\'s words' },
    { act: 'task.request', call: request(E2.id), allow: ['A', ...proxies], note: 'a failure an agent asked for' },
    { act: 'task.request.worker', call: request(C.id, { agent: worker.id }), allow: ['C'] },
    { act: 'task.request.worker', call: request(H.id, { agent: h.helper.id }), allow: [], note: 'not while held' },
    { act: 'task.request.user', call: request(E3.id), allow: proxies, note: 'holding a user failure preserves who may retry it' },
    { act: 'task.request.user', call: request(E.id), allow: proxies,
      note: 'the parent does not retry what the user asked for' },
    { act: 'task.request', call: request(R.id), allow: proxies, note: 'ordinary instruction while waiting' },
    { act: 'task.answer', call: { ...post('/api/commands/task/answer', { task: R.id, instruction: 'This way', question: h.askedUser,
      opId: randomUUID() }, true), allowed: [200,409] }, allow: proxies, note: 'a question to the user' },
    { act: 'task.answer', call: { ...post('/api/commands/task/answer', { task: C.id, instruction: 'This way', question: h.askedA,
      opId: randomUUID() }, true), allowed: [200,409] }, allow: ['A'], note: 'a question to the parent' },
    { act: 'agent.assign', call: post('/api/commands/agent/assign', { ...task(C.id), role: 'responsible', profile: 'fake' }, true),
      allow: ['A', ...proxies] },
    { act: 'agent.assign', call: post('/api/commands/agent/assign', { ...task(A.id), role: 'responsible', profile: 'fake' }, true),
      allow: ['human', ...coordinators], note: 'a top Task' },
    { act: 'agent.assign.replace', call: post('/api/commands/agent/assign', { ...task(C.id), role: 'responsible', profile: 'fake',
      replace: C.placementId, expectedPlacementRevision: 1 }, true), allow: ['A', ...proxies] },
    { act: 'agent.handover', call: post('/api/commands/agent/handover', { ...task(C.id), agent: worker.id,
      expectedPlacementRevision: 1 }, true), allow: ['A', ...proxies] },
    { act: 'agent.handover', call: post('/api/commands/agent/handover', { ...task(A.id), agent: A.placementId,
      expectedPlacementRevision: 1 }, true), allow: ['human', ...coordinators] },
    { act: 'agent.release', call: post('/api/commands/agent/release', { ...task(C.id), agent: C.placementId,
      expectedPlacementRevision: 1 }, true), allow: ['A', ...proxies], note: 'the parent\'s responsible or user proxy releases its child\'s' },
    { act: 'agent.release', call: post('/api/commands/agent/release', { ...task(A.id), agent: A.placementId,
      expectedPlacementRevision: 1 }, true), allow: ['human', ...coordinators] },
    { act: 'agent.assign.worker', call: post('/api/commands/agent/assign', { ...task(C.id), role: 'member', profile: 'fake',
      expectedResponsibleRevision: 1 }, true), allow: ['C', ...proxies] },
    { act: 'agent.assign.worker', call: post('/api/commands/agent/assign', { ...task(H.id), role: 'member', profile: 'fake',
      expectedResponsibleRevision: 1 }, true), allow: proxies, note: 'the held Run does not manage placements; the user proxy does' },
    { act: 'agent.release.worker', call: post('/api/commands/agent/release', { ...task(C.id), agent: worker.id,
      expectedPlacementRevision: 1, expectedResponsibleRevision: 1 }, true), allow: ['C', ...proxies] },
    { act: 'agent.release.worker', call: post('/api/commands/agent/release', { ...task(H.id), agent: h.helper.id,
      expectedPlacementRevision: 1, expectedResponsibleRevision: 1 }, true), allow: proxies, note: 'the held Run does not manage placements; the user proxy does' },
    { act: 'deliverable.write', call: { ...post('/api/commands/deliverable/declare', { task: C.id, name: 'Actor check deliverable' }), allowed: [200, 409] },
      allow: ['C', 'W', ...proxies] },
    { act: 'file.write', call: { method: 'PUT', path: `/api/tasks/${C.id}/file?path=notes.txt`,
      headers: { 'x-alpacawork-content-digest': STALE }, allowed: [400] }, allow: ['C', 'W', 'human'],
    note: 'a content digest that differs is refused after authorize' },
    { act: 'update.review', call: get('/api/update/review'), allow: ['human'], note: 'human reaches the unavailable review in an unmanaged workspace' },
    { act: 'update.review', call: get('/api/update/status'), allow: ['human'], note: 'the screen reads the update status as its side of review' },
    { act: 'update.confirm', call: post('/api/update/confirm', { opId: randomUUID(), candidateId: 'candidate', reviewDigest: STALE }), allow: ['human'] },
    { act: 'update.automatic', call: post('/api/update/automatic', { enabled: false }), allow: ['human'] },
    { act: 'update.check', call: { ...post('/api/update/check', {}), execution: true, allowed: [200] }, allow: ['human'] },
    { act: 'update.cancel', call: post('/api/update/cancel', { opId: randomUUID() }), allow: ['human'] },
    { act: 'screen', call: get(`/api/workspace/folders?path=${encodeURIComponent(tmpdir())}`), allow: ['human'] },
    { act: 'screen', call: { ...post('/api/workspace/folders/new', { path: tmpdir(), name: '..' }), allowed: [400] },
      allow: ['human'], note: 'folder creation is screen-only; an invalid name prevents any disk change' },
    { act: 'screen', call: { ...post('/api/voice/token', {}), allowed: [404] }, allow: ['human'],
      note: 'voice input, with no voice settings here' },
    { act: 'screen', call: get('/api/environment-file'), allow: ['human'], note: 'what the server read of its environment file is the settings screen\'s' },
    { act: 'coordinator.screen', call: get('/api/coordinator'), allow: ['human'] },
    { act: 'coordinator.screen', call: get('/api/commands/coordinator/context/get'), allow: ['human'] },
    { act: 'config.inspect', call: { ...post('/api/commands/config/inspect', { adapter: 'codex', command: `${f.root}/missing-probe` }),
      execution: true, allowed: [200] }, allow: proxies },
    { act: 'config.set', call: post('/api/commands/config/set', { config: stringify({ limits: settings.limits }),
      agents: settings.agentsText, expectedConfigHash: STALE }), allow: proxies },
    { act: 'policy.set', call: post('/api/commands/policy/set', { text: 'New policy', expectedRevision: 100, reason: 'Change the policy for test' }),
      allow: proxies, note: 'a policy is the user\'s words' },
    { act: 'change-exclusions.set', call: post('/api/commands/change-history/exclusions/set', { rules: '*.tsv', expectedRevision: 100 }),
      allow: proxies, note: 'a Run could keep its own changes from the reader' },
    { act: 'model.rules.write', call: post('/api/commands/model/rules/set', {
      root: true, aiStack: [], expectedVersion: 100, expectedActiveVersion: null, reason: 'Replace the root order',
    }), allow: proxies },
    // These two change what they stop: the first allowed stop ends the queued Run, a later one finds none.
    { act: 'run.stop', call: { ...post('/api/commands/run/stop', { run: h.stops.C }, true), allowed: [200, 404] }, allow: ['A', ...proxies],
      note: 'run stop carries the same verified proxy quote as other Task management' },
    { act: 'run.stop', call: { ...post('/api/commands/run/stop', { run: h.stops.A }, true), allowed: [200, 404] },
      allow: ['human', ...coordinators], note: 'a top Task' },
    { act: 'settings.read', call: get('/api/commands/settings/get'), allow: everyone, note: 'a Run gets only the settings a project can decide' },
    { act: 'settings.set', call: post('/api/commands/settings/set', { key: 'theme', value: 'dark', expectedRevision: STALE }),
      allow: proxies },
    { act: 'host.measurements', call: get('/api/commands/host/measurements?from=2026-01-01T09:00:00Z&to=2026-01-01T09:10:00Z'), allow: everyone,
      note: 'measurements that name no task' },
    { act: 'snippet.list', call: get('/api/commands/snippet/list'), allow: everyone.filter(who => who !== 'H'), note: 'the person\'s own snippets' },
    { act: 'snippet.read', call: get('/api/commands/snippet/get'), allow: proxies, note: 'full snippet text' },
    { act: 'snippet.add', call: post('/api/commands/snippet/set', { key: 'k', text: 'x', expectedRevision: STALE }),
      allow: everyone.filter(who => who !== 'H' && who !== 'AG') },
    { act: 'snippet.set', call: post('/api/commands/snippet/set', { snippet: 's1', key: 'k', text: 'x', expectedRevision: STALE }),
      allow: proxies },
    { act: 'snippet.set', call: post('/api/commands/snippet/delete', { snippet: 's1', expectedRevision: STALE }), allow: proxies },
    { act: 'screen', call: { ...post('/api/person/snippets/mark', { seen: [] }), allowed: [200] }, allow: ['human'],
      note: 'what the screen\'s lists counted and showed' },
    { act: 'coordinator.message', call: { ...post('/api/commands/coordinator/message/set', { message: 'missing', none: true }), allowed: [404] }, allow: proxies },
    { act: 'coordinator.memo', call: post('/api/commands/coordinator/memo/set', { text: 'Context' }), allow: [] },
    { act: 'runtime', call: get('/api/runtime/preflight'), allow: ['human'] },
    { act: 'runtime', call: get('/api/runtime/readiness'), allow: ['human'] },
    { act: 'runtime', call: get('/api/runtime/diagnostics'), allow: ['human'] },
    // The pass a person retries changes nothing here; the quiesce stops writes, so it comes last.
    { act: 'admin', call: { ...post('/api/commands/workspace/returns', {}), allowed: [200] }, allow: ['human'] },
    { act: 'runtime', call: { ...post('/api/runtime/quiesce', {}), allowed: [200] }, allow: ['human'] },
  ];
  for (const { act, call, allow, notFound, note, proxyAct, runAct, refusals } of rows) {
    // The allowed go last, so that a stop or the quiesce does not change what the refused are tried on.
    for (const who of [...everyone.filter(who => !allow.includes(who)), ...allow]) {
      const label = `${act}${note ? ` (${note})` : ''} as ${who}`;
      const result = await h.call(who, call);
      if (who === notFound) assert.equal(result.status, 404, `${label}: ${result.text}`);
      else if (allow.includes(who)) assert.ok((call.allowed ?? [409]).includes(result.status), `${label}: ${result.status} ${result.text}`);
      else {
        const expectedAct = refusals?.[who] ?? (RUNS.includes(who as typeof RUNS[number]) ? runAct ?? act : proxyAct ?? act) as keyof typeof ACTIONS;
        const heldRefusal = who === 'H' && expectedAct !== 'automation.operate' && !('whileHeld' in ACTIONS[expectedAct]);
        assert.deepEqual([result.status, result.refused?.code, result.refused?.detail], [403, 'forbidden',
          { action: expectedAct, ...(heldRefusal ? { task: H.id } : {}) }],
          `${label}: ${result.text}`);
      }
    }
  }
  // Every HTTP act was tried. `release` is a local-backend-only entry and its grants are exercised through
  // requireLocal in release-authority.test.ts; there is no release HTTP operation to send here.
  assert.deepEqual([...new Set(rows.map(row => row.act))].sort(), Object.keys(ACTIONS).filter(act => act !== 'release').sort());
});

test('what a Run, the coordinator and a person write, and what a Run reads', async t => {
  const h = await actors(t);
  const { A, C, F, f } = h;
  const create = async (who: Who, body: Record<string, unknown>) => {
    const result = await h.call(who, post('/api/commands/task/new', body, true));
    return { ...result, task: result.status === 200 ? JSON.parse(result.text).task : null };
  };
  // A Run creates below its own Task only, and never the user's request.
  const sub = await create('C', { title: 'Sub', parent: C.id });
  assert.equal(sub.status, 200, sub.text);
  assert.deepEqual([sub.task.parentId, sub.task.userRequested, currentTaskLog(f.root, sub.task.id)[0]!.actor],
    [C.id, false, { kind: 'placement', placementId: C.placementId }]);
  assert.equal((await create('C', { title: 'Beside', parent: A.id })).status, 403);
  for (const who of ['human', ...coordinators, 'A', 'W'] as Who[]) {
    const child = await create(who, { title: 'Forbidden child', parent: C.id, fromUser: false });
    assert.equal(child.status, 403, child.text);
    assert.deepEqual(JSON.parse(child.text).error.reason, { kind: 'child_by_its_responsible' });
  }
  for (const who of proxies) {
    const child = await create(who, { title: 'Forbidden marked child', parent: C.id, fromUser: true });
    assert.equal(child.status, 400, child.text);
    assert.deepEqual(JSON.parse(child.text).error.reason, { kind: 'user_request_belongs_to_top' });
  }

  assert.equal((await create('C', { title: 'Asked', parent: C.id, fromUser: true })).refused?.code, 'forbidden');
  // A person creates a task, the user's request unless internal, and a project, top or nested.
  const asked = await create('human', { title: 'Asked', parent: f.project });
  assert.deepEqual([asked.status, asked.task.userRequested], [200, true]);
  const nested = await create('human', { title: 'Nested', kind: 'project', color: '#39659b', parent: f.project });
  const top = await create('human', { title: 'Top', kind: 'project', color: '#39659b', parent: 'none' });
  assert.deepEqual([nested.task.kind, nested.task.parentId, top.task.kind, top.task.parentId],
    ['project', f.project, 'project', null]);
  // The coordinator says whose Task it creates.
  const unstated = await create('coordinator', { title: 'Unstated', parent: f.project });
  assert.equal(unstated.status, 400);
  assert.deepEqual(JSON.parse(unstated.text).error.issues.map((issue: { path: string }) => issue.path), ['fromUser']);
  const internal = await create('coordinator', { title: 'Internal', parent: f.project, fromUser: false });
  assert.deepEqual([internal.status, internal.task.userRequested, currentTaskLog(f.root, internal.task.id)[0]!.actor],
    [200, false, { kind: 'main', provider: 'codex', conversationId: CONVERSATION }]);
  // A person places a top Task's responsible, moves a task within its project and updates it.
  const placed = await h.call('human', post('/api/commands/agent/assign', { task: asked.task.id, role: 'responsible',
    profile: 'fake', expectedTaskHash: asked.task.hash }));
  assert.equal(placed.status, 200, placed.text);
  const moved = await h.call('human', post('/api/commands/task/move', { task: internal.task.id, parent: asked.task.id,
    expectedTaskHash: internal.task.hash }));
  assert.equal(moved.status, 200, moved.text);
  const renamed = await h.call('human', post('/api/commands/task/update', { task: internal.task.id, title: 'Renamed',
    expectedTaskHash: JSON.parse(moved.text).task.hash }));
  assert.equal(renamed.status, 200, renamed.text);
  // A Run reads its own project only: another project's Tasks are not in its list, and one of them is not read.
  const ids = async (who: Who) => (JSON.parse((await h.call(who, get('/api/commands/task/list?all=true'))).text)
    .tasks as { id: string }[]).map(task => task.id);
  const [own, agOwn, foreign, everything] = [await ids('C'), await ids('AG'), await ids('F'), await ids('human')];
  assert.ok(own.includes(C.id) && !own.includes(F.id), own.join());
  assert.ok(agOwn.includes(C.id) && !agOwn.includes(F.id), agOwn.join());
  assert.ok(foreign.includes(F.id) && !foreign.includes(C.id) && !foreign.includes(A.id), foreign.join());
  assert.ok(everything.includes(C.id) && everything.includes(F.id));
  assert.equal((await h.call('F', get(`/api/commands/task/get?task=${C.id}`))).status, 403);
  assert.equal((await h.call('F', get(`/api/commands/task/get?task=${F.id}`))).status, 200);
  assert.equal((await h.call('AG', get(`/api/commands/task/get?task=${F.id}`))).status, 403);
  assert.equal((await h.call('AG', get(`/api/commands/task/get?task=${C.id}`))).status, 200);
});

test('a snippet or check an AI adds on its own judgment is marked for good; one the user asked for, or a person adds, is not', async t => {
  const h = await actors(t);
  const { send, revisions, promote } = catalogFixture(h);
  const snippet = (body: Record<string, unknown>) => async (who: Who) => {
    const { revision } = JSON.parse((await h.call('human', get('/api/commands/snippet/get'))).text);
    return send(who, '/api/commands/snippet/set', { ...body, expectedRevision: revision });
  };
  await snippet({ text: 'AI own' })('coordinator');
  await snippet({ text: 'Asked for', source: 'instruction' })('coordinator');
  const added = await snippet({ text: 'Mine' })('human');
  const own = added.snippets[0].id;
  assert.equal((await h.call('human', post('/api/commands/snippet/set', { snippet: own, source: 'instruction', expectedRevision: added.revision }))).status, 400);
  await h.call('human', post('/api/person/snippets/mark', { seen: [own] }));
  const edited = await snippet({ snippet: own, text: 'AI own, edited' })('human');
  assert.deepEqual(edited.snippets.map(({ text, auto }: { text: string; auto?: true }) => [text, auto]),
    [['AI own, edited', true], ['Asked for', undefined], ['Mine', undefined]]);

  const project = h.f.project;
  const listed = async () => JSON.parse((await h.call('human', get(`/api/commands/checklist/list?project=${project}&under=Code`))).text);
  const noReasonFolder = await h.call('coordinator', post('/api/commands/checklist/folder/set', {
    project, path: 'Code', when: 'Code changes', expectedRevision: 0,
  }));
  assert.equal(noReasonFolder.status, 400);
  assert.equal((await listed()).projects.at(-1).revision, 0);
  await send('human', '/api/commands/checklist/folder/set', { project, path: 'Code', when: 'Code changes', expectedRevision: 0 });
  await send('W', '/api/commands/checklist/folder/set', { project, path: 'Code', when: 'Code edits',
    reason: 'Clarify scope', expectedRevision: (await listed()).projects.at(-1).revision });
  const noReasonCheck = await h.call('C', post('/api/commands/checklist/set', {
    project, path: 'Code', text: 'No reason check', pass: 'Holds', how: 'self', when: 'Code changes',
    sourceTasks: [h.C.id], expectedRevision: (await listed()).projects.at(-1).revision,
  }));
  assert.equal(noReasonCheck.status, 400);
  assert.equal((await listed()).checks.length, 0);
  const check = (text: string, extra: Record<string, unknown> = {}) => async (who: Who) => send(who, '/api/commands/checklist/set', {
    project, path: 'Code', text, pass: 'Holds', how: 'self', when: 'Code changes', sourceTasks: [h.C.id], reason: 'Set check for test', ...extra,
    expectedRevision: (await listed()).projects.at(-1).revision });
  const auto = await check('Run on its own')('C');
  await check('Run asked', { source: 'instruction' })('C');
  await check('Person', { reason: undefined })('human');
  const checkHistory = await h.call('human', get(`/api/change-history?project=${project}&kind=check&limit=1`));
  const checkSeq = JSON.parse(checkHistory.text).entries[0].seq;
  assert.deepEqual(JSON.parse((await h.call('human', get(`/api/change-history/${checkSeq}`))).text).reason, { status: 'missing' });
  await send('human', '/api/commands/checklist/set', { project, check: auto.entry, text: 'Run on its own, edited',
    reason: 'Edit check wording', expectedRevision: (await listed()).projects.at(-1).revision });
  assert.deepEqual((await listed()).checks.map(({ text, auto }: { text: string; auto?: true }) => [text, auto]),
    [['Run on its own, edited', true], ['Run asked', undefined], ['Person', undefined]]);

  // A global check an AI makes on its own from checks the user asked for is the AI's, as every project sees it.
  const { sources, global } = await promote();
  for (const scope of [project, h.other]) {
    const { checks } = JSON.parse((await h.call('human', get(`/api/commands/checklist/list?project=${scope}&under=Code`))).text);
    assert.equal(checks.find((each: { global?: { check: string } }) => each.global?.check === global.entry)?.auto, true, scope);
  }

  // A member can fix a project check. History keeps what it replaced.
  const fix = async (who: Who, check: string, scope: number) => h.call(who, post('/api/commands/checklist/set',
    { project, check, pass: 'Holds everywhere', how: 'review', reason: 'Fix check wording', expectedRevision: (await revisions(project)).at(scope).revision }));
  assert.equal((await fix('C', global.entry, 0)).status, 403);
  assert.equal((await fix('W', auto.entry, -1)).status, 200);
  assert.match((await h.f.get(h.C.id)).meta.log.at(-1)!.description ?? '',
    /^[^\n]+: Holds → Holds everywhere\n[^\n]+: Self-check by working AI → Review by another AI$/);
  // Long wording is cut to fit the record, and the check keeps the full wording it replaced.
  const long = (mark: string) => 'x'.repeat(700) + mark.repeat(200);
  for (const pass of [long('a'), long('b')]) assert.equal((await h.call('C', post('/api/commands/checklist/set', { project, check: auto.entry,
    pass, reason: 'Update check wording', expectedRevision: (await revisions(project)).at(-1).revision }))).status, 200);
  const cut = (await h.f.get(h.C.id)).meta.log.at(-1)!.description!;
  assert.ok(cut.length <= 1000 && cut.includes('xaaa') && cut.includes('xbbb'), cut);
  const { history } = JSON.parse((await h.call('human', get(`/api/commands/checklist/get?project=${project}&check=${auto.entry}`))).text);
  assert.equal(history.at(-1).previous.pass, long('a'));

  await send('W', '/api/commands/checklist/delete', { project, check: auto.entry, reason: 'Remove duplicate',
    expectedRevision: (await revisions(project)).at(-1).revision });
  assert.ok(!(await listed()).checks.some((item: { id: string }) => item.id === auto.entry));

  await t.test('a bare check number finds its registration for a person or coordinator and keeps Run scope', async () => {
    const read = (who: Who, id: string, scope?: string) => h.call(who, get('/api/commands/checklist/get?' +
      new URLSearchParams({ check: id, ...(scope && { project: scope }) })));
    const localId = sources[1]!.entry;
    for (const who of ['human', 'coordinator'] as const) {
      const local = await read(who, localId);
      assert.equal(local.status, 200, local.text);
      assert.deepEqual(JSON.parse(local.text), JSON.parse((await read(who, localId, h.other)).text));
      assert.deepEqual(JSON.parse(local.text).check.global.check, global.entry);
      assert.equal(JSON.parse(local.text).check.project, h.other);
      const original = await read(who, global.entry);
      assert.equal(original.status, 200, original.text);
      assert.equal(JSON.parse(original.text).check.project, null);
      const missing = await read(who, 'K99999999');
      assert.equal(missing.status, 404);
      assert.equal(JSON.parse(missing.text).error.code, 'not_found');
    }
    assert.equal((await read('C', auto.entry)).status, 404);
    assert.equal((await read('C', global.entry)).status, 200);
    assert.equal((await read('C', localId)).status, 404);
    assert.equal((await read('C', localId, h.other)).status, 403);
    assert.equal((await read('AG', localId)).status, 404);
    await send('human', '/api/commands/checklist/delete', {
      project: h.other, check: localId, reason: 'Delete local check', expectedRevision: (await revisions(h.other)).at(-1).revision,
    });
    assert.equal((await read('human', localId)).status, 404);
    assert.equal((await read('human', global.entry)).status, 200);
  });
});

test('the services write as the actor authorize decided: who may act is decided there alone', async t => {
  const f = await taskFlow(t);
  const A = await f.task('A'), a = await f.work(A);
  const C = await f.task('C', { parentId: A.id });
  const S: Responsible = await f.task('S', { parentId: A.id }), s = await f.work(S, a);
  const asS = { kind: 'placement', placementId: S.placementId } as const;
  // The table limits project creation to a person/live utterance, and a Run's child staffing/stopping to its parent;
  // a sibling's Run, called directly without the public authorization entry, does all three.
  const project = (await new ControlTaskCommands(f.root, asS).create({ kind: 'project', color: '#39659b', parentId: f.project,
    userRequested: null, tasks: [{ title: 'By a Run' }] })).tasks[0];
  assert.deepEqual([project.kind, currentTaskLog(f.root, project.id)[0]!.actor], ['project', asS]);
  const placed = await new PlacementCommands(f.root).placeNewResponsible({ placedAs: 'default', taskId: C.id,
    expectedTaskHash: (await f.get(C.id)).hash, replacePlacementId: C.placementId, expectedPlacementRevision: 1 }, asS);
  assert.equal(placed.previousPlacement?.id, C.placementId);
  await new TaskReportService(f.root).report({ task: C.id, state: 'stopped', title: 'Stopped', opId: randomUUID(),
    expectedTaskHash: (await f.get(C.id)).hash }, asS,
  { kind: 'run', runId: s.runId, placementId: S.placementId, taskId: S.id, role: 'owner', responsible: true });
  const stopped = await f.get(C.id);
  assert.deepEqual([stopped.meta.state, stopped.meta.log.at(-1)?.actor], ['stopped', asS]);
});


test('owners and workers record on other project Tasks with their Run and placement, without state or urgent authority', async t => {
  const h = await actors(t);
  for (const who of ['C', 'W'] as const) {
    const before = await h.f.get(h.S.id);
    const result = await h.call(who, post('/api/commands/task/comment', { task: h.S.id, title: 'Integration note',
      expectedTaskHash: before.hash }));
    assert.equal(result.status, 200, result.text);
    const after = await h.f.get(h.S.id);
    assert.equal(after.meta.state, before.meta.state);
    assert.equal(after.meta.hold, before.meta.hold);
    const entry = after.meta.log.at(-1)!;
    assert.deepEqual(entry.actor, { kind: 'placement', placementId: h.runs[who].placementId });
    assert.equal(entry.runId, h.runs[who].runId);
    assert.equal(entry.toState, null);
    assert.equal(entry.urgentReason, undefined);
    const history = await h.call('human', get(`/api/task/history?task=${h.S.id}&mode=latest`));
    assert.equal(history.status, 200, history.text);
    const event = JSON.parse(history.text).events.find((event: { id: string }) => event.id === entry.id);
    assert.deepEqual(event.author, { kind: 'parent', taskId: h.C.id, profileKey: 'fake' });
    assert.equal(event.runId, h.runs[who].runId);
    assert.equal(event.kind, 'comment');
    for (const request of [
      post('/api/commands/task/comment', { task: h.S.id, title: 'Wake', urgent: 'Now', expectedTaskHash: after.hash }),
      post('/api/commands/task/report', { task: h.S.id, state: 'doing', title: 'Work', opId: randomUUID(), expectedTaskHash: after.hash }),
      post('/api/commands/task/comment', { task: h.F.id, title: 'Foreign', expectedTaskHash: (await h.f.get(h.F.id)).hash }),
    ]) {
      const refused = await h.call(who, request);
      assert.equal(refused.status, 403, refused.text);
    }
    assert.equal((await h.f.get(h.S.id)).hash, after.hash, 'refusals do not change the target');
  }
});
