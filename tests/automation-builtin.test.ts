import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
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

test('bundled definition installs once globally with opus low, keeps off and edited copies, and does not duplicate on new projects', async t => {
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
  writeFileSync(stub, `if (process.argv[2] !== '--version') process.exit(1);
console.log('2.1.330 (Claude Code)');
`);
  process.env.PATH = installAgentStub(flow.root, 'claude', [process.execPath, stub]);
  const configure = (claudeEnabled: boolean) => writeFileSync(join(flow.root, 'config.yaml'), stringify({
    agents: { claude: { ...fixtureAgentSetting('claude'), enabled: claudeEnabled }, worker: fixtureAgentSetting('codex') },
    aiStack: [{ agent: 'worker', values: { model: 'gpt-6.2-sol', effort: 'high' } }],
  }));
  configure(true);
  const project = async (title: string) => (await flow.commands.create({ kind: 'project', parentId: flow.project,
    userRequested: null, tasks: [{ title }] })).tasks[0]!.id;
  await project('Second project');
  const list = () => flow.store(store => listBundleAutomations(store.connection, null));
  const findGlobal = () => list().find(automation => automation.project === null && automation.builtin === 'instruction-lessons')!;
  const install = () => installBuiltins(flow.root);
  const version = () => {
    const automation = findGlobal();
    return flow.store(store => bundleVersion(store.connection, automation.uuid, automation.latest));
  };
  assert.deepEqual(list(), []);
  if (existsSync('/etc/claude-code') || existsSync('/Library/Application Support/ClaudeCode')) {
    t.skip('Managed Claude settings preclude the local tool-free test judge');
    return;
  }
  install();
  assert.equal(list().length, 1, 'Installs a single global built-in across all projects');
  const active = findGlobal();
  assert.equal(active.project, null);
  assert.ok(active.enabled);
  assert.equal(active.builtin, 'instruction-lessons');
  const fixedAi = {
    judge: { agent: 'claude', model: 'haiku', effort: 'low' },
    worker: { agent: 'claude', model: 'opus', effort: 'low' },
  };
  assert.deepEqual(version().config.uses!.ai, fixedAi);
  assert.equal(version().review.state, 'ok');
  assert.equal(version().savedBy.kind, 'system');
  install();
  assert.equal(findGlobal().hash, active.hash);

  // System updates keep an enabled program enabled and switch its live version.
  const person = createPersonSettings(flow.root);
  await person.set('ai.language', 'ja', person.get().revision);
  install();
  const localized = findGlobal();
  assert.notEqual(localized.latest, active.latest);
  assert.equal(localized.live, localized.latest);
  assert.equal(localized.name, '指示から使い回せる決まりを拾う');

  configure(false);
  install();
  const unavailable = findGlobal();
  assert.equal(unavailable.latest, localized.latest);
  assert.equal(unavailable.disabledReason, 'ai_unavailable');
  assert.equal(unavailable.enabled, false);
  assert.deepEqual(version().config.uses!.ai, fixedAi);
  flow.store(({ connection: db }) => {
    assert.deepEqual(bundleAutomationView(db, flow.root, unavailable, new Date()).attention, []);
    assert.deepEqual(automationDisableNotices(db, 'en'), []);
    assert.throws(() => bundleLifecycle(db, flow.root, unavailable, { kind: 'enabled', acknowledge: false }, human, new Date()),
      { reason: { kind: 'automation_builtin_ai_unavailable' } });
  });

  // A person can enable it again after restoring Claude and can still turn it off.
  configure(true);
  flow.store(store => store.write(() => {
    const db = store.connection, now = new Date();
    const enabled = bundleLifecycle(db, flow.root, unavailable, { kind: 'enabled', acknowledge: false }, human, now);
    assert.throws(() => bundleLifecycle(db, flow.root, enabled, { kind: 'deleted' }, human, now), /built-in automation/);
    bundleLifecycle(db, flow.root, enabled, { kind: 'disabled' }, human, now);
  }));
  await person.set('ai.language', 'en', person.get().revision);
  install();
  assert.notEqual(findGlobal().latest, localized.latest);
  assert.equal(findGlobal().enabled, false, 'Disabled state is preserved across updates');

  // Re-enable, then edit as a user; subsequent reinstall does not overwrite user edits.
  flow.store(store => store.write(() => {
    const db = store.connection, now = new Date();
    bundleLifecycle(db, flow.root, findGlobal(), { kind: 'enabled' }, human, now);
    const original = version();
    const files = original.files.map(file => ({ ...file, source: file.source + '\n// A user edit.\n' }));
    saveBundleAutomation(db, findGlobal(), prepareAutomationVersion(flow.root, files), human, now.toISOString());
  }));
  const custom = findGlobal();
  await person.set('ai.language', 'ja', person.get().revision);
  install();
  assert.equal(findGlobal().latest, custom.latest, 'User edits are preserved');
  assert.equal(findGlobal().live, custom.live);

  const server = await startServer(flow.root, 0, { installBuiltinAutomations: true });
  try {
    const response = await commandFetch(new URL('/api/commands/task/new', server.url), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'project', parent: flow.project, title: 'New project' }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(list().length, 1, 'Creating a new project does not duplicate the global built-in');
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
