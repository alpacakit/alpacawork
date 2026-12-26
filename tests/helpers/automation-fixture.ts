import { writeFixtureAgentConfig } from './model-rules-fixture.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import {
  automationProgramRunReceiptSchema, automationProgramRunViewSchema, automationProgramRunsViewSchema,
  automationProgramSaveResultSchema, automationProgramViewResultSchema,
  type AutomationConfig, type ProgramAutomationEvent,
} from '@alpacawork/contract/automation-program';
import type { Caller } from '@alpacawork/contract/command-access';
import { BundleFolder } from '@alpacawork/backend/test-dist/automations/bundle-folder.js';
import {
  AlpacaworkError, type AutomationTimingOptions, type OperationCallOptions,
} from '@alpacawork/backend/test-dist/automations/bundle-ipc.js';
import type { BundleOperationContext, OperatorDependencies } from '@alpacawork/backend/test-dist/automations/bundle-operation-ledger.js';
import { createBundleOperator } from '@alpacawork/backend/test-dist/automations/bundle-operations.js';
import { enqueueBundleRun } from '@alpacawork/backend/test-dist/automations/bundle-runs.js';
import {
  bundleLifecycle, createBundleAutomation, prepareAutomationVersion, readBundleAutomation,
  type BundleAutomation,
} from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { systemChangeReason } from '@alpacawork/backend/test-dist/control/change-history-record.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { fixtureAgentSetting } from './agent-stub.ts';
import { installAutomationAiStub, type AutomationAiStubOptions } from './automation-ai-stub.ts';
import { createPersonSettings } from '@alpacawork/backend/test-dist/receiver/person-state.js';
import { commandFetch } from './command-fetch.ts';
import { taskFlow } from '../task-flow.fixture.ts';

export const DEFAULT_SCHEDULE_TRIGGER = { event: 'schedule', where: { cron: '0 3 1 1 *' } } as const;

export async function waitFor<T>(
  read: () => T | undefined | Promise<T | undefined>,
  description: string,
  timeoutMs = 15_000,
): Promise<T> {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (performance.now() >= deadline) assert.fail(`Timed out waiting for ${description}`);
    await delay(30);
  }
}

export function scheduleEvent(ref = 'run'): ProgramAutomationEvent {
  const at = new Date().toISOString();
  return { kind: 'schedule', ref, at, manual: true, scheduledAt: at };
}

export function taskEvent(taskId: string): ProgramAutomationEvent {
  const at = new Date().toISOString();
  return {
    kind: 'task',
    ref: randomUUID(),
    at,
    manual: false,
    action: 'done',
    change: { from: 'doing', to: 'done' },
    by: { kind: 'user' },
    task: { id: taskId, title: 'Trigger task', state: 'done', userRequested: false, origin: null, projectId: 'P1', parentId: null },
    title: 'Done',
    description: 'Finished',
    descriptionTruncated: false,
  };
}

export async function expectAlpacaworkError(work: () => Promise<unknown>, code: string, reason?: string) {
  let caught: unknown;
  try {
    await work();
  } catch (error) {
    caught = error;
  }
  if (!(caught instanceof AlpacaworkError)) {
    throw new assert.AssertionError({ message: `Expected AlpacaworkError(${code}), got ${String(caught)}` });
  }
  const error = caught as { code: string; message: string; detail: unknown };
  assert.equal(error.code, code, `Expected code ${code}, got ${error.code}: ${error.message}`);
  if (reason !== undefined) {
    assert.deepEqual(error.detail, { reason });
  }
  return error;
}

export function unlockAutomationCache(root: string): void {
  const cache = join(root, '.automations');
  if (!existsSync(cache)) return;
  for (const entry of readdirSync(cache, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) chmodSync(join(entry.parentPath, entry.name), 0o700);
  }
}

export type AutomationServerFixtureOptions = {
  automationTiming?: AutomationTimingOptions;
  installBuiltinAutomations?: boolean;
  mcp?: boolean;
  stub?: AutomationAiStubOptions;
  /** Override the initial `config.yaml` written before starting the server. */
  writeConfig?: (root: string) => void;
};

/**
 * Starts an isolated backend server with an automation AI stub, clean environment isolation,
 * and shared helpers for creating/enabling/running/polling bundle automations.
 */
export async function automationServerFixture(
  t: TestContext,
  options: AutomationServerFixtureOptions = {},
) {
  const savedEnv = new Map(['PATH', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'CLAUDE_CONFIG_DIR', 'ALPACAWORK_MANAGED_RELEASES']
    .map(key => [key, process.env[key]]));
  const cleanups: (() => void)[] = [];
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  let closed = false;
  const flow = await taskFlow({ after: fn => cleanups.push(fn) });

  const closeServer = async () => {
    if (closed) return;
    closed = true;
    try { await server?.close(); }
    finally { unlockAutomationCache(flow.root); }
  };

  t.after(async () => {
    try { await closeServer(); }
    finally {
      try {
        for (const clean of cleanups.reverse()) clean();
      } finally {
        for (const [key, value] of savedEnv) {
          if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
      }
    }
  });

  process.env.XDG_CONFIG_HOME = join(flow.root, 'config');
  process.env.XDG_STATE_HOME = join(flow.root, 'state');
  process.env.CLAUDE_CONFIG_DIR = join(flow.root, 'claude-settings');
  delete process.env.ALPACAWORK_MANAGED_RELEASES;

  const stub = installAutomationAiStub(flow.root, {
    reply: 'Default stub reply',
    logPrompts: true,
    includeCodex: true,
    ...options.stub,
  });
  process.env.PATH = stub.path;

  if (options.writeConfig) {
    options.writeConfig(flow.root);
  } else {
    writeFixtureAgentConfig(join(flow.root, 'config.yaml'), {
      agents: {
        claude: fixtureAgentSetting('claude'),
        codex: fixtureAgentSetting('codex'),
},
    }, { tasks: [{ agent: 'claude', values: { model: 'haiku', effort: 'low' } }] });
  }

  server = await startServer(flow.root, 0, {
    hostSource: { supported: false, platform: 'test' },
    ...(options.installBuiltinAutomations !== undefined
      ? { installBuiltinAutomations: options.installBuiltinAutomations } : {}),
    ...(options.automationTiming ? { automationTiming: options.automationTiming } : {}),
    ...(options.mcp ? { mcp: true } : {}),
  });

  const apiUrl = (path: string, query: Record<string, string> = {}) => {
    const target = new URL(`/api/commands/${path}`, server!.url);
    target.search = new URLSearchParams(query).toString();
    return target;
  };
  const autoUrl = (command: string, query: Record<string, string> = {}) => apiUrl(`automation/${command}`, query);

  const postRaw = (path: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    commandFetch(apiUrl(path), {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  const parseJson = async (response: Promise<Response> | Response, label?: string) => {
    const result = await response;
    const text = await result.text();
    assert.equal(result.status, 200, label ? `${label} failed (${result.status}): ${text}` : text);
    return JSON.parse(text);
  };

  const apiGet = (path: string, query: Record<string, string> = {}) =>
    parseJson(commandFetch(apiUrl(path, query)), path);
  const apiPost = (path: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    parseJson(postRaw(path, body, headers), path);

  const getAuto = (command: string, query: Record<string, string> = {}) => apiGet(`automation/${command}`, query);
  const postAuto = (command: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    apiPost(`automation/${command}`, body, headers);
  const postAutoRaw = (command: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    postRaw(`automation/${command}`, body, headers);

  const getAutomation = (automation: string) =>
    getAuto('get', { automation }).then(automationProgramViewResultSchema.parse);
  const recentRuns = (automation: string) =>
    getAuto('run/list', { automation }).then(automationProgramRunsViewSchema.parse);
  const readRun = (automation: string, number: number) =>
    getAuto('run/get', { automation, number: String(number) }).then(automationProgramRunViewSchema.parse);

  const enable = async (name: string, config: AutomationConfig, body: string, under: string | null = flow.project) => {
    const created = automationProgramSaveResultSchema.parse(await postAuto('new', {
      ...(under === null ? {} : { under }),
      name,
      files: [{ path: 'main.ts', source: `export const config = ${JSON.stringify(config)};\n${body}` }],
      reason: 'Synthetic automation setup',
    }));
    const enabled = automationProgramViewResultSchema.parse(await postAuto('enable', {
      automation: created.automation.id,
      expectedHash: created.automation.hash,
      reason: 'Synthetic automation setup',
    }));
    assert.equal(enabled.automation.enabled, true);
    return created.automation.id;
  };

  const runNow = async (automation: string, eventOrRef: string | Record<string, unknown>) => {
    const syntheticEvent = typeof eventOrRef === 'string' ? scheduleEvent(eventOrRef) : eventOrRef;
    const receipt = automationProgramRunReceiptSchema.parse(await postAuto('run/now', {
      automation,
      syntheticEvent,
    }));
    return receipt.run.number;
  };

  const finished = (automation: string, number: number) => waitFor(async () => {
    const parsed = await readRun(automation, number);
    return parsed.run.finishedAt ? parsed : undefined;
  }, `automation ${automation} run ${number} to settle`);

  return {
    ...flow,
    server,
    stub,
    get aiCalls() { return stub.readPrompts(); },
    close: closeServer,
    apiUrl,
    autoUrl,
    parseJson,
    apiGet,
    apiPost,
    postRaw,
    getAuto,
    postAuto,
    postAutoRaw,
    getAutomation,
    recentRuns,
    readRun,
    enable,
    runNow,
    finished,
    scheduleEvent,
  };
}

export type AutomationOperatorFixtureOptions = {
  /** Override initial `config.yaml` content. */
  writeConfig?: (root: string) => void;
};

/**
 * Lightweight in-process fixture for testing `createBundleOperator` directly without booting an HTTP server.
 */
export async function automationOperatorFixture(
  t: TestContext,
  options: AutomationOperatorFixtureOptions = {},
) {
  const flow = await taskFlow(t);
  const saveSettings: OperatorDependencies['saveSettings'] = choices => createPersonSettings(flow.root).save(choices, null);
  const signal = new AbortController().signal;

  if (options.writeConfig) {
    options.writeConfig(flow.root);
  } else {
    writeFixtureAgentConfig(join(flow.root, 'config.yaml'), {
      agents: {
        fake: (() => {
          const s = fixtureAgentSetting('claude');
          s.params = Object.fromEntries(Object.keys(s.params).map(key => [key, []]));
          return s;
        })(),
        claude: fixtureAgentSetting('claude'),
        codex: fixtureAgentSetting('codex'),
},
    }, { tasks: [{ agent: 'claude', values: { model: 'sonnet', effort: 'high' } }] }, undefined, { mode: 0o600 });
  }

  const createProject = async (title: string) =>
    (await flow.commands.create({ kind: 'project', parentId: flow.project, userRequested: null, tasks: [{ title }] })).tasks[0]!;

  const projectUuid = (projectId: string) =>
    flow.store(store => String(store.connection.prepare('SELECT id FROM tasks WHERE external_id=?').get(projectId)!.id));

  const createAutomation = (projectId: string | null, name: string, config: AutomationConfig) => {
    const prepared = prepareAutomationVersion(flow.root, [{
      path: 'main.ts',
      source: `export const config = ${JSON.stringify(config)};\n/** Run handler. */\nexport function run() { return { summary: 'ok' }; }\n`,
    }], new Date(), false);
    return flow.store(store => store.write(() => {
      const db = store.connection;
      const now = new Date();
      const reason = systemChangeReason('synthetic_setup');
      const draft = createBundleAutomation(db, projectId, name, prepared, { kind: 'system' }, now.toISOString(), reason).automation;
      return bundleLifecycle(db, flow.root, draft, { kind: 'enabled' }, reason, { kind: 'system' }, now);
    }));
  };

  const openRun = (
    automation: BundleAutomation,
    config: AutomationConfig,
    runOptions: {
      event?: ProgramAutomationEvent;
      projectId?: string | null;
      trial?: boolean;
      permit?: BundleOperationContext['permit'];
      deps?: Partial<OperatorDependencies>;
    } = {},
  ) => {
    const event = runOptions.event ?? scheduleEvent();
    const now = new Date();
    const run = flow.store(store => store.write(() => {
      const db = store.connection;
      const fresh = readBundleAutomation(db, automation.id);
      const admitted = enqueueBundleRun(db, flow.root, fresh, fresh.latest, event, runOptions.trial ? 'trial' : 'live', now, null, null, event.manual ? { kind: 'user' } : null);
      db.prepare('UPDATE automation_runs SET started_at=?, phase_started_at=?, run_started_at=?, phase=? WHERE automation_id=? AND number=?')
        .run(now.toISOString(), now.toISOString(), now.toISOString(), 'run', fresh.uuid, admitted.number);
      return admitted;
    }));
    const scopeProject = automation.project ? { id: automation.project, uuid: projectUuid(automation.project) } : null;
    const effectiveProjectId = runOptions.projectId !== undefined ? runOptions.projectId : automation.project;
    const project = effectiveProjectId ? { id: effectiveProjectId, uuid: projectUuid(effectiveProjectId) } : null;
    const freshAutomation = flow.store(store => readBundleAutomation(store.connection, automation.id));
    const ctx: BundleOperationContext = {
      project,
      scopeProject,
      automation: freshAutomation,
      config: { ...config, timezone: 'UTC' },
      workspaceTimezone: 'UTC',
      event,
      target: { runNumber: run.number, revision: 1, digest: automation.latest, trial: Boolean(runOptions.trial) },
      folder: new BundleFolder(flow.root, project, scopeProject, freshAutomation, false),
      permit: runOptions.permit ?? (() => true),
    };
    const rawOperate = createBundleOperator(flow.root, ctx, { saveSettings, ...runOptions.deps });
    const operate = (
      name: Parameters<typeof rawOperate>[1],
      input: unknown,
      opSignal: AbortSignal = signal,
      callOptions?: OperationCallOptions,
    ) => rawOperate('run', name, input, opSignal, 0, callOptions);
    return { run, ctx, operate, rawOperate };
  };

  const openPreview = (
    automation: BundleAutomation | null,
    config: AutomationConfig,
    previewOptions: {
      event?: ProgramAutomationEvent;
      projectId?: string | null;
      scopeProjectId?: string | null;
      previewCaller?: Caller;
      deps?: Partial<OperatorDependencies>;
    } = {},
  ) => {
    const previewId = randomUUID();
    const projectId = previewOptions.projectId !== undefined ? previewOptions.projectId : (automation?.project ?? null);
    const scopeId = previewOptions.scopeProjectId !== undefined ? previewOptions.scopeProjectId : (automation?.project ?? null);
    const project = projectId ? { id: projectId, uuid: projectUuid(projectId) } : null;
    const scopeProject = scopeId ? { id: scopeId, uuid: projectUuid(scopeId) } : null;
    const ctx: BundleOperationContext = {
      project,
      scopeProject,
      automation,
      config: { ...config, timezone: 'UTC' },
      workspaceTimezone: 'UTC',
      event: previewOptions.event ?? scheduleEvent('preview'),
      target: { previewId, caller: previewOptions.previewCaller ?? { kind: 'human' } },
      folder: new BundleFolder(flow.root, project, scopeProject, automation, true),
      permit: () => true,
    };
    const rawOperate = createBundleOperator(flow.root, ctx, { saveSettings, ...previewOptions.deps });
    const operate = (
      name: Parameters<typeof rawOperate>[1],
      input: unknown,
      opSignal: AbortSignal = signal,
      callOptions?: OperationCallOptions,
    ) => rawOperate('run', name, input, opSignal, 0, callOptions);
    return { previewId, ctx, operate, rawOperate };
  };

  return { flow, createProject, projectUuid, createAutomation, openRun, openPreview, saveSettings };
}
