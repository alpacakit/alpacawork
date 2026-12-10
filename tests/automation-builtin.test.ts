import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { stringify } from 'yaml';
import { installBuiltins } from '@alpacawork/backend/test-dist/automations/builtin/install.js';
import { bundleLifecycle, bundleVersion, listBundleAutomations, prepareAutomationVersion,
  saveBundleAutomation } from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { bundleAutomationView } from '@alpacawork/backend/test-dist/automations/bundle-runs.js';
import { automationDisableNotices } from '@alpacawork/backend/test-dist/automations/push.js';
import { issueRunCredential } from '@alpacawork/backend/test-dist/control/credentials.js';
import { createPersonSettings } from '@alpacawork/backend/test-dist/receiver/person-state.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { POLL_INTERVAL_MS } from '@alpacawork/backend/test-dist/poll-interval.js';
import { commandFetch } from './helpers/command-fetch.ts';
import { fixtureAgentSetting, installAgentStub } from './helpers/agent-stub.ts';
import { taskFlow } from './task-flow.fixture.ts';

const human = { kind: 'human' } as const;

test('bundled definitions use opus low for worker, keep off and edited copies, and install in new projects', async t => {
  const cleanup: (() => void)[] = [];
  t.after(() => { for (const remove of cleanup.reverse()) remove(); });
  const flow = await taskFlow({ after: remove => cleanup.push(remove) });
  const originalEnvironment = { ...process.env };
  t.after(() => {
    for (const key of ['PATH','CLAUDE_CONFIG_DIR','XDG_STATE_HOME']) {
      const value = originalEnvironment[key];
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  process.env.CLAUDE_CONFIG_DIR = join(flow.root, 'claude-settings');
  process.env.XDG_STATE_HOME = join(flow.root, 'state');
  const stub = join(flow.root, 'claude-version.mjs');
  const probes = join(flow.root, 'claude-probes');
  writeFileSync(stub, `import { appendFileSync } from 'node:fs';
if (process.argv[2] !== '--version') process.exit(1);
appendFileSync(${JSON.stringify(probes)}, 'version\\n');
console.log('2.1.330 (Claude Code)');
`);
  process.env.PATH = installAgentStub(flow.root, 'claude', [process.execPath, stub]);
  const configure = (agent: string) => writeFileSync(join(flow.root, 'config.yaml'), stringify({
    agents: { claude: fixtureAgentSetting('claude'), worker: fixtureAgentSetting('codex'), alternate: fixtureAgentSetting('codex') },
    aiStack: [{ agent, values: { model: 'gpt-6.2-sol', effort: 'high' } }],
  }));
  configure('worker');
  const project = async (title: string) => (await flow.commands.create({ kind: 'project', parentId: flow.project,
    userRequested: null, tasks: [{ title }] })).tasks[0]!.id;
  const off = await project('Off'), edited = await project('Edited'), unavailable = await project('Unavailable');
  const list = () => flow.store(store => listBundleAutomations(store.connection, null));
  const find = (id: string) => list().find(automation => automation.project === id)!;
  const install = () => installBuiltins(flow.root);
  const version = (id: string) => {
    const automation = find(id);
    return flow.store(store => bundleVersion(store.connection, automation.uuid, automation.latest));
  };
  assert.deepEqual(list(), []);
  if (existsSync('/etc/claude-code') || existsSync('/Library/Application Support/ClaudeCode')) {
    t.skip('Managed Claude settings preclude the local tool-free test judge');
    return;
  }
  install();
  const active = find(flow.project);
  assert.ok(active.enabled);
  assert.equal(active.builtin, 'instruction-lessons');
  assert.deepEqual(version(flow.project).config.uses!.ai!.judge, { agent: 'claude', model: 'haiku', effort: 'low' });
  assert.deepEqual(version(flow.project).config.uses!.ai!.worker, { agent: 'claude', model: 'opus', effort: 'low' });
  assert.equal(version(flow.project).review.state, 'ok');
  assert.equal(version(flow.project).savedBy.kind, 'system');
  // Change the executable's fingerprint so a real probe cannot return the cached version.
  appendFileSync(join(flow.root, 'fixture-claude.sh'), '# Updated launcher\n');
  install();
  assert.equal(readFileSync(probes, 'utf8'), 'version\n');
  assert.equal(find(flow.project).hash, active.hash);

  flow.store(store => store.write(() => {
    const db = store.connection, now = new Date();
    assert.throws(() => bundleLifecycle(db, flow.root, active, { kind: 'deleted' }, human, now), /built-in automation/);
    bundleLifecycle(db, flow.root, find(off), { kind: 'disabled' }, human, now);
    const original = version(edited);
    const files = original.files.map(file => ({ ...file, source: file.source + '\n// A user edit.\n' }));
    saveBundleAutomation(db, find(edited), prepareAutomationVersion(flow.root, files), human, now.toISOString());
  }));
  const custom = find(edited), disabled = find(off);
  const person = createPersonSettings(flow.root);
  await person.set('ai.language', 'ja', person.get().revision);
  install();
  const switched = find(flow.project);
  assert.notEqual(switched.latest, active.latest);
  assert.equal(switched.live, switched.latest);
  assert.equal(switched.name, '指示から使い回せる決まりを拾う', 'Language change updates the system built-in name');
  assert.notEqual(find(off).latest, disabled.latest);
  assert.equal(find(off).enabled, false);
  assert.equal(find(edited).latest, custom.latest);
  assert.equal(find(edited).live, custom.live);

  await person.set('ai.language', 'en', person.get().revision);
  mkdirSync(join(flow.root, 'claude-settings'));
  writeFileSync(join(flow.root, 'claude-settings', 'managed-settings.json'), '{}');
  install();
  assert.equal(find(unavailable).disabledReason, 'ai_unavailable', 'Claude readiness is checked on replacement');
  assert.equal(find(unavailable).enabled, false);
  await person.set('ai.language', 'ja', person.get().revision);
  flow.store(({ connection: db }) => {
    assert.deepEqual(bundleAutomationView(db, flow.root, find(unavailable), new Date()).attention, []);
    assert.deepEqual(automationDisableNotices(db, 'en'), []);
  });
  const broken = await project('Broken installation');
  const afterBroken = await project('Healthy installation');
  flow.store(store => store.write(() => store.connection.exec(`CREATE TRIGGER fail_builtin BEFORE INSERT ON automations
    WHEN (SELECT title FROM tasks WHERE id=NEW.project_task_id)='Broken installation'
    BEGIN SELECT RAISE(ABORT,'Test install failure'); END;`)));
  const errors = t.mock.method(console, 'error', (..._args: unknown[]) => {});
  const server = await startServer(flow.root, 0, { installBuiltinAutomations: true });
  try {
    assert.ok(!find(broken));
    assert.equal(find(afterBroken).builtin, 'instruction-lessons');
    const existing = list().map(item => item.project);
    const create = (title: string) => commandFetch(new URL('/api/commands/task/new', server.url), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'project', parent: flow.project, title }),
    });
    const failure = await create('Broken installation');
    assert.equal(failure.status, 200, await failure.clone().text());
    const { task: brokenTask } = await failure.json();
    assert.ok(!find(brokenTask.id));
    const failedProjects = errors.mock.calls.flatMap(({ arguments: [message, id] }) =>
      message === 'Could not install the built-in automation in project' ? [id] : []);
    assert.deepEqual(failedProjects, [broken, brokenTask.id]);
    const response = await create('New project');
    assert.equal(response.status, 200, await response.clone().text());
    const { task } = await response.json();
    assert.equal(find(task.id).disabledReason, 'ai_unavailable');
    assert.match(find(task.id).name, /指示/);
    assert.deepEqual(list().map(item => item.project).sort(), [...existing, task.id].sort());
  } finally { await server.close(); }
});

test('a task Run can list and add snippets, always as AI, and cannot change or delete an existing snippet', async t => {
  const flow = await taskFlow(t);
  const seat = await flow.work(await flow.task('Register reusable guidance'));
  const settingsBefore = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = join(flow.root, 'state');
  t.after(() => { if (settingsBefore === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = settingsBefore; });
  const schedule = globalThis.setInterval;
  globalThis.setInterval = ((callback: Parameters<typeof setInterval>[0], ms?: number, ...args: unknown[]) =>
    schedule(callback, ms === POLL_INTERVAL_MS ? 3_600_000 : ms, ...args)) as typeof setInterval;
  let server: Awaited<ReturnType<typeof startServer>>;
  try { server = await startServer(flow.root, 0); } finally { globalThis.setInterval = schedule; }
  try {
    assert.deepEqual(flow.store(store => listBundleAutomations(store.connection, null)), []);
    const authorization = `Alpacawork-Run ${seat.runId}:${issueRunCredential(flow.root, seat.runId)}`;
    const list = await commandFetch(new URL('/api/commands/snippet/list', server.url), { headers: { authorization } });
    assert.equal(list.status, 200);
    const { revision } = await list.json();
    const post = (act: string, fields: object) => commandFetch(new URL('/api/commands/snippet/' + act, server.url), {
      method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: JSON.stringify(fields),
    });
    const saved = await post('set', { source: 'instruction', key: 'recheck', text: 'Check the finished work.', expectedRevision: revision });
    assert.equal(saved.status, 200, await saved.clone().text());
    const { snippets: [snippet], revision: updated } = await saved.json();
    assert.equal(snippet.auto, true);
    assert.equal(snippet.unseen, true);
    assert.equal((await post('set', { snippet: snippet.id, text: 'Changed', expectedRevision: updated })).status, 403);
    assert.equal((await post('delete', { snippet: snippet.id, expectedRevision: updated })).status, 403);
  } finally { await server.close(); }
});
