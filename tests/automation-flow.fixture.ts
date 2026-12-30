import assert from 'node:assert/strict';
import { chmodSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { stringify } from 'yaml';
import { automationProgramRunReceiptSchema, automationProgramRunsViewSchema, automationProgramViewSchema, type AutomationBundle,
  type AutomationConfig, type AutomationProgramView } from '@alpacawork/contract/automation-program';
import { readBundleAutomation } from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { bundleNowRead } from '@alpacawork/backend/test-dist/automations/bundle-runtime.js';
import { taskEventTail } from '@alpacawork/backend/test-dist/control/task-history.js';
import { startServer, type ServerOptions } from '@alpacawork/backend/test-dist/receiver/server.js';
import { fixtureAgentSetting } from './helpers/agent-stub.ts';
import { installAutomationAiStub } from './helpers/automation-ai-stub.ts';
import { commandFetch } from './helpers/command-fetch.ts';
import { taskFlow } from './task-flow.fixture.ts';

/** A server with automations on a synthetic workspace, driven through its commands. */
export const bundle = (config: AutomationConfig, source: string): AutomationBundle => [{
  path: 'main.ts', source: `export const config = ${JSON.stringify(config)};\n${source}`,
}];

export async function eventually<T>(read: () => T | Promise<T>, ready: (value: T) => boolean): Promise<T> {
  const deadline = performance.now() + 8_000;
  for (;;) {
    const value = await read();
    if (ready(value)) return value;
    if (performance.now() >= deadline) assert.fail(`Expected the automation to progress. Last value: ${JSON.stringify(value)}`);
    await delay(25);
  }
}

export async function automationFlow(t: TestContext, ai = false, options?: Partial<Pick<ServerOptions, 'verifyAutomationHttp'>>) {
  const environment = new Map(['PATH', 'CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'ALPACAWORK_MANAGED_RELEASES']
    .map(name => [name, process.env[name]]));
  const cleanups: (() => void)[] = [];
  let cache: string | undefined;
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  t.after(async () => {
    try { await server?.close(); }
    finally {
      try {
        // Materialized bundle directories are intentionally read-only while serving.
        if (cache && existsSync(cache)) {
          for (const entry of readdirSync(cache, { recursive: true, withFileTypes: true })) {
            if (entry.isDirectory()) chmodSync(join(entry.parentPath, entry.name), 0o700);
          }
        }
        for (const clean of cleanups.reverse()) clean();
      } finally {
        for (const [name, value] of environment) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
      }
    }
  });
  const flow = await taskFlow({ after: clean => cleanups.push(clean) });
  cache = join(flow.root, '.automations');
  process.env.XDG_CONFIG_HOME = join(flow.root, 'config');
  process.env.XDG_STATE_HOME = join(flow.root, 'state');
  process.env.CLAUDE_CONFIG_DIR = join(flow.root, 'claude-settings');
  delete process.env.ALPACAWORK_MANAGED_RELEASES;
  const stub = installAutomationAiStub(flow.root, { reply: 'Yes', logPrompts: true });
  process.env.PATH = stub.path;
  if (ai) {
    const fake = fixtureAgentSetting('claude');
    fake.params = Object.fromEntries(Object.keys(fake.params).map(key => [key, []]));
    writeFileSync(join(flow.root, 'config.yaml'), stringify({ agents: { fake, review: fixtureAgentSetting('claude') } }));
  }
  async function start() {
    server = await startServer(flow.root, 0, { hostSource: { supported: false, platform: 'test' }, ...(options?.verifyAutomationHttp ? { verifyAutomationHttp: options.verifyAutomationHttp } : {}) });
  }
  await start();
  function sendRaw(command: string, body: string | undefined, query: Record<string, string> = {}): Promise<Response> {
    const url = new URL('/api/commands/automation/' + command, server!.url);
    url.search = new URLSearchParams(query).toString();
    return commandFetch(url, body && {
      method: 'POST', headers: { 'content-type': 'application/json' }, body,
    });
  }
  function send(command: string, input?: object, query: Record<string, string> = {}): Promise<Response> {
    return sendRaw(command, input && JSON.stringify(input), query);
  }
  async function request(command: string, input?: object, query?: Record<string, string>): Promise<unknown> {
    const response = await send(command, input, query);
    const body = await response.text();
    assert.equal(response.status, 200, body);
    return JSON.parse(body);
  }
  async function edit(command: string, input: object) {
    const result = await request(command, input);
    assert.ok(result && typeof result === 'object' && 'automation' in result);
    return automationProgramViewSchema.parse(result.automation);
  }
  const create = (name: string, files: AutomationBundle) => edit('new', { name, under: flow.project, files, reason: 'Synthetic setup' });
  const enable = (draft: AutomationProgramView) =>
    edit('enable', { automation: draft.id, expectedHash: draft.hash, reason: 'Synthetic setup' });
  const save = (draft: AutomationProgramView, files: AutomationBundle) =>
    edit('save', { automation: draft.id, expectedHash: draft.hash, files, reason: 'Synthetic setup' });
  const setApproval = (draft: AutomationProgramView, approval: 'inherit' | 'manual' | 'auto') =>
    edit('approval/set', { automation: draft.id, expectedHash: draft.hash, approval, reason: 'Synthetic approval' });
  const runs = async (automation: string) => automationProgramRunsViewSchema.parse(await request('run/list', undefined, { automation })).runs;
  const runNow = async (automation: string) => automationProgramRunReceiptSchema.parse(await request('run/now', { automation })).run;
  async function complete(title: string) {
    const seat = await flow.work(await flow.task(title));
    await flow.report(seat, 'done');
    flow.end(seat);
    return seat.id;
  }
  async function waitForEvents(automation: string) {
    // Wait for the event consumer to commit before asserting that nothing launched.
    const tail = bundleNowRead(flow.root, taskEventTail);
    await eventually(() => bundleNowRead(flow.root, db => readBundleAutomation(db, automation).eventAfter),
      current => current !== null && current >= tail);
  }
  async function restart() {
    await server!.close();
    await start();
  }
  return { ...flow, requestWork: flow.request, get url() { return server!.url; }, send, sendRaw, request, create, enable, edit, save, setApproval, runs, runNow, complete, waitForEvents, restart, get prompts() { return stub.readPrompts(); } };
}
