import { ModelRules, modelRootKey } from '@alpacawork/backend/test-dist/control/model-rules.js';
import { writeFixtureAgentConfig } from './helpers/model-rules-fixture.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { serverSettingsSchema, type AiStackPrefix } from '@alpacawork/contract';
import { PROTOCOL_LIMITS } from '@alpacawork/contract/run-protocol';
import { isCoordinatorRun, isTaskRun, runNumber } from '@alpacawork/contract/run';
import { PlacementStore } from '@alpacawork/backend/test-dist/control/placements.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { TaskRequestService } from '@alpacawork/backend/test-dist/control/task-request.js';
import { TaskReportService } from '@alpacawork/backend/test-dist/control/report.js';
import { TaskRepository } from '@alpacawork/backend/test-dist/control/task-store.js';
import { sourceMessage } from '@alpacawork/backend/test-dist/coordinator/messages.js';
import { setMessageTasks } from '@alpacawork/backend/test-dist/coordinator/message-tasks.js';
import { CoordinatorConversation } from '@alpacawork/backend/test-dist/coordinator/conversation.js';
import { RunEventImporter } from '@alpacawork/backend/test-dist/runs/event-importer.js';
import { coordinatorLaunchSnapshot, readAgentsSettings } from '@alpacawork/backend/test-dist/agents-settings.js';
import { coordinatorLaunchFor } from '@alpacawork/backend/test-dist/coordinator/continuation.js';
import { assignResponsible, currentTaskHash, currentTaskLog, seedFixtureTask } from './helpers/control-fixture.ts';
import { fixtureAgentSetting } from './helpers/agent-stub.ts';
import { commandFetch } from './helpers/command-fetch.ts';
import { alive, receipts, setup, until } from './runs-runtime.fixture.ts';

const runtimeDir = `/run/user/${process.getuid?.()}`;
const scopedEnv = { XDG_RUNTIME_DIR: runtimeDir, DBUS_SESSION_BUS_ADDRESS: `unix:path=${runtimeDir}/bus` };
const userScopes = process.platform === 'linux' && spawnSync('systemd-run',
  ['--user', '--scope', '--quiet', '--collect', '--', 'true'],
  { env: { ...process.env, ...scopedEnv }, stdio: 'ignore', timeout: 5000 }).status === 0;
const containedHost = process.platform === 'win32' || userScopes;

function withScopeEnv(t: { after: (fn: () => void) => void }, scoped: boolean): void {
  const before = { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS };
  t.after(() => {
    for (const [key, value] of Object.entries(before)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  });
  if (scoped) Object.assign(process.env, scopedEnv);
  else { delete process.env.XDG_RUNTIME_DIR; delete process.env.DBUS_SESSION_BUS_ADDRESS; }
}

for (const failure of ['removed', 'not searchable'] as const) {
  test(`a task starts fresh when its old directory is ${failure}`, async t => {
    if (failure === 'not searchable' && process.getuid?.() === 0) return t.skip('root can search a directory without its execute bit');
    const h = await setup(t);
    h.pauseProjection();
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'alpacawork-code-')));
    t.after(() => rmSync(base, { recursive: true, force: true }));
    const previousCwd = join(base, 'old-worktree'), projectCwd = join(base, 'project');
    mkdirSync(previousCwd);
    mkdirSync(projectCwd);
    const task = seedFixtureTask(h.root, h.taskId, 'Continue working');
    const placement = await assignResponsible(h.root, task, 'claude');
    const project = new TaskRepository(h.root, h.store.connection).projectFor(task.id);
    writeFixtureAgentConfig(join(h.root, 'config.yaml'), { ...h.config,
      projects: { [project]: { cwd: projectCwd } },
    }, { tasks: [{ agent: 'claude', values: {} }, { agent: 'codex', values: {} }] }, { aliasDuplicateObjects: false });
    const service = new TaskRequestService(h.root);
    const person = { kind: 'human' } as const;
    const ask = async (cwd?: string) => {
      const admitted = await service.request({ task: task.id, opId: randomUUID(),
        body: JSON.stringify({ output: 'Continued' }), cwd,
        expectedTaskHash: currentTaskHash(h.root, task.id), expectedPlacementRevision: placement.revision }, person, person);
      if (admitted.outcome.kind !== 'request_accepted') throw new Error('Task request must be accepted');
      return h.store.get(admitted.outcome.request.runId)!;
    };
    const first = await ask(previousCwd);
    h.finish(first);
    const resumed = await ask();
    assert.equal(resumed.resumes, first.id);
    assert.equal(resumed.cwd, previousCwd);
    h.finish(resumed);
    if (failure === 'removed') rmSync(previousCwd, { recursive: true });
    else chmodSync(previousCwd, 0o600);

    const next = await ask();
    assert.equal(next.resumes, null);
    assert.deepEqual(next.newConversation, { because: failure === 'removed' ? 'directory_gone' : 'unresumable' });
    assert.equal(next.agent, 'claude');
    assert.equal(next.cwd, projectCwd);
    const app = await startServer(h.root, 0);
    try {
      const ended = await h.waitState(next, 'succeeded');
      const input = receipts(h.root).find(item => item.pid === ended.pids.agent);
      assert.equal(input?.cwd, projectCwd);
      assert.match(input!.prompt, /Continued/);
    } finally { await app.close(); }
  });
}

for (const failure of ['native command removed after admission', 'native command missing before admission',
  'bridge command missing before admission', 'working directory removed', 'explicit stop'] as const) {
  test(`a task applies its fallback policy when the launch fails (${failure})`, async t => {
    const h = await setup(t);
    h.pauseProjection();
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'alpacawork-code-')));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const bridgeMissing = failure === 'bridge command missing before admission';
    const nativeMissing = failure === 'native command missing before admission';
    const primary = bridgeMissing ? 'codex' : 'claude', fallback = bridgeMissing ? 'claude' : 'codex';
    const missingCommand = join(h.root, 'missing-provider');
    writeFixtureAgentConfig(join(h.root, 'config.yaml'), { ...h.config,
      agents: { ...h.config.agents, ...(bridgeMissing && { codex: { ...h.config.agents.codex, command: missingCommand } }) },
    }, { tasks: [{ agent: primary, values: {} }, { agent: fallback, values: {} }] }, { aliasDuplicateObjects: false });
    const task = seedFixtureTask(h.root, h.taskId, 'Run an assigned AI');
    const placement = await assignResponsible(h.root, task, primary);
    const service = new TaskRequestService(h.root);
    const person = { kind: 'human' } as const;
    const ask = async (body: string, aiStack?: AiStackPrefix) => {
      const admitted = await service.request({ task: task.id, opId: randomUUID(), cwd, aiStack, body,
        expectedTaskHash: currentTaskHash(h.root, task.id), expectedPlacementRevision: placement.revision }, person, person);
      if (admitted.outcome.kind !== 'request_accepted') throw new Error('Task request must be accepted');
      return h.store.get(admitted.outcome.request.runId)!;
    };
    if (nativeMissing) {
      unlinkSync(join(h.root, 'agent-bin', 'claude'));
      // A relative PATH entry must not discover a different executable from the task's cwd.
      const originalPath = process.env.PATH;
      process.env.PATH += delimiter + '.';
      t.after(() => { process.env.PATH = originalPath; });
      writeFileSync(join(cwd, 'claude'), '#!/bin/sh\nexit 7\n', { mode: 0o700 });
    }
    const first = await ask(JSON.stringify({ output: 'Replacement received the request' }), failure === 'explicit stop' ? [{ agent: primary }, 'stop'] : undefined);
    const pending = failure === 'native command removed after admission'
      ? await ask('Use the explicitly named agent.', [{ agent: 'claude', values: {} }, 'stop']) : undefined;
    if (failure === 'working directory removed') rmSync(cwd, { recursive: true });
    else if (bridgeMissing) assert.equal(first.launch.argv[3], missingCommand);
    else if (!nativeMissing) unlinkSync(first.launch.argv[0]!);

    const app = await startServer(h.root, 0);
    try {
      const stopped = await h.waitState(first, 'failed');
      assert.ok(isTaskRun(stopped));
      assert.equal(stopped.reason, 'launch');
      assert.equal(stopped.pids.agent, null);
      assert.equal(stopped.availability?.cause, failure === 'working directory removed' ? undefined : 'agent_unavailable');
      if (failure === 'working directory removed' || failure === 'explicit stop') {
        assert.equal(stopped.supersededBy, undefined);
        return;
      }
      assert.ok(stopped.supersededBy);
      const next = await h.waitState(h.store.get(stopped.supersededBy)!, 'succeeded');
      assert.equal(next.agent, fallback);
      assert.equal(next.requestId, first.requestId);
      assert.equal(next.cwd, cwd);
      if (pending) {
        const explicit = await h.waitState(pending, 'failed');
        assert.ok(isTaskRun(explicit));
        assert.equal(explicit.agent, primary);
        assert.equal(explicit.supersededBy, undefined);
      }
      assert.deepEqual(receipts(h.root).filter(input => input.branch === 'agent').map(input => input.pid), [next.pids.agent]);
      const response = await fetch(new URL(`/api/task/history?mode=latest&task=${task.id}`, app.url));
      const history = await response.json();
      assert.equal(response.status, 200, JSON.stringify(history.error));
      const row = history.events.find((event: { id: string }) => event.id === first.id);
      assert.equal(row.carriedOn, true);
      assert.equal(row.errorCause?.cause, 'agent_unavailable');
      assert.equal(row.recipient.profileKey, fallback);
    } finally { await app.close(); }
  });
}

test('an exhausted owner gives the same request to another agent and the parent gets one return', async t => {
  const h = await setup(t);
  h.pauseProjection();
  writeFixtureAgentConfig(join(h.root, 'config.yaml'), { ...h.config, }, { tasks: [{ agent: 'claude', values: {} }, { agent: 'codex', values: {} }] }, { aliasDuplicateObjects: false });

  const parent = h.create('claude', { gate: h.gate('parent') });
  await h.tick();
  await h.waitState(parent, 'running');
  const child = seedFixtureTask(h.root, h.taskId, 'Child work');
  const placement = await assignResponsible(h.root, child, 'claude');
  const requestId = randomUUID();
  const service = new TaskRequestService(h.root);
  const admitted = await service.request({ task: child.id, opId: requestId,
    body: JSON.stringify({ sessionLimit: true, fallbackGate: h.gate('answer'), output: 'Work complete' }),
    expectedTaskHash: currentTaskHash(h.root, child.id), expectedPlacementRevision: placement.revision },
  { kind: 'placement', placementId: h.ownerPlacementId },
  { kind: 'run', runId: parent.id, placementId: h.ownerPlacementId, taskId: h.taskId, role: 'owner', responsible: true });
  assert.equal(admitted.outcome.kind, 'request_accepted');
  if (admitted.outcome.kind !== 'request_accepted') throw new Error('Child request must be accepted');
  const first = admitted.outcome.request.runId;

  // Stop at the commit preceding the next launch. The production manager publishes the exhaustion event.
  await h.tick();
  const importer = new RunEventImporter(h.store);
  await until(() => {
    importer.pass([first]);
    return h.store.get(first)?.state === 'failed';
  }, 'the first agent stops and the next is reserved');
  const stopped = h.store.get(first)!;
  assert.equal(stopped.availability?.cause, 'session_limit');
  assert.ok(stopped.supersededBy);
  const next = h.store.get(stopped.supersededBy)!;
  assert.equal(next.state, 'queued');
  assert.equal(next.agent, 'codex');
  assert.equal(next.requestId, requestId);
  assert.equal(next.placementId, placement.id);
  assert.equal(next.resumes, null);
  assert.equal(h.store.readReturns().filter(row => row.requestId === requestId).length, 0);

  const app = await startServer(h.root, 0);
  try {
    await until(() => h.store.get(next.id)?.state === 'running', 'the reserved candidate starts after startup');
    assert.ok(currentTaskLog(h.root, child.id).every(entry => entry.toState !== 'error'));
    await new TaskReportService(h.root).report({
      task: child.id, state: 'done', opId: randomUUID(), title: 'Finished', description: 'The request is complete.',
      expectedTaskHash: currentTaskHash(h.root, child.id),
    }, { kind: 'placement', placementId: placement.id },
    { kind: 'run', runId: next.id, placementId: placement.id, taskId: child.id, role: 'owner', responsible: true });
    h.release('answer');
    await until(() => h.store.get(next.id)?.state === 'succeeded' &&
      h.store.readReturns().some(row => row.requestId === requestId), 'the final reply reaches the parent');
    assert.equal(h.store.readReturns().filter(row => row.requestId === requestId).length, 1);
    assert.deepEqual(h.store.read().filter(run => run.requestId === requestId).map(run => run.agent), ['claude', 'codex']);
    assert.ok(currentTaskLog(h.root, child.id).every(entry => entry.toState !== 'error'));
    const history = await fetch(new URL(`/api/task/history?mode=latest&task=${child.id}`, app.url));
    const captured = await history.json();
    assert.equal(history.status, 200, JSON.stringify(captured.error));
    const requestRow = captured.events.find((event: { id: string }) => event.id === requestId);
    assert.equal(requestRow.recipient.profileKey, 'claude');
    const row = captured.events.find((event: { id: string }) => event.id === first);
    assert.equal(row.carriedOn, true);
    assert.equal(row.errorCause?.cause, 'session_limit');
    assert.equal(row.author.profileKey, 'claude');
    assert.equal(row.recipient.profileKey, 'codex');
    assert.equal(receipts(h.root).filter(item => item.branch === 'agent').length, 3);
  } finally { await app.close(); }
});

test('a limit one task hits sends the coordinator and other tasks to the next AI from the start', async t => {
  const h = await setup(t);
  h.pauseProjection();
  writeFixtureAgentConfig(join(h.root, 'config.yaml'), { ...h.config, }, { tasks: [{ agent: 'claude', values: {} }, { agent: 'codex', values: {} }], coordinator: [] }, { aliasDuplicateObjects: false });
  const parent = h.create('claude', { gate: h.gate('parent') });
  await h.tick();
  await h.waitState(parent, 'running');
  const ask = async (title: string, plan: object) => {
    const child = seedFixtureTask(h.root, h.taskId, title);
    const placement = await assignResponsible(h.root, child, 'claude');
    const admitted = await new TaskRequestService(h.root).request({ task: child.id, opId: randomUUID(), body: JSON.stringify(plan),
      expectedTaskHash: currentTaskHash(h.root, child.id), expectedPlacementRevision: placement.revision },
    { kind: 'placement', placementId: h.ownerPlacementId },
    { kind: 'run', runId: parent.id, placementId: h.ownerPlacementId, taskId: h.taskId, role: 'owner', responsible: true });
    if (admitted.outcome.kind !== 'request_accepted') throw new Error('Child request must be accepted');
    return admitted.outcome.request.runId;
  };
  const limited = await ask('Limited work', { sessionLimit: true, fallbackGate: h.gate('fallback') });
  await h.tick();
  const importer = new RunEventImporter(h.store);
  await until(() => { importer.pass([limited]); return h.store.get(limited)?.state === 'failed'; }, 'the task hits its limit');
  assert.equal(h.store.get(limited)?.availability?.cause, 'session_limit');

  const settings = readAgentsSettings(h.root);
  assert.ok(settings.ok);
  assert.equal(coordinatorLaunchFor(h.store.connection, settings.config, randomUUID()).row?.agent, 'codex');
  const other = await ask('Other work', { output: 'Other result' });
  assert.equal(h.store.get(other)?.agent, 'claude');
  await h.tick();
  const started = h.store.get(other)!;
  assert.equal(started.agent, 'codex');
  assert.equal(started.state, 'running');
  h.release('fallback');
});

test('a signed-out AI holds nothing, so the next request tries it at once', async t => {
  const h = await setup(t);
  h.pauseProjection();
  writeFixtureAgentConfig(join(h.root, 'config.yaml'), h.config,
    { tasks: [], coordinator: [{ agent: 'claude', values: {} }, { agent: 'codex', values: {} }] }, { aliasDuplicateObjects: false });
  const next = () => {
    const settings = readAgentsSettings(h.root);
    assert.ok(settings.ok);
    return coordinatorLaunchFor(h.store.connection, settings.config, randomUUID()).row?.agent;
  };
  holdAi(h, 'claude', { cause: 'signed_out' });
  assert.equal(next(), 'claude');
  holdAi(h, 'claude');
  assert.equal(next(), 'codex');
});

test('a request moved off a held AI before it starts carries the conversation it would have continued', async t => {
  const h = await setup(t);
  h.pauseProjection();
  writeFixtureAgentConfig(join(h.root, 'config.yaml'), { ...h.config, }, { tasks: [{ agent: 'claude', values: {} }, { agent: 'codex', values: {} }] }, { aliasDuplicateObjects: false });
  const parent = h.create('claude', { gate: h.gate('parent') });
  await h.tick();
  await h.waitState(parent, 'running');
  const child = async (title: string) => {
    const task = seedFixtureTask(h.root, h.taskId, title);
    return { task, placement: await assignResponsible(h.root, task, 'claude') };
  };
  const ask = async ({ task, placement }: Awaited<ReturnType<typeof child>>, plan: object, aiStack?: AiStackPrefix) => {
    const admitted = await new TaskRequestService(h.root).request({ task: task.id, opId: randomUUID(), body: JSON.stringify(plan),
      aiStack, ...(aiStack && { placedAs: 'policy' as const }), expectedTaskHash: currentTaskHash(h.root, task.id), expectedPlacementRevision: placement.revision },
    { kind: 'placement', placementId: h.ownerPlacementId },
    { kind: 'run', runId: parent.id, placementId: h.ownerPlacementId, taskId: h.taskId, role: 'owner', responsible: true });
    if (admitted.outcome.kind !== 'request_accepted') throw new Error('Child request must be accepted');
    return admitted.outcome.request.runId;
  };
  const importer = new RunEventImporter(h.store);
  const report = await child('Report');
  const titled = await ask(report, { output: 'The title is "Report for Friday".' });
  await h.tick();
  await until(() => { importer.pass([titled]); return h.store.get(titled)?.state === 'succeeded'; }, 'the first request answers');
  const limited = await ask(await child('Limited work'), { sessionLimit: true, fallbackGate: h.gate('fallback') });
  await h.tick();
  await until(() => { importer.pass([limited]); return h.store.get(limited)?.state === 'failed'; }, 'another task hits the limit');

  const next = await ask(report, { gate: h.gate('next'), output: 'Used the title' });
  // One more, naming Claude, waits behind it: it stays on Claude but cannot go on in the conversation that moved.
  const after = await ask(report, { output: 'Named Claude' }, [{ agent: 'claude', values: {} }, 'stop']);
  const pick = (request: string) => h.store.connection.prepare('SELECT model_pick FROM requests WHERE id=?').get(request)?.model_pick;
  const request = h.store.get(next)!.requestId;
  const frozen = pick(request);
  assert.deepEqual(JSON.parse(String(frozen)).candidates.map((candidate: { agent: string }) => candidate.agent).slice(0, 2),
    ['claude', 'codex']);
  assert.equal(h.store.get(next)?.resumes, titled);
  assert.equal(h.store.get(after)?.resumes, next);
  await h.tick();
  const moved = h.store.get(next)!;
  assert.equal(pick(request), frozen, 'moving queued work preserves its receipt');
  assert.equal(moved.agent, 'codex');
  assert.equal(moved.resumes, null);
  const prompt = (id: string) => String(h.store.connection.prepare('SELECT prompt FROM runs WHERE id=?').get(Number(id.slice(1)))?.prompt);
  assert.match(prompt(next), /Earlier conversation for context/);
  assert.match(prompt(next), /Report for Friday/);
  assert.match(prompt(next), /This request starts a new conversation: the planned AI hit its limit; a different AI or model from the previous one\./);
  const waiting = h.store.get(after)!;
  assert.equal(waiting.agent, 'claude');
  assert.equal(waiting.resumes, null);
  assert.match(prompt(after), /Report for Friday/);
  assert.match(prompt(after), new RegExp(`alpacawork run get --run ${next}\\b`));
  assert.match(prompt(after), /This request starts a new conversation: a different AI or model from the previous one\./);
  assert.doesNotMatch(prompt(after), /moved to another AI/);
  h.release('next');
  h.release('fallback');
});

test('a request moved back to the previous conversation AI and model records unresumable', async t => {
  const h = await setup(t);
  h.pauseProjection();
  writeFixtureAgentConfig(join(h.root, 'config.yaml'), { ...h.config,
    agents: { ...h.config.agents, claude: { ...h.config.agents.claude,
      params: { model: ['opus', 'sonnet'], effort: ['medium', 'high'] } } },
  }, { tasks: [{ agent: 'claude', values: { model: 'sonnet' } }, { agent: 'claude', values: { model: 'opus' } },
      { agent: 'codex', values: {} }] }, { aliasDuplicateObjects: false });
  const task = seedFixtureTask(h.root, h.taskId, 'Held model work');
  const placement = await assignResponsible(h.root, task, 'claude');
  const service = new TaskRequestService(h.root);
  const person = { kind: 'human' } as const;
  const ask = async (plan: object, aiStack?: AiStackPrefix) => {
    const admitted = await service.request({ task: task.id, opId: randomUUID(), body: JSON.stringify(plan), aiStack,
      expectedTaskHash: currentTaskHash(h.root, task.id), expectedPlacementRevision: placement.revision }, person, person);
    if (admitted.outcome.kind !== 'request_accepted') throw new Error('Task request must be accepted');
    return admitted.outcome.request.runId;
  };
  const importer = new RunEventImporter(h.store);
  const previous = await ask({ output: 'The title is "Report for Friday".' },
    [{ agent: 'claude', values: { model: 'opus', effort: 'high' } }, 'stop']);
  await h.tick();
  await until(() => { importer.pass([previous]); return h.store.get(previous)?.state === 'succeeded'; }, 'the first request answers');
  const next = await ask({ gate: h.gate('next'), output: 'Used the title' });
  const planned = h.store.get(next)!;
  assert.equal(planned.resumes, previous);
  assert.equal(planned.agent, 'claude');
  assert.equal(planned.launch.values.model, 'sonnet');
  holdAi(h, 'claude', { cause: 'model_limit', values: { model: 'sonnet' } });
  await h.tick();
  const moved = h.store.get(next)!;
  assert.equal(moved.agent, 'claude');
  assert.equal(moved.launch.values.model, 'opus');
  assert.equal(moved.resumes, null);
  assert.deepEqual(moved.newConversation, { because: 'unresumable' });
  const prompt = String(h.store.connection.prepare('SELECT prompt FROM runs WHERE id=?').get(Number(next.slice(1)))?.prompt);
  assert.match(prompt, /the planned AI hit its limit/);
  assert.match(prompt, /the previous conversation could not be resumed/);
  assert.doesNotMatch(prompt, /different AI or model/);
  h.release('next');
});

test('a request near the prompt limit switches the same way in either candidate order', async t => {
  const h = await setup(t);
  h.pauseProjection();
  const cases: { tag: string; fallbacks: { agent: string; values: Record<string, string> }[] }[] = [
    { tag: 'same-ai-first', fallbacks: [
      { agent: 'claude', values: { model: 'opus' } }, { agent: 'codex', values: {} }] },
    { tag: 'other-ai-first', fallbacks: [
      { agent: 'codex', values: {} }, { agent: 'claude', values: { model: 'opus' } }] },
  ];
  const results = [];
  for (const { tag, fallbacks } of cases) {
    writeFixtureAgentConfig(join(h.root, 'config.yaml'), { ...h.config,
      agents: { ...h.config.agents, claude: { ...h.config.agents.claude,
        params: { model: ['opus', 'sonnet'], effort: ['medium', 'high'] } } },
    }, { tasks: [{ agent: 'claude', values: { model: 'sonnet' } }, ...fallbacks] }, { aliasDuplicateObjects: false });
    const task = seedFixtureTask(h.root, h.taskId, `Prompt boundary ${tag}`);
    const placement = await assignResponsible(h.root, task, 'claude');
    const service = new TaskRequestService(h.root);
    const person = { kind: 'human' } as const;
    const ask = async (plan: object, aiStack?: AiStackPrefix) => {
      const admitted = await service.request({ task: task.id, opId: randomUUID(), body: JSON.stringify(plan), aiStack,
        expectedTaskHash: currentTaskHash(h.root, task.id), expectedPlacementRevision: placement.revision }, person, person);
      if (admitted.outcome.kind !== 'request_accepted') throw new Error('Task request must be accepted');
      return admitted.outcome.request.runId;
    };
    const importer = new RunEventImporter(h.store);
    const previous = await ask({ output: 'The previous answer' },
      [{ agent: 'claude', values: { model: 'opus', effort: 'high' } }, 'stop']);
    await h.tick();
    await until(() => { importer.pass([previous]); return h.store.get(previous)?.state === 'succeeded'; }, 'the first request answers');
    const next = await ask({ gate: h.gate(`next-${tag}`), output: 'Uses the earlier conversation' });
    const planned = h.store.get(next)!;
    assert.equal(planned.agent, 'claude');
    assert.equal(planned.launch.values.model, 'sonnet');
    assert.equal(planned.resumes, previous);
    // Leave room between the 116-byte and 117-byte reason sentences: only one candidate order would fit without reservation.
    const beforeInstruction = PROTOCOL_LIMITS.prompt - 118;
    const stored = String(h.store.connection.prepare('SELECT prompt FROM runs WHERE id=?').get(runNumber(next))?.prompt);
    const stripped = stored.replace(/^(\[alpacawork\] Request for task T\d+) \(continuing the same conversation\)\./, '$1.');
    const padding = beforeInstruction - Buffer.byteLength(stripped);
    assert.ok(padding > 0);
    h.store.write(tx => tx.rebindQueued(planned, { prompt: stripped + 'x'.repeat(padding) }));
    holdAi(h, 'claude', { cause: 'model_limit', values: { model: 'sonnet' } });
    await h.tick();
    const rebound = h.store.get(next)!;
    results.push({ agent: rebound.agent, model: rebound.launch.values.model, continues: rebound.resumes !== null,
      newConversation: rebound.newConversation ?? null });
    h.release(`next-${tag}`);
  }
  assert.deepEqual(results, [
    { agent: 'claude', model: 'sonnet', continues: true, newConversation: null },
    { agent: 'claude', model: 'sonnet', continues: true, newConversation: null },
  ]);
});

test('coordinator fallback renders the selected skills for each replacement without changing the sent message', async t => {
  const h = await setup(t);
  h.pauseProjection();
  writeFixtureAgentConfig(join(h.root, 'config.yaml'), { ...h.config, agents: { ...h.config.agents, pi: fixtureAgentSetting('pi') } },
    { coordinator: [{ agent: 'claude', values: {} }, { agent: 'codex', values: {} }, { agent: 'pi', values: {} }] }, { aliasDuplicateObjects: false });
  const conversation = new CoordinatorConversation(h.root), id = randomUUID();
  const text = JSON.stringify({ sessionLimit: true, output: 'Reply' }) + '\nUse /preview and /review';
  conversation.ask({ id, conversationId: conversation.read().id, text,
    skills: ['preview', 'review'], attachments: [] });
  await h.tick();
  const importer = new RunEventImporter(h.store);
  const first = () => h.store.read().find(run => isCoordinatorRun(run) && run.requestId === id && (run.attempt ?? 0) === 0);
  await until(() => { importer.pass(); return first()?.state === 'failed'; }, 'the first turn hits its limit');
  const replacement = h.store.read().find(run => isCoordinatorRun(run) && run.requestId === id && run.attempt === 1)!;
  assert.equal(replacement?.agent, 'codex');
  assert.equal(replacement.state, 'queued');
  // What the first turn wrote on a Task stays with the message while its replacement waits.
  const task = seedFixtureTask(h.root, h.taskId, 'Made by the first turn');
  const record = randomUUID();
  h.store.connection.prepare(`INSERT INTO task_log(id,task_id,ordinal,entry) SELECT ?,l.task_id,l.ordinal+1,json_set(l.entry,'$.id',?,'$.actor',json(?))
    FROM task_log l JOIN tasks k ON k.id=l.task_id WHERE k.external_id=? ORDER BY l.ordinal DESC LIMIT 1`)
    .run(record, record, JSON.stringify({ kind: 'main', provider: 'screen', conversationId: conversation.read().id, message: id }), task.id);
  const waiting = conversation.read().turns.find(turn => turn.id === id)!;
  assert.deepEqual([waiting.status, waiting.written?.map(write => write.task)], ['queued', [task.id]]);
  const prompt = () => String(h.store.connection.prepare('SELECT prompt FROM runs WHERE id=?').get(runNumber(replacement.id))?.prompt);
  assert.ok(prompt().includes('Use $preview and $review'));
  // Before it starts, another conversation's turn on Codex ends at its limit.
  const settings = readAgentsSettings(h.root);
  assert.ok(settings.ok);
  const codex = coordinatorLaunchSnapshot(settings.config, 'codex', 'start', replacement.launch.path);
  assert.ok(codex.ok);
  h.store.write(tx => {
    const conversationId = randomUUID(), requestId = randomUUID(), at = new Date().toISOString();
    h.store.connection.prepare('INSERT INTO coordinator_conversations(id,started_at,cleared_at) VALUES (?,?,?)').run(conversationId, at, at);
    tx.insertConversationRequest({ id: requestId, conversationId, headRunId: null, mode: 'new', body: 'Synthetic message',
      deliveryState: 'queued', submittedAt: at });
    const other = tx.createCoordinatorRun({ conversationId, requestId, agent: 'codex', resumes: null, session: null,
      cwd: replacement.cwd, launch: codex.launch, message: { context: null, intent: null, attachments: [] } }, 'Synthetic message');
    tx.update({ ...other, state: 'running', started_at: at });
    tx.finish({ ...other, state: 'failed', reason: 'exit', started_at: at, ended_at: at, availability: { cause: 'session_limit' } },
      { state: 'missing', text: null });
  });
  await h.tick();
  const started = h.store.runtimeGet(replacement.id)!;
  assert.equal(started.agent, 'pi');
  assert.ok(prompt().startsWith('/skill:preview '));
  assert.ok(prompt().includes('Use preview and review'));
  assert.equal(h.store.connection.prepare('SELECT body FROM requests WHERE id=?').get(id)?.body, text);
  assert.equal(started.state, 'running');
});

test('a queued coordinator replacement with no recorded predecessor moves with its saved prompt', async t => {
  const h = await setup(t);
  h.pauseProjection();
  const rows = ['claude', 'codex', 'plain'].map(agent => ({ agent, values: {} }));
  writeFixtureAgentConfig(join(h.root, 'config.yaml'), h.config, { coordinator: rows }, { aliasDuplicateObjects: false });
  const settings = readAgentsSettings(h.root);
  assert.ok(settings.ok);
  const codex = coordinatorLaunchSnapshot(settings.config, 'codex', 'start', h.path);
  assert.ok(codex.ok);
  const conversation = new CoordinatorConversation(h.root), conversationId = conversation.read().id;
  const requestId = randomUUID(), prompt = 'Saved coordinator prompt';
  conversation.ask({ id: requestId, conversationId, text: prompt, attachments: [] });
  const first = h.store.coordinatorHead(conversationId)!;
  const replacement = h.store.write(tx => {
    tx.update({ ...first, state: 'cancelled', reason: 'stopped', ended_at: new Date().toISOString() });
    return tx.createCoordinatorRun({ requestId, conversationId, attempt: 1, firstRunId: first.id,
      agent: 'codex', resumes: null, session: null, cwd: first.cwd, launch: codex.launch, message: first.message }, prompt);
  });
  holdAi(h, 'codex');
  await h.tick();
  assert.equal(h.store.runtimeGet(replacement.id)?.agent, 'plain');
  assert.equal(h.store.connection.prepare('SELECT prompt FROM runs WHERE id=?').get(runNumber(replacement.id))?.prompt, prompt);
});

test('a worker uses a named model just for its request and retains the prior conversation on fallback', async t => {
  const h = await setup(t);
  h.pauseProjection();
  writeFixtureAgentConfig(join(h.root, 'config.yaml'), { ...h.config,
    agents: { ...h.config.agents, claude: { ...h.config.agents.claude, params: { model: ['opus', 'fable'], effort: ['high'] } },
      codex: { ...h.config.agents.codex, params: { ...h.config.agents.codex.params, effort: ['medium', 'low'] },
        without: { 'gpt-6.2-sol': ['effort'] } } },
  }, { tasks: [{ agent: 'claude', values: { model: 'opus' } }, { agent: 'codex', values: { effort: 'low' } },
      { agent: 'plain', values: {} }, { agent: 'own', values: {} }] }, { aliasDuplicateObjects: false });
  const owner = h.create('claude', { gate: h.gate('owner') });
  await h.tick();
  await h.waitState(owner, 'running');
  const placements = new PlacementStore(h.root);
  let placement;
  try { placement = placements.createAndPlace({ taskId: h.taskId, profileKey: 'claude', responsible: false }).placement; }
  finally { placements.close(); }
  const service = new TaskRequestService(h.root);
  const ask = async (body: string, aiStack?: AiStackPrefix, newConversation?: boolean) => {
    const request = await service.request({ task: h.taskId, agent: placement.id, opId: randomUUID(), body, aiStack, newConversation, decision: 'adopted',
      ...(aiStack && { placedAs: 'policy' as const }),
      expectedTaskHash: currentTaskHash(h.root, h.taskId), expectedPlacementRevision: placement.revision },
    { kind: 'placement', placementId: h.ownerPlacementId },
    { kind: 'run', runId: owner.id, placementId: h.ownerPlacementId, taskId: h.taskId, role: 'owner', responsible: true });
    if (request.outcome.kind !== 'request_accepted') throw new Error('Worker request must be accepted');
    return h.store.get(request.outcome.request.runId)!;
  };
  const named = await ask('Do the important task first.', [{ agent: 'claude', values: { model: 'fable' } }, 'stop']);
  assert.equal(named.launch.values.model, 'fable');
  h.finish(named);
  const prior = await ask('Keep the draft title "Report for Friday".');
  assert.equal(prior.launch.values.model, 'opus');
  assert.equal(prior.resumes, named.id);
  h.finish(prior);
  const first = await ask(JSON.stringify({ sessionLimit: true, output: 'Worker result' }));
  assert.equal(first.resumes, prior.id);
  const app = await startServer(h.root, 0);
  try {
    await until(() => h.store.readReturns().some(row => row.requestId === first.requestId), 'the worker returns once');
    const initial = h.store.get(first.id)!;
    const next = h.store.get(initial.supersededBy!)!;
    assert.equal(next.state, 'succeeded');
    assert.equal(next.role, 'worker');
    assert.equal(next.placementId, placement.id);
    assert.equal(next.agent, 'codex');
    assert.deepEqual(h.store.readReturns().filter(row => row.requestId === first.requestId).map(row => row.boundaryRunId), [next.id]);
    const { prompt } = receipts(h.root).find(item => item.pid === next.pids.agent)!;
    assert.match(prompt, /Report for Friday/);
    assert.match(prompt, /fixture reply/);
    assert.match(prompt, /Do the important task first\./);
    assert.doesNotMatch(prompt, /continuing the same conversation/);

    const settings = serverSettingsSchema.parse(await (await fetch(new URL('/api/commands/config/get', app.url))).json());
    const [primary, replacement, third, fourth] = settings.aiStack;
    assert.equal(next.launch.values.effort, 'low');
    assert.equal(replacement !== 'stop' && replacement?.agent, next.agent);
    const saved = await commandFetch(new URL('/api/commands/model/rules/set', app.url), { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ root: true, aiStack: [replacement, fourth, third, primary], reason: 'Prefer the replacement',
        expectedVersion: settings.modelRoots.tasks.latestVersion, expectedActiveVersion: settings.modelRoots.tasks.activeVersion }) });
    assert.equal(saved.status, 200, await saved.text());
    const reloaded = serverSettingsSchema.parse(await (await fetch(new URL('/api/commands/config/get', app.url))).json());
    assert.deepEqual(reloaded.aiStack, [replacement, fourth, third, primary]);
    const continued = await ask('Continue with the newly preferred worker.');
    assert.equal(continued.agent, 'codex');
    assert.equal(continued.resumes, next.id);
    assert.deepEqual(continued.launch.values, next.launch.values);
    await until(() => h.store.get(continued.id)?.state === 'succeeded', 'the worker continues in the fallback session');

    const fresh = await ask('Start a fresh discussion with the same worker.', undefined, true);
    assert.equal(fresh.agent, 'codex');
    assert.equal(fresh.resumes, null);
  } finally { await app.close(); }
});

test('a waiting worker request keeps its own stack when the preceding request names another model', async t => {
  const h = await setup(t);
  h.pauseProjection();
  writeFixtureAgentConfig(join(h.root, 'config.yaml'), { ...h.config,
    agents: { ...h.config.agents, claude: { ...h.config.agents.claude, params: { model: ['opus', 'fable'], effort: ['high'] } } },
  }, { tasks: [{ agent: 'claude', values: { model: 'opus' } }, { agent: 'codex', values: {} }] }, { aliasDuplicateObjects: false });
  const owner = h.create('claude', { gate: h.gate('owner') });
  await h.tick();
  await h.waitState(owner, 'running');
  const placements = new PlacementStore(h.root);
  let placement;
  try { placement = placements.createAndPlace({ taskId: h.taskId, profileKey: 'claude', responsible: false }).placement; }
  finally { placements.close(); }
  const service = new TaskRequestService(h.root);
  const ask = async (plan: object, aiStack?: AiStackPrefix) => {
    const request = await service.request({ task: h.taskId, agent: placement.id, opId: randomUUID(), body: JSON.stringify(plan), aiStack,
      ...(aiStack && { placedAs: 'policy' as const }), expectedTaskHash: currentTaskHash(h.root, h.taskId), expectedPlacementRevision: placement.revision },
    { kind: 'placement', placementId: h.ownerPlacementId },
    { kind: 'run', runId: owner.id, placementId: h.ownerPlacementId, taskId: h.taskId, role: 'owner', responsible: true });
    if (request.outcome.kind !== 'request_accepted') throw new Error('Worker request must be accepted');
    return h.store.get(request.outcome.request.runId)!;
  };
  const first = await ask({ gate: h.gate('start'), sessionLimit: true },
    [{ agent: 'claude', values: { model: 'opus' } }, { agent: 'claude', values: { model: 'fable' } }, 'stop']);
  await h.tick();
  await h.waitState(first, 'running');
  const pending = await ask({ output: 'Separate result' });
  assert.equal(pending.resumes, first.id);
  h.release('start');
  const importer = new RunEventImporter(h.store);
  await until(() => { importer.pass([first.id]); return h.store.get(first.id)?.state === 'failed'; }, 'the first request moves on');
  const replacement = h.store.get(h.store.get(first.id)!.supersededBy!)!;
  assert.equal(replacement.launch.values.model, 'fable');
  const resumed = h.store.get(pending.id)!;
  assert.equal(resumed.launch.values.model, 'opus');
  assert.equal(resumed.resumes, replacement.id);
  assert.deepEqual(resumed.session, replacement.session);
  // The replacement meets the same five-hour limit, so the waiting request starts on the next AI of its own stack.
  const app = await startServer(h.root, 0);
  try {
    await h.waitState(pending, 'succeeded');
    assert.equal(h.store.get(pending.id)!.agent, 'codex');
  } finally { await app.close(); }
});

test('a waiting worker whose resume cannot apply only an effort change records unresumable', async t => {
  const h = await setup(t);
  h.pauseProjection();
  writeFixtureAgentConfig(join(h.root, 'config.yaml'), { ...h.config,
    agents: { ...h.config.agents, claude: fixtureAgentSetting('claude', {
      start: '--session-id {session} --model {model} [--effort {effort}]', resume: '--resume {session} --model {model}',
}) },
  }, { tasks: [{ agent: 'claude', values: { model: 'opus', effort: 'high' } }, { agent: 'codex', values: {} }] }, { aliasDuplicateObjects: false });
  const owner = h.create('claude', { gate: h.gate('owner') });
  await h.tick();
  await h.waitState(owner, 'running');
  const placements = new PlacementStore(h.root);
  let placement;
  try { placement = placements.createAndPlace({ taskId: h.taskId, profileKey: 'claude', responsible: false }).placement; }
  finally { placements.close(); }
  const service = new TaskRequestService(h.root);
  const ask = async (plan: object, aiStack?: AiStackPrefix) => {
    const request = await service.request({ task: h.taskId, agent: placement.id, opId: randomUUID(), body: JSON.stringify(plan), aiStack,
      ...(aiStack && { placedAs: 'policy' as const }), expectedTaskHash: currentTaskHash(h.root, h.taskId), expectedPlacementRevision: placement.revision },
    { kind: 'placement', placementId: h.ownerPlacementId },
    { kind: 'run', runId: owner.id, placementId: h.ownerPlacementId, taskId: h.taskId, role: 'owner', responsible: true });
    if (request.outcome.kind !== 'request_accepted') throw new Error('Worker request must be accepted');
    return h.store.get(request.outcome.request.runId)!;
  };
  const first = await ask({ gate: h.gate('start'), sessionLimit: true },
    [{ agent: 'claude', values: { model: 'opus', effort: 'high' } }, { agent: 'claude', values: { model: 'opus', effort: 'low' } }, 'stop']);
  await h.tick();
  await h.waitState(first, 'running');
  const pending = await ask({ output: 'Separate result' });
  assert.equal(pending.resumes, first.id);
  h.release('start');
  const importer = new RunEventImporter(h.store);
  await until(() => { importer.pass([first.id]); return h.store.get(first.id)?.state === 'failed'; }, 'the first request moves on');
  const replacement = h.store.get(h.store.get(first.id)!.supersededBy!)!;
  assert.deepEqual(replacement.launch.values, { model: 'opus', effort: 'low' });
  const rebound = h.store.get(pending.id)!;
  assert.equal(rebound.agent, 'claude');
  assert.deepEqual(rebound.launch.values, { model: 'opus', effort: 'high' });
  assert.equal(rebound.resumes, null);
  assert.deepEqual(rebound.newConversation, { because: 'unresumable' });
  const prompt = String(h.store.connection.prepare('SELECT prompt FROM runs WHERE id=?').get(runNumber(pending.id))?.prompt ?? '');
  assert.match(prompt, /This request starts a new conversation: the previous conversation could not be resumed\./);
  assert.doesNotMatch(prompt, /different AI or model/);
  assert.doesNotMatch(prompt, /moved to another AI/);
});

test('a weekly limit after a completed tool call stops the remaining group process and completes on the next AI',
  { skip: containedHost ? false : 'host containment scope is unavailable; contained cleanup fallback not exercised', timeout: 25_000 }, async t => {
  const h = await setup(t);
  h.pauseProjection();
  writeFixtureAgentConfig(join(h.root, 'config.yaml'), { ...h.config, }, { coordinator: [{ agent: 'claude', values: {} }, { agent: 'codex', values: {} }] }, { aliasDuplicateObjects: false });
  if (userScopes) withScopeEnv(t, true);
  const conversation = new CoordinatorConversation(h.root), id = randomUUID(), conversationId = conversation.read().id;
  const app = await startServer(h.root, 0);
  try {
    conversation.ask({ id, conversationId, text: JSON.stringify({ activity: true, claudeGroup: true, claudeGate: h.gate('ready'), weeklyLimit: true }),
      attachments: [] });
    const agent = await until(() => receipts(h.root).find(entry => entry.branch === 'agent'), 'the agent starts');
    const child = await until(() => receipts(h.root).find(entry => entry.branch === 'child'), 'the agent leaves a process in its group');
    h.release('ready');
    const turn = await until(() => conversation.read().turns.find(item => item.id === id && item.status === 'succeeded'),
      'the turn completes on the next AI', 20_000);
    const runs = h.store.read().filter(run => run.requestId === id);
    assert.deepEqual(runs.map(run => run.agent), ['claude', 'codex']);
    const first = runs[0]!, next = runs[1]!;
    assert.ok(isCoordinatorRun(first) && isCoordinatorRun(next));
    assert.equal(first.state, 'failed');
    assert.equal(first.availability?.cause, 'weekly_limit');
    assert.equal(first.supersededBy, next.id);
    assert.equal(next.state, 'succeeded');
    assert.equal(turn.answer, 'fake result');
    await until(() => !alive(agent.pid) && !alive(child.pid), 'the remaining group process stops');
  } finally { await app.close(); }
});

test('a weekly limit stops a detached process in the manager scope and completes on the next AI',
  { skip: userScopes ? false : 'Linux user systemd is unavailable; real scope cleanup not exercised', timeout: 25_000 }, async t => {
  const h = await setup(t);
  h.pauseProjection();
  writeFixtureAgentConfig(join(h.root, 'config.yaml'), { ...h.config, }, { coordinator: [{ agent: 'claude', values: {} }, { agent: 'codex', values: {} }] }, { aliasDuplicateObjects: false });
  const conversation = new CoordinatorConversation(h.root), id = randomUUID(), conversationId = conversation.read().id;
  withScopeEnv(t, true);
  const app = await startServer(h.root, 0);
  try {
    conversation.ask({ id, conversationId, text: JSON.stringify({ activity: true, claudeDetached: true, claudeGate: h.gate('ready'), weeklyLimit: true }),
      attachments: [] });
    const agent = await until(() => receipts(h.root).find(entry => entry.branch === 'agent'), 'the agent starts');
    const detached = await until(() => receipts(h.root).find(entry => entry.branch === 'detached'), 'the detached process starts');
    assert.notEqual(detached.pgid, agent.pgid, 'the detached process left the agent process group');
    h.release('ready');
    const turn = await until(() => conversation.read().turns.find(item => item.id === id && item.status === 'succeeded'),
      'the turn completes on the next AI', 20_000);
    const runs = h.store.read().filter(run => run.requestId === id);
    assert.deepEqual(runs.map(run => run.agent), ['claude', 'codex']);
    const first = runs[0]!, next = runs[1]!;
    assert.ok(isCoordinatorRun(first) && isCoordinatorRun(next));
    assert.equal(first.state, 'failed');
    assert.equal(first.availability?.cause, 'weekly_limit');
    assert.equal(first.supersededBy, next.id);
    assert.equal(next.state, 'succeeded');
    assert.equal(turn.answer, 'fake result');
    await until(() => !alive(agent.pid) && !alive(detached.pid), 'the scope cleanup stops the detached process');
  } finally { await app.close(); }
});

for (const role of ['coordinator', 'task'] as const) {
  test(`a weekly limit after a tool call leaving a detached process outside a contained scope does not hand off (${role})`,
    { skip: process.platform === 'win32' ? 'Windows isolates every Run in a Job' : false, timeout: 25_000 }, async t => {
    const h = await setup(t);
    h.pauseProjection();
    writeFixtureAgentConfig(join(h.root, 'config.yaml'), { ...h.config, }, { tasks: [{ agent: 'claude', values: {} }, { agent: 'codex', values: {} }], coordinator: [{ agent: 'claude', values: {} }, { agent: 'codex', values: {} }] }, { aliasDuplicateObjects: false });
    withScopeEnv(t, false);
    const plan = JSON.stringify({ activity: true, claudeDetached: true, claudeGate: h.gate('ready'), weeklyLimit: true });
    let requestId: string;
    const conversation = new CoordinatorConversation(h.root), conversationId = conversation.read().id;
    if (role === 'coordinator') {
      requestId = randomUUID();
      conversation.ask({ id: requestId, conversationId, attachments: [], text: plan });
    } else {
      const task = seedFixtureTask(h.root, h.taskId, 'Uncontained detached work');
      const placement = await assignResponsible(h.root, task, 'claude');
      const person = { kind: 'human' } as const;
      const admitted = await new TaskRequestService(h.root).request({ task: task.id, opId: randomUUID(), body: plan,
        expectedTaskHash: currentTaskHash(h.root, task.id), expectedPlacementRevision: placement.revision }, person, person);
      if (admitted.outcome.kind !== 'request_accepted') throw new Error('Task request must be accepted');
      requestId = admitted.outcome.request.requestId;
    }
    const app = await startServer(h.root, 0);
    let detachedPid: number | undefined;
    try {
      const agent = await until(() => receipts(h.root).find(entry => entry.branch === 'agent'), 'the agent starts');
      const detached = await until(() => receipts(h.root).find(entry => entry.branch === 'detached'), 'the agent leaves a detached process');
      detachedPid = detached.pid;
      assert.notEqual(detached.pgid, agent.pgid, 'the detached process left the agent process group');
      h.release('ready');
      const failed = await until(() => h.store.read().find(run => run.requestId === requestId && run.state === 'failed'),
        'the turn fails without handing off', 15_000);
      assert.ok(isCoordinatorRun(failed) || isTaskRun(failed));
      assert.equal(isCoordinatorRun(failed), role === 'coordinator');
      assert.equal(failed.availability?.cause, 'weekly_limit');
      assert.equal(failed.supersededBy, undefined);
      assert.equal(h.store.read().filter(run => run.requestId === requestId).length, 1);
      assert.equal(alive(detached.pid), true, 'the detached process is still alive outside a contained scope');
    } finally {
      if (detachedPid !== undefined) try { process.kill(detachedPid, 'SIGKILL'); } catch {}
      await app.close();
    }
  });
}

test('a limit with an unfinished tool call does not hand off', { timeout: 25_000 }, async t => {
  const h = await setup(t);
  h.pauseProjection();
  writeFixtureAgentConfig(join(h.root, 'config.yaml'), { ...h.config, }, { coordinator: [{ agent: 'claude', values: {} }, { agent: 'codex', values: {} }] }, { aliasDuplicateObjects: false });
  if (userScopes) withScopeEnv(t, true);
  const conversation = new CoordinatorConversation(h.root), id = randomUUID(), conversationId = conversation.read().id;
  const app = await startServer(h.root, 0);
  try {
    conversation.ask({ id, conversationId, attachments: [],
      text: JSON.stringify({ activity: true, unfinishedTool: true, claudeGate: h.gate('ready'), sessionLimit: true }) });
    const agent = await until(() => receipts(h.root).find(entry => entry.branch === 'agent'), 'the agent starts');
    h.release('ready');
    const turn = await until(() => conversation.read().turns.find(item => item.id === id && item.status === 'failed'),
      'the exhausted turn ends', 15_000);
    assert.equal(turn.status, 'failed');
    const runs = h.store.read().filter(run => run.requestId === id);
    assert.equal(runs.length, 1);
    const first = runs[0]!;
    assert.ok(isCoordinatorRun(first));
    assert.equal(first.state, 'failed');
    assert.equal(first.availability?.cause, 'session_limit');
    assert.equal(first.supersededBy, undefined);
    await until(() => !alive(agent.pid), 'the agent exits');
  } finally { await app.close(); }
});

const signedOut = { message: 'Sign in first.', cause: 'signed_out', signIn: 'codex login' };
for (const { name, refusal, handedOver } of [
  { name: 'refused before it reads the request', refusal: { error: signedOut }, handedOver: true },
  { name: 'refused with its receipt unknown', refusal: { error: signedOut, uncertain: true }, handedOver: true },
  { name: 'refused with a tool call unfinished', refusal: { error: signedOut, uncertain: true, unfinishedTool: true }, handedOver: false },
  { name: 'failed without saying why, its receipt unknown', refusal: { error: { message: 'broken' }, uncertain: true }, handedOver: false },
]) test(`a request a bridge ${name} ${handedOver ? 'goes to' : 'does not go to'} the next AI`, { timeout: 25_000 }, async t => {
  const h = await setup(t);
  h.pauseProjection();
  writeFixtureAgentConfig(join(h.root, 'config.yaml'), h.config,
    { coordinator: [{ agent: 'codex', values: {} }, { agent: 'claude', values: {} }] }, { aliasDuplicateObjects: false });
  const conversation = new CoordinatorConversation(h.root), id = randomUUID(), conversationId = conversation.read().id;
  const app = await startServer(h.root, 0);
  try {
    conversation.ask({ id, conversationId, attachments: [], text: JSON.stringify({ refusal, output: 'Done by the next AI' }) });
    const turn = await until(() => conversation.read().turns.find(item => item.id === id && ['succeeded', 'failed'].includes(item.status)),
      'the turn ends', 15_000);
    const runs = h.store.read().filter(run => run.requestId === id).sort((a, b) => runNumber(a.id) - runNumber(b.id));
    assert.deepEqual(runs.map(run => [run.agent, run.state]), handedOver
      ? [['codex', 'failed'], ['claude', 'succeeded']] : [['codex', 'failed']]);
    assert.equal(turn.status, handedOver ? 'succeeded' : 'failed');
    assert.equal(receipts(h.root).filter(item => item.branch === 'agent').length, runs.length);
    const input = h.store.connection.prepare('SELECT i.state FROM run_inputs i JOIN run_attempts a USING(attempt_id) WHERE a.run_no=?')
      .get(runNumber(runs[0]!.id));
    assert.equal(input?.state, handedOver ? 'taken' : 'uncertain');
  } finally { await app.close(); }
});

for (const next of ['claude', null] as const) test(`a message handed to a bridge that is then refused ${next
  ? 'goes to the next AI with the request, once' : 'is told to be unconfirmed when no AI is next'}`, { timeout: 25_000 }, async t => {
  const h = await setup(t);
  h.pauseProjection();
  writeFixtureAgentConfig(join(h.root, 'config.yaml'), h.config,
    { coordinator: [{ agent: 'codex', values: {} }, next ? { agent: next, values: {} } : 'stop'] }, { aliasDuplicateObjects: false });
  const conversation = new CoordinatorConversation(h.root), id = randomUUID(), later = randomUUID(), conversationId = conversation.read().id;
  const app = await startServer(h.root, 0);
  try {
    conversation.ask({ id, conversationId, attachments: [],
      text: JSON.stringify({ refusal: { error: signedOut, uncertain: true, afterMessage: h.gate('refuse') } }) });
    await until(() => h.store.read().find(run => run.requestId === id && run.state === 'running' && run.session), 'the first agent works');
    conversation.ask({ id: later, conversationId, attachments: [], text: 'A later message' });
    conversation.sendNow(conversationId, later);
    h.release('refuse');
    await until(() => conversation.read().turns.find(item => item.id === id && item.status === (next ? 'succeeded' : 'failed')), 'the turn ends', 15_000);
    const agents = receipts(h.root).filter(item => item.branch === 'agent');
    assert.equal(agents.length, next ? 2 : 1);
    assert.equal(agents.filter(item => item.prompt.includes('A later message')).length, next ? 1 : 0);
    assert.deepEqual(h.store.read().filter(run => run.requestId === later).map(run => [run.state, run.reason]),
      [next ? ['joined', null] : ['failed', 'unconfirmed']]);
  } finally { await app.close(); }
});

for (const next of ['claude', null] as const) test(`a task's requests after a bridge refuses it ${next
  ? 'go on with the next AI, each once' : 'are given the whole task again when no AI is next'}`, { timeout: 40_000 }, async t => {
  const h = await setup(t);
  h.pauseProjection();
  writeFixtureAgentConfig(join(h.root, 'config.yaml'), h.config,
    { tasks: [{ agent: 'codex', values: {} }, next ? { agent: next, values: {} } : 'stop'] }, { aliasDuplicateObjects: false });
  const task = seedFixtureTask(h.root, h.taskId, 'Refused work', { conclusion: 'What was settled' });
  const placement = await assignResponsible(h.root, task, 'codex');
  const service = new TaskRequestService(h.root), person = { kind: 'human' } as const;
  const ask = async (body: string) => {
    const admitted = await service.request({ task: task.id, opId: randomUUID(), body,
      expectedTaskHash: currentTaskHash(h.root, task.id), expectedPlacementRevision: placement.revision }, person, person);
    if (admitted.outcome.kind !== 'request_accepted') throw new Error('Task request must be accepted');
    return h.store.get(admitted.outcome.request.runId)!;
  };
  const app = await startServer(h.root, 0);
  try {
    const first = await ask(JSON.stringify({ refusal: { error: signedOut, uncertain: true, ...next && { afterMessage: h.gate('refuse') } } }));
    if (next) {
      await until(() => h.store.get(first.id)?.session, 'the first agent works');
      const second = await ask('A second request');
      const inputOf = () => h.store.connection.prepare('SELECT state FROM run_inputs WHERE instruction_run_no=?').get(runNumber(second.id))?.state;
      await until(() => inputOf() === 'attempted', 'the second request is handed over');
      const third = await ask('A third request');
      h.release('refuse');
      await until(() => h.store.get(third.id)?.state === 'succeeded', 'the third request ends', 20_000);
      assert.equal(h.store.get(second.id)?.state, 'joined');
      const replacement = h.store.get(h.store.get(first.id)!.supersededBy!)!;
      assert.deepEqual([replacement.agent, replacement.state], ['claude', 'succeeded']);
      const started = receipts(h.root).filter(item => item.branch === 'agent');
      assert.equal(started.length, 3);
      for (const body of ['A second request', 'A third request'])
        assert.equal(started.filter(item => item.prompt.split('\n').includes(body)).length, 1, body);
    } else {
      await h.waitState(first, 'failed');
      const again = await ask('Try it again');
      await until(() => h.store.get(again.id)?.state === 'succeeded', 'the next request ends', 15_000);
      assert.equal(again.resumes, first.id);
      const [before, after] = receipts(h.root).filter(item => item.branch === 'agent').map(item => item.prompt)
        .sort((a, b) => Number(a.includes('Try it again')) - Number(b.includes('Try it again')));
      assert.ok(before!.includes('What was settled'));
      assert.ok(after!.includes('What was settled'), 'the refused prompt may never have reached the conversation');
    }
  } finally { await app.close(); }
});

test('an explicit stop with a remaining tool process does not hand off', { timeout: 25_000 }, async t => {
  const h = await setup(t);
  h.pauseProjection();
  writeFixtureAgentConfig(join(h.root, 'config.yaml'), { ...h.config, }, { coordinator: [{ agent: 'claude', values: {} }, { agent: 'codex', values: {} }] }, { aliasDuplicateObjects: false });
  const conversation = new CoordinatorConversation(h.root), id = randomUUID(), conversationId = conversation.read().id;
  const app = await startServer(h.root, 0);
  try {
    conversation.ask({ id, conversationId, text: JSON.stringify({ claudeGroup: true, claudeGate: h.gate('ready') }), attachments: [] });
    const agent = await until(() => receipts(h.root).find(entry => entry.branch === 'agent'), 'the agent starts');
    const child = await until(() => receipts(h.root).find(entry => entry.branch === 'child'), 'the agent leaves a process in its group');
    conversation.clear(conversationId);
    const stopped = await until(() => h.store.read().find(run => run.requestId === id && run.state === 'cancelled'),
      'the stopped turn ends', 15_000);
    assert.ok(isCoordinatorRun(stopped));
    assert.equal(stopped.reason, 'stopped');
    assert.equal(stopped.supersededBy, undefined);
    assert.equal(h.store.read().filter(run => run.requestId === id).length, 1);
    await until(() => !alive(agent.pid) && !alive(child.pid), 'the remaining group process stops');
  } finally { await app.close(); }
});

test('a command stopped by the coordinator limit prevents an otherwise eligible fallback', { timeout: 25_000 }, async t => {
  const h = await setup(t, { coordinator_command_seconds: 1 });
  h.pauseProjection();
  writeFixtureAgentConfig(join(h.root, 'config.yaml'), { ...h.config, }, { coordinator: [{ agent: 'claude', values: {} }, { agent: 'codex', values: {} }] }, { aliasDuplicateObjects: false });
  if (userScopes) withScopeEnv(t, true);
  const conversation = new CoordinatorConversation(h.root), id = randomUUID(), conversationId = conversation.read().id;
  const app = await startServer(h.root, 0);
  try {
    conversation.ask({ id, conversationId, attachments: [],
      text: JSON.stringify({ sessionLimit: true, claudeDetached: true, claudeGate: h.gate('ready') }) });
    await until(() => receipts(h.root).some(entry => entry.branch === 'agent'), 'the agent starts');
    const command = await until(() => receipts(h.root).find(entry => entry.branch === 'detached'), 'the agent starts a command in its own session');
    await until(() => !alive(command.pid), 'the coordinator command limit stops the command', 8000);
    h.release('ready');
    const turn = await until(() => conversation.read().turns.find(item => item.id === id && item.status === 'failed'),
      'the turn ends after its command was stopped', 15_000);
    assert.equal(turn.status, 'failed');
    const runs = h.store.read().filter(run => run.requestId === id);
    assert.equal(runs.length, 1);
    const first = runs[0]!;
    assert.ok(isCoordinatorRun(first));
    assert.equal(first.state, 'failed');
    assert.equal(first.availability?.cause, 'session_limit');
    assert.equal(first.supersededBy, undefined);
  } finally { await app.close(); }
});

test('the time limit stops a remaining process without handing off', { timeout: 25_000 }, async t => {
  const h = await setup(t, { run_minutes: 0.02 });
  writeFixtureAgentConfig(join(h.root, 'config.yaml'), { ...h.config, }, { tasks: [{ agent: 'claude', values: {} }, { agent: 'codex', values: {} }] }, { aliasDuplicateObjects: false });
  const task = seedFixtureTask(h.root, h.taskId, 'Time-limited work');
  const placement = await assignResponsible(h.root, task, 'claude');
  const service = new TaskRequestService(h.root);
  const person = { kind: 'human' } as const;
  const clock = h.clock();
  const admitted = await service.request({ task: task.id, opId: randomUUID(),
    body: JSON.stringify({ claudeGroup: true, claudeGate: h.gate('ready') }),
    expectedTaskHash: currentTaskHash(h.root, task.id), expectedPlacementRevision: placement.revision }, person, person);
  if (admitted.outcome.kind !== 'request_accepted') throw new Error('Task request must be accepted');
  const run = h.store.get(admitted.outcome.request.runId)!;
  await h.tick();
  const agent = await h.ready(run);
  const child = await until(() => receipts(h.root).find(entry => entry.branch === 'child'), 'the agent leaves a process in its group');
  await clock.advanceTo(1200);
  const ended = await h.waitState(run, 'failed', 15_000);
  assert.ok(isTaskRun(ended));
  assert.equal(ended.reason, 'timeout');
  assert.equal(ended.supersededBy, undefined);
  assert.equal(h.store.read().filter(item => item.requestId === run.requestId).length, 1);
  await until(() => !alive(agent.pid) && !alive(child.pid), 'the timed out group stops');
});

test('a queued coordinator message follows the replacement conversation using the coordinator stack', async t => {
  const h = await setup(t);
  h.pauseProjection();
  writeFixtureAgentConfig(join(h.root, 'config.yaml'), { ...h.config, }, { coordinator: [{ agent: 'claude', values: {} }, { agent: 'codex', values: {} }] }, { aliasDuplicateObjects: false });
  const conversation = new CoordinatorConversation(h.root);
  const conversationId = conversation.read().id;
  const first = randomUUID(), joined = randomUUID(), pending = randomUUID();
  const send = (id: string, plan: object) => conversation.ask({
    id, conversationId, text: JSON.stringify(plan), attachments: [],
  });
  const app = await startServer(h.root, 0);
  try {
    send(first, { gate: h.gate('first'), receiveJoined: true, sessionLimit: true, fallbackGate: h.gate('answer'), output: 'Replacement reply' });
    await until(() => h.store.read().some(run => run.requestId === first && run.pids.agent), 'first turn starts');
    send(joined, { output: 'An extra instruction' });
    conversation.sendNow(conversationId, joined);
    await until(() => conversation.read().turns.find(turn => turn.id === joined)?.status === 'joined', 'the earlier AI takes the extra instruction');
    h.store.write(() => setMessageTasks(h.store.connection, { message: joined, tasks: [h.taskId] }));
    send(pending, { output: 'Follow-up reply' });
    h.release('first');
    await until(() => conversation.read().turns.some(turn => turn.id === first && turn.attempts?.length === 2), 'replacement trial is visible');
    assert.deepEqual(conversation.read().turns.map(turn => turn.id), [first, joined, pending]);
    assert.equal(conversation.read().turns.find(turn => turn.id === pending)?.status, 'queued');
    const active = h.store.read().filter(run => run.requestId === first).at(-1)!;
    await until(() => receipts(h.root).some(item => item.pid === h.store.runtimeGet(active.id)?.pids.agent), 'the replacement receives the prompt');
    assert.equal(sourceMessage(h.store.connection, active.id, joined), joined);
    assert.throws(() => sourceMessage(h.store.connection, active.id, pending), { code: 'invalid_input' });
    const fallbackPrompt = receipts(h.root).find(item => item.pid === h.store.runtimeGet(active.id)?.pids.agent)!.prompt;
    assert.equal(fallbackPrompt.split('An extra instruction').length, 2);
    assert.equal(fallbackPrompt.split('Read the alpacawork skill').length, 2);
    assert.deepEqual(conversation.read().resets, [], 'switching within one reply creates no separate history row');
    h.release('answer');
    await until(() => conversation.read().turns.filter(turn => turn.status === 'succeeded').length === 2, 'both replies arrive in order');
    const turns = conversation.read().turns;
    assert.deepEqual(turns.map(turn => turn.answer ?? null), ['Replacement reply', null, 'Follow-up reply']);
    assert.deepEqual(turns[0]?.attempts?.[0]?.availability, { cause: 'session_limit', resetsAt: '2100-01-01T00:00:00.000Z' });
    const history = await fetch(new URL(`/api/task/history?mode=latest&task=${h.taskId}`, app.url));
    const captured = await history.json();
    assert.equal(history.status, 200, JSON.stringify(captured.error));
    const dialogue = captured.events.find((event: { id: string }) => event.id === joined);
    assert.equal(dialogue.summary, 'Replacement reply');
    assert.equal(dialogue.coordinator.profileKey, 'codex');
    const following = h.store.read().find(run => run.requestId === pending);
    assert.equal(following?.agent, 'codex');
    assert.equal(following?.resumes, active?.id);
    assert.equal(following?.session?.id, h.store.runtimeGet(active.id)?.session?.id);
    assert.equal(conversation.read().nextLaunch?.agent, 'codex');

    // The next request goes back to the primary after its recorded window ends.
    h.store.write(tx => {
      const initial = h.store.connection.prepare('SELECT id FROM runs WHERE request_id=? AND attempt=0').get(first);
      const expired = tx.runtimeGet(`R${initial?.id}`);
      assert.ok(expired?.role === 'coordinator' && expired.state === 'failed');
      tx.update({ ...expired, availability: { ...expired.availability!, resetsAt: '2000-01-01T00:00:00Z' } });
    });
    assert.equal(conversation.read().nextLaunch?.agent, 'claude');
    const recovered = randomUUID();
    send(recovered, { output: 'Primary reply' });
    await until(() => conversation.read().turns.some(turn => turn.id === recovered && turn.status === 'succeeded'), 'primary replies again');
    assert.equal(h.store.read().find(run => run.requestId === recovered)?.agent, 'claude');
    assert.equal(conversation.read().resets.at(-1)?.reason.kind, 'recovered');

    const later = randomUUID();
    writeFixtureAgentConfig(join(h.root, 'config.yaml'), { ...h.config,
      agents: { ...h.config.agents, retry: h.config.agents.claude, replacement: h.config.agents.codex },
    }, { coordinator: [{ agent: 'retry', values: {} }, { agent: 'replacement', values: {} }] }, { aliasDuplicateObjects: false });
    conversation.ask({ id: later, conversationId, attachments: [],
      text: JSON.stringify({ sessionLimit: true, output: 'Second replacement' }) });
    await until(() => conversation.read().turns.some(turn => turn.id === later && turn.status === 'succeeded'), 'the later turn also switches');
    const latest = h.store.read().filter(run => run.requestId === later).at(-1)!;
    const prior = receipts(h.root).find(item => item.pid === latest.pids.agent)!.prompt;
    assert.match(prior, /An extra instruction/, 'earlier joined instructions follow their answered turn');
  } finally { await app.close(); }
});

/** Another conversation's coordinator turn on this AI ends at its limit, holding the AI or only the chosen model. */
function holdAi(h: Awaited<ReturnType<typeof setup>>, agent: string,
  hold: { cause?: 'session_limit' | 'model_limit' | 'signed_out'; values?: Record<string, string> } = {}) {
  const settings = readAgentsSettings(h.root);
  assert.ok(settings.ok);
  const launch = coordinatorLaunchSnapshot(settings.config, agent, 'start', h.path, hold.values);
  assert.ok(launch.ok);
  h.store.write(tx => {
    const conversationId = randomUUID(), requestId = randomUUID(), at = new Date().toISOString();
    h.store.connection.prepare('INSERT INTO coordinator_conversations(id,started_at,cleared_at) VALUES (?,?,?)').run(conversationId, at, at);
    tx.insertConversationRequest({ id: requestId, conversationId, headRunId: null, mode: 'new', body: 'Synthetic message',
      deliveryState: 'queued', submittedAt: at });
    const run = tx.createCoordinatorRun({ conversationId, requestId, agent, resumes: null, session: null,
      cwd: h.root, launch: launch.launch, message: { context: null, intent: null, attachments: [] } }, 'Synthetic message');
    tx.update({ ...run, state: 'running', started_at: at });
    tx.finish({ ...run, state: 'failed', reason: 'exit', started_at: at, ended_at: at,
      availability: { cause: hold.cause ?? 'session_limit' } }, { state: 'missing', text: null });
  });
}

for (const fixed of [false, true]) {
  test(`two held work models ${fixed ? 'stop at the fixed order' : 'give way to the workspace order'}`, async t => {
    const h = await setup(t);
    h.pauseProjection();
    const task = seedFixtureTask(h.root, h.taskId, 'Build the change');
    const placement = await assignResponsible(h.root, task, 'claude');
    const project = new TaskRepository(h.root, h.store.connection).projectFor(task.id);
    const settings = readAgentsSettings(h.root);
    assert.ok(settings.ok);
    const rules = new ModelRules(h.store.connection, settings.config);
    const work = 'Build';
    h.store.write(() => rules.set(rules.commandEdits({ work, project, expectedVersion: 0 }), { caller: { kind: 'human' }, reason: 'Add work row' }));
    const workKey = rules.commandKey({ project, work });
    const stamp = { expectedVersion: 0, expectedActiveVersion: null, reason: 'Use two work models' };
    const workOrder: AiStackPrefix = [
      { agent: 'claude', values: { model: 'sonnet' } }, { agent: 'claude', values: { model: 'opus' } },
    ];
    if (fixed) workOrder.push('stop');
    const versions = h.store.write(() => rules.set([
      { ...stamp, key: modelRootKey(), content: { prefix: [{ agent: 'codex', values: { effort: 'low' } }, 'stop'],
        preferTo: [] } },
      { ...stamp, key: workKey, content: { prefix: workOrder, preferTo: [] } },
    ], { caller: { kind: 'human' } })).rows;

    const person = { kind: 'human' } as const;
    const admitted = await new TaskRequestService(h.root).request({
      task: task.id, work, opId: randomUUID(), body: JSON.stringify({ sessionLimit: true, output: 'Built the change' }),
      expectedTaskHash: currentTaskHash(h.root, task.id), expectedPlacementRevision: placement.revision,
    }, person, person);
    if (admitted.outcome.kind !== 'request_accepted') throw new Error('Task request must be accepted');
    const runId = admitted.outcome.request.runId;
    assert.equal(h.store.get(runId)?.launch.values.model, 'sonnet');
    holdAi(h, 'claude', { cause: 'model_limit', values: { model: 'sonnet' } });
    holdAi(h, 'claude', { cause: 'model_limit', values: { model: 'opus' } });
    const live = new ModelRules(h.store.connection, settings.config);
    const preview = live.preview({ project, key: workKey }, h.path);
    assert.deepEqual(preview.availability.candidates.slice(0, 2).map(row => [row.status, row.reason]), [
      ['held', 'model_limit'], ['held', 'model_limit'],
    ]);
    assert.ok(preview.availability.candidates[0]?.heldUntil);
    assert.equal(preview.workVersion, versions[1]?.activeVersion);
    assert.equal(preview.availability.first?.agent ?? null, fixed ? null : 'codex');
    assert.equal(preview.availability.first?.effective.effort ?? null, fixed ? null : 'low');
    assert.deepEqual(live.list({ project, work, available: true }, () => true, h.path).rows, []);

    const requestId = h.store.get(runId)!.requestId;
    const modelPick = () => h.store.connection.prepare('SELECT model_pick FROM requests WHERE id=?').get(requestId)?.model_pick;
    const before = modelPick();
    await h.tick();
    const importer = new RunEventImporter(h.store);
    const first = await until(() => {
      importer.pass([runId]);
      const run = h.store.get(runId);
      return run && ['failed', 'succeeded'].includes(run.state) ? run : undefined;
    }, 'the planned run finishes after the holds are recorded');
    if (!fixed) {
      assert.equal(first.state, 'succeeded');
      assert.equal(first.agent, 'codex');
      assert.equal(first.launch.values.effort, 'low');
    } else {
      assert.equal(first.state, 'failed');
      assert.equal(first.agent, 'claude');
      if (first.supersededBy) {
        const next = first.supersededBy;
        await h.tick();
        await until(() => {
          importer.pass([next]);
          return h.store.get(next)?.state === 'failed';
        }, 'the fixed order has exhausted its reserve');
      }
      assert.ok(h.store.read().filter(run => run.requestId === requestId).every(run => run.agent === 'claude'));
    }
    assert.equal(modelPick(), before);
  });
}

test('a coordinator turn keeps a held AI among its reserves, for a failure after its limit has passed', async t => {
  const h = await setup(t);
  writeFixtureAgentConfig(join(h.root, 'config.yaml'), { ...h.config, }, { coordinator: [{ agent: 'claude', values: {} }, { agent: 'codex', values: {} }, { agent: 'plain', values: {} }] }, { aliasDuplicateObjects: false });
  holdAi(h, 'codex');
  const settings = readAgentsSettings(h.root);
  assert.ok(settings.ok);
  const next = coordinatorLaunchFor(h.store.connection, settings.config, randomUUID());
  assert.equal(next.row?.agent, 'claude');
  assert.deepEqual(next.kind === 'unavailable' ? null : next.following.map(row => row.agent).slice(0, 2), ['codex', 'plain']);
});

for (const reserve of ['held too', 'free but its command is missing'] as const)
test(`a task on a held AI stays there when its reserve is ${reserve}`, async t => {
  const h = await setup(t);
  h.pauseProjection();
  for (const agent of Object.keys(h.config.agents)) if (reserve === 'held too' || agent !== 'codex') holdAi(h, agent);
  // A held reserve is not even prepared, which here would fail outright; a free one must be able to launch.
  const command = join(h.root, 'reserve');
  if (reserve === 'held too') symlinkSync(command, command);
  writeFixtureAgentConfig(join(h.root, 'config.yaml'), { ...h.config,
    agents: { ...h.config.agents, codex: { ...h.config.agents.codex, command } },
  }, { tasks: [{ agent: 'claude', values: {} }, { agent: 'codex', values: {} }] }, { aliasDuplicateObjects: false });
  const task = seedFixtureTask(h.root, h.taskId, 'Held work');
  const placement = await assignResponsible(h.root, task, 'claude');
  const person = { kind: 'human' } as const;
  const admitted = await new TaskRequestService(h.root).request({ task: task.id, opId: randomUUID(),
    body: JSON.stringify({ gate: h.gate('held') }),
    expectedTaskHash: currentTaskHash(h.root, task.id), expectedPlacementRevision: placement.revision }, person, person);
  if (admitted.outcome.kind !== 'request_accepted') throw new Error('Task request must be accepted');
  await h.tick();
  const started = h.store.get(admitted.outcome.request.runId)!;
  assert.equal(started.agent, 'claude');
  assert.equal(started.state, 'running');
  h.release('held');
});
