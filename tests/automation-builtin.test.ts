import { writeFixtureAgentConfig } from './helpers/model-rules-fixture.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { automationProgramPreviewResultSchema } from '@alpacawork/contract/automation-program';
import { uiLocales } from '@alpacawork/core/ui-language';
import { installBuiltins } from '@alpacawork/backend/test-dist/automations/builtin/install.js';
import { instructionLessonsWords } from '@alpacawork/backend/test-dist/automations/builtin/instruction-lessons/words.js';
import { bundleLifecycle, bundleVersion, createBundleAutomation, listBundleAutomations, prepareAutomationVersion,
  saveBundleAutomation, setBundleEditApproval } from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { systemChangeReason } from '@alpacawork/backend/test-dist/control/change-history-record.js';
import { bundleAutomationView } from '@alpacawork/backend/test-dist/automations/bundle-runs.js';
import { automationDisableNotices } from '@alpacawork/backend/test-dist/automations/push.js';
import { issueRunCredential } from '@alpacawork/backend/test-dist/control/credentials.js';
import { FileJournal } from '@alpacawork/backend/test-dist/control/file-journal.js';
import { createPersonSettings } from '@alpacawork/backend/test-dist/receiver/person-state.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { POLL_INTERVAL_MS } from '@alpacawork/backend/test-dist/poll-interval.js';
import { fixtureAgentSetting, installAgentStub } from './helpers/agent-stub.ts';
import { automationServerFixture } from './helpers/automation-fixture.ts';
import { commandFetch } from './helpers/command-fetch.ts';
import { taskFlow } from './task-flow.fixture.ts';
import { setScopedSettings } from './helpers/scoped-settings.ts';

const human = { kind: 'human' } as const;
const system = { kind: 'system' } as const;

test('bundled definition installs once globally using workspace default AI, upgrades legacy system versions, keeps off and edited copies, and does not duplicate on new projects', async t => {
  const cleanup: (() => void)[] = [];
  t.after(() => { for (const remove of cleanup.reverse()) remove(); });
  const flow = await taskFlow({ after: remove => cleanup.push(remove) });
  const originalEnvironment = { ...process.env };
  t.after(() => {
    for (const key of ['PATH', 'CLAUDE_CONFIG_DIR', 'XDG_STATE_HOME']) {
      const value = originalEnvironment[key];
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  process.env.CLAUDE_CONFIG_DIR = join(flow.root, 'claude-settings');
  process.env.XDG_STATE_HOME = join(flow.root, 'state');
  const stub = join(flow.root, 'agent-version.mjs');
  writeFileSync(stub, `if (process.argv[2] !== '--version') process.exit(1);
console.log('2.1.330');
`);
  process.env.PATH = installAgentStub(flow.root, 'alpacawork-agent', [process.execPath, stub]);
  process.env.PATH = installAgentStub(flow.root, 'claude', [process.execPath, stub]);
  const configure = (workerEnabled: boolean, claudeEnabled = false) => writeFixtureAgentConfig(join(flow.root, 'config.yaml'), {
    agents: {
      claude: { ...fixtureAgentSetting('claude'), enabled: claudeEnabled },
      worker: { ...fixtureAgentSetting('codex'), enabled: workerEnabled },
},
  }, { tasks: [{ agent: 'worker', values: { model: 'gpt-6.2-sol', effort: 'high' } }] });
  // Enable only the non-Claude worker agent to verify the built-in does not require Claude.
  configure(true, false);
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

  // Seed a legacy system built-in version using the old judge/worker Claude AI names and verify installBuiltins upgrades it in place.
  configure(true, true);
  const legacyFiles = [{ path: 'main.ts', source: `
    export const config = {
      on: { event: 'task.message', where: { by: 'human', type: 'instruction' } },
      limits: { perDay: 40, aiCallsPerDay: 40, tasksPerRun: 1, waitForPrevious: false },
      uses: { ai: { judge: { agent: 'claude', model: 'haiku', effort: 'low' }, worker: { agent: 'claude', model: 'opus', effort: 'low' } } },
    };
    /** Legacy condition. */
    export const condition = async () => ({ run: false, reason: 'legacy' });
    /** Legacy run. */
    export const run = async () => ({ summary: 'legacy' });
  ` }];
  setScopedSettings(flow.root, { 'automations.edit_approval': 'auto' });
  flow.store(store => store.write(() => {
    const db = store.connection, now = new Date();
    const reason = systemChangeReason('synthetic_legacy');
    const legacy = prepareAutomationVersion(flow.root, legacyFiles, now, false);
    const { automation } = createBundleAutomation(db, null, 'Legacy built-in', legacy, system, now.toISOString(), reason, undefined, 'instruction-lessons');
    bundleLifecycle(db, flow.root, automation, { kind: 'enabled' }, reason, system, now);
  }));
  // Disable Claude before upgrading to verify the upgraded built-in stays enabled with the non-Claude default AI.
  configure(true, false);
  const beforeUpgrade = findGlobal();
  assert.equal(beforeUpgrade.enabled, true);

  install();
  assert.equal(list().length, 4, 'Upgrades the existing global built-in without duplicating it');
  assert.deepEqual(list().filter(each => each.builtin !== 'instruction-lessons').map(each => each.enabled), [false, false, false],
    'The ready-made automations come turned off');
  const active = findGlobal();
  assert.equal(active.id, beforeUpgrade.id);
  assert.notEqual(active.latest, beforeUpgrade.latest);
  assert.equal(active.live, active.latest);
  assert.equal(active.project, null);
  assert.ok(active.enabled);
  assert.equal(active.builtin, 'instruction-lessons');
  assert.equal(version().config.uses?.ai, undefined);
  assert.deepEqual(version().aiUses, {
    named: {},
    default: [
      { use: 'run.agent.run', purpose: instructionLessonsWords.en.agentPurpose },
      { use: 'tasks.createAndRequest', purpose: instructionLessonsWords.en.taskPurpose },
    ],
  });
  assert.equal(version().savedBy.kind, 'system');
  const builtinReasons = () => flow.store(({ connection: db }) => db.prepare(`SELECT h.action,r.source,r.body
    FROM change_history h JOIN change_reasons r ON r.id=h.reason_id JOIN automations a ON a.external_id=h.target_id
    WHERE h.kind='automation' AND a.builtin='instruction-lessons' ORDER BY h.seq`).all().map(row => ({ ...row })));
  assert.deepEqual(builtinReasons().slice(-2), [
    { action: 'updated', source: 'system', body: 'builtin_update' },
    { action: 'activated', source: 'system', body: 'auto_apply_edit' },
  ]);
  install();
  assert.equal(findGlobal().hash, active.hash);

  // System updates follow UI display language (`language`) across all locales and ignore `ai.language`.
  const person = createPersonSettings(flow.root);
  await person.set('ai.language', 'ja-JP', person.get().revision);
  install();
  assert.equal(findGlobal().name, instructionLessonsWords.en.name, 'Changing ai.language does not change built-in display language');

  let previousLatest = active.latest;
  for (const locale of uiLocales.filter(item => item !== 'en')) {
    await person.set('language', locale, person.get().revision);
    install();
    const updated = findGlobal();
    assert.notEqual(updated.latest, previousLatest);
    assert.equal(updated.live, updated.latest);
    assert.equal(updated.name, instructionLessonsWords[locale].name);
    previousLatest = updated.latest;
  }
  await person.set('language', 'ja', person.get().revision);
  install();
  const localized = findGlobal();
  assert.equal(localized.name, instructionLessonsWords.ja.name);

  // Disabling all agents turns the built-in off with ai_unavailable.
  configure(false, false);
  install();
  const unavailable = findGlobal();
  assert.equal(unavailable.latest, localized.latest);
  assert.equal(unavailable.disabledReason, 'ai_unavailable');
  assert.equal(unavailable.enabled, false);
  assert.equal(version().config.uses?.ai, undefined);
  assert.deepEqual(builtinReasons().at(-1), { action: 'deactivated', source: 'system', body: 'ai_unavailable' });
  flow.store(({ connection: db }) => {
    assert.deepEqual(bundleAutomationView(db, flow.root, unavailable, new Date()).attention, []);
    assert.deepEqual(automationDisableNotices(db, 'en'), []);
    assert.throws(() => bundleLifecycle(db, flow.root, unavailable, { kind: 'enabled' }, 'Synthetic enable', human, new Date()),
      { reason: { kind: 'automation_builtin_ai_unavailable' } });
  });

  // A person can enable it again after restoring any enabled agent and can still turn it off.
  configure(true, false);
  flow.store(store => store.write(() => {
    const db = store.connection, now = new Date();
    const enabled = bundleLifecycle(db, flow.root, unavailable, { kind: 'enabled' }, 'Synthetic enable', human, now);
    assert.throws(() => bundleLifecycle(db, flow.root, enabled, { kind: 'deleted' }, 'Synthetic delete', human, now), /built-in automation/);
    bundleLifecycle(db, flow.root, enabled, { kind: 'disabled' }, 'Synthetic disable', human, now);
  }));
  await person.set('language', 'en', person.get().revision);
  install();
  assert.notEqual(findGlobal().latest, localized.latest);
  assert.equal(findGlobal().name, instructionLessonsWords.en.name);
  assert.equal(findGlobal().enabled, false, 'Disabled state is preserved across updates');

  // Re-enable, then edit as a user; subsequent reinstall does not overwrite user edits.
  flow.store(store => store.write(() => {
    const db = store.connection, now = new Date();
    bundleLifecycle(db, flow.root, findGlobal(), { kind: 'enabled' }, 'Synthetic enable', human, now);
    const original = version();
    const files = original.files.map(file => ({ ...file, source: file.source + '\n// A user edit.\n' }));
    saveBundleAutomation(db, flow.root, findGlobal(), prepareAutomationVersion(flow.root, files), human, now, 'Synthetic edit');
  }));
  const custom = findGlobal();
  await person.set('language', 'ja', person.get().revision);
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
    assert.equal(list().length, 4, 'Creating a new project does not duplicate the global built-ins');
  } finally { await server.close(); }
});

test('built-in installation enables on first install, while updates follow edit approval policy and preserve permission and disabled guards', async t => {
  const cleanup: (() => void)[] = [];
  t.after(() => { for (const remove of cleanup.reverse()) remove(); });
  const flow = await taskFlow({ after: remove => cleanup.push(remove) });
  const originalEnvironment = { ...process.env };
  t.after(() => {
    for (const key of ['PATH', 'CLAUDE_CONFIG_DIR', 'XDG_STATE_HOME']) {
      const value = originalEnvironment[key];
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  process.env.CLAUDE_CONFIG_DIR = join(flow.root, 'claude-settings');
  process.env.XDG_STATE_HOME = join(flow.root, 'state');
  const stub = join(flow.root, 'agent-version.mjs');
  writeFileSync(stub, `if (process.argv[2] !== '--version') process.exit(1);\nconsole.log('2.1.330');\n`);
  process.env.PATH = installAgentStub(flow.root, 'alpacawork-agent', [process.execPath, stub]);
  writeFixtureAgentConfig(join(flow.root, 'config.yaml'), {
    agents: { worker: { ...fixtureAgentSetting('codex'), enabled: true } },
  }, { tasks: [{ agent: 'worker', values: { model: 'gpt-6.2-sol', effort: 'high' } }] });

  const findGlobal = () => flow.store(store => listBundleAutomations(store.connection, null))
    .find(automation => automation.project === null && automation.builtin === 'instruction-lessons')!;
  const viewOf = () => flow.store(store => bundleAutomationView(store.connection, flow.root, findGlobal(), new Date()));
  const person = createPersonSettings(flow.root);

  // First installation enables immediately under the default global manual policy.
  installBuiltins(flow.root);
  const initial = findGlobal();
  assert.equal(initial.enabled, true);
  assert.equal(initial.live, initial.latest);
  assert.deepEqual(viewOf().editStatus, { state: 'applied', by: 'system' });

  // A change of language changes the words only, so it applies without asking.
  await person.set('language', 'ja', person.get().revision);
  installBuiltins(flow.root);
  const translated = findGlobal();
  assert.notEqual(translated.latest, initial.latest);
  assert.equal(translated.live, translated.latest);
  assert.equal(translated.name, instructionLessonsWords.ja.name);

  // What an older build left running, so the next install is an update of the program.
  let build = 0;
  const olderBuild = () => {
    const current = findGlobal();
    flow.store(store => store.write(() => {
      const db = store.connection, now = new Date(), reason = systemChangeReason('synthetic_update');
      const files = bundleVersion(db, current.uuid, current.latest).files
        .map(file => ({ ...file, source: `${file.source}\n// Older build ${++build}.\n` }));
      const { automation } = saveBundleAutomation(db, flow.root, current, prepareAutomationVersion(flow.root, files, now, false), system, now, reason);
      if (automation.live !== automation.latest) bundleLifecycle(db, flow.root, automation, { kind: 'enabled', approvedBy: 'auto' }, reason, system, now);
    }));
    return findGlobal();
  };

  // Under global default manual policy, a system update leaves the new version awaiting approval while live keeps running.
  const older = olderBuild();
  installBuiltins(flow.root);
  const manualPending = findGlobal();
  assert.equal(manualPending.enabled, true);
  assert.equal(manualPending.live, older.live);
  assert.notEqual(manualPending.latest, older.latest);
  assert.deepEqual(viewOf().editStatus, { state: 'awaiting', reason: 'manual' });
  // Repeated installBuiltins does not bypass manual approval for the pending version.
  installBuiltins(flow.root);
  assert.equal(findGlobal().hash, manualPending.hash);
  assert.equal(findGlobal().live, older.live);

  // Individual auto override applies subsequent system updates synchronously.
  flow.store(store => store.write(() => {
    setBundleEditApproval(store.connection, findGlobal(), 'auto', 'Synthetic override', human, new Date().toISOString());
  }));
  olderBuild();
  installBuiltins(flow.root);
  const individualAuto = findGlobal();
  assert.equal(individualAuto.live, individualAuto.latest);
  assert.deepEqual(viewOf().editStatus, { state: 'applied', by: 'auto' });

  // Individual manual override wins over global auto.
  setScopedSettings(flow.root, { 'automations.edit_approval': 'auto' });
  const olderStill = olderBuild();
  flow.store(store => store.write(() => {
    const db = store.connection;
    setBundleEditApproval(db, findGlobal(), 'manual', 'Synthetic override', human, new Date().toISOString());
  }));
  installBuiltins(flow.root);
  const individualManual = findGlobal();
  assert.equal(individualManual.live, olderStill.live);
  assert.notEqual(individualManual.latest, olderStill.latest);
  assert.deepEqual(viewOf().editStatus, { state: 'awaiting', reason: 'manual' });

  // Under global auto, adding coordinator permission stays awaiting approval even through the shared save owner.
  flow.store(store => store.write(() => {
    const db = store.connection;
    const now = new Date();
    const inherited = setBundleEditApproval(db, findGlobal(), null, 'Synthetic reset', human, now.toISOString());
    const enabled = bundleLifecycle(db, flow.root, inherited, { kind: 'enabled' }, 'Synthetic enable', human, now);
    const addedAccess = prepareAutomationVersion(flow.root, [{ path: 'main.ts', source: `
      export const config = {
        on: { event: 'task.message', where: { by: 'human', type: 'instruction' } },
        limits: { perDay: 40, aiCallsPerDay: 40, tasksPerRun: 1, waitForPrevious: false },
        uses: { coordinator: true },
      };
      /** Added coordinator permission. */
      export async function run() { return { summary: 'needs person' }; }
    ` }], now, false);
    saveBundleAutomation(db, flow.root, enabled, addedAccess, system, now, systemChangeReason('synthetic_update'));
  }));
  const permPending = findGlobal();
  assert.notEqual(permPending.latest, permPending.live);
  assert.deepEqual(viewOf().editStatus, { state: 'awaiting', reason: 'permission_change' });

  // Disabled built-in remains disabled across system updates even under global auto.
  flow.store(store => store.write(() => {
    const db = store.connection;
    const now = new Date();
    const restored = bundleLifecycle(db, flow.root, findGlobal(), { kind: 'restored', digest: individualManual.latest }, 'Synthetic restore', human, now);
    bundleLifecycle(db, flow.root, restored, { kind: 'disabled' }, 'Synthetic disable', human, now);
  }));
  await person.set('language', 'en', person.get().revision);
  installBuiltins(flow.root);
  const stopped = findGlobal();
  assert.equal(stopped.enabled, false);
  assert.equal(stopped.live, null);
  assert.equal(stopped.name, instructionLessonsWords.en.name);
});

async function a1Fixture(t: TestContext) {
  const writeWorkerConfig = (root: string, enabled = true) => {
    const codex = { ...fixtureAgentSetting('codex'), enabled };
    writeFixtureAgentConfig(join(root, 'config.yaml'), {
      agents: { worker: codex },
    }, { tasks: [{ agent: 'worker', values: { model: 'gpt-6.2-sol', effort: 'high' } }] });
  };
  const f = await automationServerFixture(t, {
    installBuiltinAutomations: true,
    stub: { a1RuleExtractor: true, includeCodex: true, logPrompts: false },
    writeConfig: root => writeWorkerConfig(root, true),
  });

  const a1 = f.store(store => listBundleAutomations(store.connection, null))
    .find(item => item.builtin === 'instruction-lessons')!;
  assert.ok(a1 && a1.enabled, 'A1 is installed and enabled without Claude');

  const setWorkerEnabled = (enabled: boolean) => writeWorkerConfig(f.root, enabled);

  const runInstruction = async (
    taskId: string,
    ref: string,
    description: string,
    options: { descriptionTruncated?: boolean; role?: 'user' | 'coordinator' } = {},
  ) => {
    const at = new Date().toISOString();
    const runNumber = await f.runNow(a1.id, {
      kind: 'task.message', ref, at, manual: true,
      task: { id: taskId, title: 'Sample task', state: 'doing', userRequested: true, origin: null },
      title: 'Instruction', description, descriptionTruncated: options.descriptionTruncated ?? false,
      by: 'human', type: 'instruction', role: options.role ?? 'user',
    });
    return f.finished(a1.id, runNumber);
  };

  const journal = new FileJournal(f.root);
  const readRules = () => f.store(store => journal.readAutomationFile(store.connection, f.project, a1.id, 'rules.json'));
  const proposalTasks = () => f.store(store => store.connection.prepare(
    `SELECT external_id, title, user_requested FROM tasks WHERE project_task_id=(SELECT id FROM tasks WHERE external_id=?) AND title=? ORDER BY rowid`,
  ).all(f.project, 'Propose project rules from repeated instructions')) as Array<{
    external_id: string; title: string; user_requested: number;
  }>;

  return { flow: f, server: f.server, a1, setWorkerEnabled, post: f.postAuto, runInstruction, readRules, proposalTasks };
}

test('instruction-lessons tallies rules in rules.json, keeps preview read-only, marks askedIn after task creation, and creates one review task at 3 counts', async t => {
  const { flow, a1, setWorkerEnabled, post, runInstruction, readRules, proposalTasks } = await a1Fixture(t);

  const tasks: string[] = [];
  for (let i = 1; i <= 6; i++) tasks.push(await flow.plan(`Instruction source ${i}`));

  // Short (< 30 chars) and truncated instructions are skipped in condition without calling AI.
  const shortRun = await runInstruction(tasks[0]!, 'short-1', 'Too short (< 30 chars)');
  assert.equal(shortRun.run.state, 'skipped');
  assert.equal(shortRun.run.operations.length, 0);

  const truncatedPreview = automationProgramPreviewResultSchema.parse(await post('preview', {
    automation: a1.id,
    run: false,
    syntheticEvent: {
      kind: 'task.message', ref: 'trunc-1', at: new Date().toISOString(), manual: true,
      task: { id: tasks[0]!, title: 'Sample task', state: 'doing', userRequested: true, origin: null },
      title: 'Instruction',
      description: 'Always follow this detailed project rule in every future task. RULE:Write code in English',
      descriptionTruncated: true,
      by: 'human', type: 'instruction', role: 'user',
    },
  }));
  assert.ok(truncatedPreview.preview);
  assert.equal(truncatedPreview.preview.ran, false);
  assert.equal(truncatedPreview.preview.condition?.run, false);
  assert.equal(truncatedPreview.preview.operations.length, 0);

  // Run 1 (coordinator role, 35 chars >= 30): count 1, saved to rules.json, no proposal task yet.
  const ruleInstruction = 'RULE:Write code and comments in EN!';
  assert.equal([...ruleInstruction].length, 35);
  const r1 = await runInstruction(tasks[0]!, 'msg-1', ruleInstruction, { role: 'coordinator' });
  assert.equal(r1.run.state, 'done');
  assert.equal(r1.run.summary, 'Counted 1 rule occurrence.');
  assert.equal(proposalTasks().length, 0);
  const after1 = readRules();
  assert.ok(after1.content !== null && after1.digest !== null);
  assert.deepEqual(JSON.parse(after1.content), [
    { rule: 'Write code and comments in EN!', count: 1, tasks: [tasks[0]], askedIn: null },
  ]);

  // Run 2: same known index returned twice in one reply still increments count by 1 -> count 2, no proposal task.
  const dupInstruction = 'DUP_RULE:Write code and comments in EN!';
  const r2 = await runInstruction(tasks[1]!, 'msg-2', dupInstruction);
  assert.equal(r2.run.state, 'done');
  assert.equal(r2.run.summary, 'Counted 1 rule occurrence.');
  assert.equal(proposalTasks().length, 0);
  const after2 = readRules();
  assert.deepEqual(JSON.parse(after2.content!), [
    { rule: 'Write code and comments in EN!', count: 2, tasks: [tasks[0], tasks[1]], askedIn: null },
  ]);

  // Preview on a 3rd occurrence simulates folder.put + tasks.createAndRequest + second folder.put without changing disk or creating tasks.
  const previewAt = new Date().toISOString();
  const previewResult = automationProgramPreviewResultSchema.parse(await post('preview', {
    automation: a1.id,
    run: true,
    syntheticEvent: {
      kind: 'task.message', ref: 'preview-3', at: previewAt, manual: true,
      task: { id: tasks[2]!, title: 'Sample task', state: 'doing', userRequested: true, origin: null },
      title: 'Instruction', description: ruleInstruction, descriptionTruncated: false,
      by: 'human', type: 'instruction', role: 'user',
    },
  }));
  assert.ok(previewResult.preview);
  assert.equal(previewResult.preview.ran, true);
  assert.equal(previewResult.preview.outcome.state, 'done');
  assert.deepEqual(
    previewResult.preview.operations.map(op => [op.name, op.replaced, op.outcome]),
    [
      ['folder.get', false, 'done'],
      ['agent.run', false, 'done'],
      ['folder.put', true, 'done'],
      ['tasks.createAndRequest', true, 'done'],
      ['folder.put', true, 'done'],
    ],
  );
  const afterPreview = readRules();
  assert.equal(afterPreview.digest, after2.digest, 'Preview must not modify rules.json on disk');
  assert.equal(afterPreview.content, after2.content);
  assert.equal(proposalTasks().length, 0, 'Preview must not create a real task');

  // If tasks.createAndRequest fails on the 3rd count, rules.json keeps count=3 and askedIn=null (mark is written only after task creation).
  const activeDir = join(flow.root, 'r3-active');
  const gate = join(flow.root, 'r3-gate');
  const r3Promise = runInstruction(
    tasks[2]!,
    'msg-3-fail',
    `${ruleInstruction}\nSTUB_PLAN:${JSON.stringify({ activeDir, gate })}`,
  );
  const deadline = Date.now() + 10_000;
  while (!(existsSync(activeDir) && readdirSync(activeDir).length > 0)) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for agent.run to start');
    await delay(20);
  }
  // Disable the default AI between agent.run and tasks.createAndRequest so rule counting succeeds while task creation fails.
  setWorkerEnabled(false);
  writeFileSync(gate, 'go');
  const r3Fail = await r3Promise;
  assert.equal(r3Fail.run.state, 'failed');
  assert.equal(proposalTasks().length, 0);
  const after3Fail = readRules();
  assert.deepEqual(JSON.parse(after3Fail.content!), [
    { rule: 'Write code and comments in EN!', count: 3, tasks: [tasks[0], tasks[1], tasks[2]], askedIn: null },
  ]);

  // Re-enable the default AI and run again: creates the review task and records askedIn after creation.
  setWorkerEnabled(true);
  const r4 = await runInstruction(tasks[3]!, 'msg-4', ruleInstruction);
  assert.equal(r4.run.state, 'done');
  assert.equal(r4.run.delivery, 'task', 'The proposal task awaiting review tells the person, not the run');
  const created = proposalTasks();
  assert.equal(created.length, 1);
  assert.equal(created[0]!.user_requested, 1, 'Proposal task must use awaitReview: true');
  assert.equal(r4.run.summary, `Created proposal task ${created[0]!.external_id}.`);
  const after4 = readRules();
  assert.deepEqual(JSON.parse(after4.content!), [
    {
      rule: 'Write code and comments in EN!',
      count: 4,
      tasks: [tasks[0], tasks[1], tasks[2], tasks[3]],
      askedIn: created[0]!.external_id,
    },
  ]);

  // Runs 5 and 6 keep counting and cap tasks to the 5 most recent IDs without creating duplicate tasks.
  const r5 = await runInstruction(tasks[4]!, 'msg-5', ruleInstruction);
  assert.equal(r5.run.state, 'done');
  assert.equal(r5.run.delivery, null);
  assert.equal(proposalTasks().length, 1);

  const r6 = await runInstruction(tasks[5]!, 'msg-6', ruleInstruction);
  assert.equal(r6.run.state, 'done');
  assert.equal(proposalTasks().length, 1);
  const after6 = readRules();
  assert.deepEqual(JSON.parse(after6.content!), [
    {
      rule: 'Write code and comments in EN!',
      count: 6,
      tasks: [tasks[1], tasks[2], tasks[3], tasks[4], tasks[5]],
      askedIn: created[0]!.external_id,
    },
  ]);
});

test('instruction-lessons moves counted rules to the end, drops oldest entries from the front near 64 KiB, and clips long rule replies to 240 chars', async t => {
  const { flow, a1, runInstruction, readRules, proposalTasks } = await a1Fixture(t);
  const sourceTask = await flow.plan('Instruction near file limit');
  const longRuleTask = await flow.plan('Instruction with long rule reply');

  const oldestAskedRule = 'Oldest asked rule at index 0 is evicted from the front when full';
  const targetRule = 'Counted rule near front moves to the end and survives eviction';
  const filler = 'x'.repeat(160);
  // Place targetRule near the front (index 1) right behind an older asked rule so only moving it to the end preserves it.
  const initialRules: Array<{ rule: string; count: number; tasks: string[]; askedIn: string | null }> = [
    { rule: oldestAskedRule, count: 3, tasks: ['T10', 'T11', 'T12'], askedIn: 'T999' },
    { rule: targetRule, count: 2, tasks: ['T20', 'T21'], askedIn: null },
  ];
  // Fill rules.json to ~65 KiB (just under the 64 KiB limit so an untrimmed write would hit `limit`).
  let fillerIndex = 0;
  while (new TextEncoder().encode(JSON.stringify(initialRules, null, 2)).length < 65_000) {
    initialRules.push({
      rule: `Filler rule #${String(fillerIndex).padStart(3, '0')} ${filler}`,
      count: 1,
      tasks: ['T1'],
      askedIn: null,
    });
    fillerIndex += 1;
  }
  const initialText = JSON.stringify(initialRules, null, 2);
  const initialBytes = new TextEncoder().encode(initialText).length;
  assert.ok(initialBytes > 64_500 && initialBytes < 65_536, `expected seed between 64,500 and 65,536 bytes, got ${initialBytes}`);

  const folderDir = join(flow.root, 'tasks', flow.project, 'automations', a1.id);
  mkdirSync(folderDir, { recursive: true });
  writeFileSync(join(folderDir, 'rules.json'), initialText);

  const run = await runInstruction(sourceTask, 'near-limit-1', `Please follow this rule: RULE:${targetRule}`);
  assert.equal(run.run.state, 'done', JSON.stringify(run.run));
  assert.equal(run.run.delivery, 'task');

  const created = proposalTasks();
  assert.equal(created.length, 1);

  const after = readRules();
  assert.ok(after.content !== null);
  const afterBytes = new TextEncoder().encode(after.content).length;
  assert.ok(afterBytes <= 60_000, `expected rules.json <= 60,000 bytes after trimming, got ${afterBytes}`);

  const saved = JSON.parse(after.content) as Array<{ rule: string; count: number; tasks: string[]; askedIn: string | null }>;
  assert.ok(!saved.some(r => r.rule === oldestAskedRule),
    'Oldest entry at index 0 must be evicted from the front regardless of askedIn');
  const last = saved.at(-1);
  assert.ok(last && last.rule === targetRule && last.count === 3 && last.askedIn === created[0]!.external_id,
    'Counted rule must move to the end, survive eviction, and record askedIn after the second folder.put');

  // An AI reply longer than 240 chars is clipped in code instead of failing schema validation.
  const longRule = 'L'.repeat(280);
  const longRun = await runInstruction(longRuleTask, 'long-rule-1', `Always obey this rule: RULE:${longRule}`);
  assert.equal(longRun.run.state, 'done', JSON.stringify(longRun.run));
  const afterLong = JSON.parse(readRules().content!) as Array<{ rule: string; count: number }>;
  const clipped = afterLong.at(-1);
  assert.equal(clipped?.rule, 'L'.repeat(240));
  assert.equal(clipped?.count, 1);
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
