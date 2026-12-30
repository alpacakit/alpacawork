import assert from 'node:assert/strict';
import { closeSync, constants, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { randomUUID } from 'node:crypto';
import type { AutomationConfig } from '@alpacawork/contract/automation-program';
import { bundleNowRead } from '@alpacawork/backend/test-dist/automations/bundle-runtime.js';
import { passOf, passSteps } from '@alpacawork/backend/test-dist/automations/passes.js';
import { RUN_FILES, runFolder } from '@alpacawork/contract/run';
import { tryLock } from '@alpacawork/core';
import { issueRunCredential } from '@alpacawork/backend/test-dist/control/credentials.js';
import { bundle, eventually, type automationFlow } from './automation-flow.fixture.ts';

/** Changes a request before an AI gets it. */
export const before = (where: object, limits: object = {}): AutomationConfig =>
  ({ on: { before: 'request', where }, timezone: 'UTC', limits: { perDay: 50, ...limits } }) as AutomationConfig;
type Flow = Awaited<ReturnType<typeof automationFlow>>;

export async function add(f: Flow, name: string, config: AutomationConfig, source: string) {
  const draft = await f.create(name, bundle(config, source.replace('export const run', '/** Changes the words. */\nexport const run')));
  return f.enable(draft);
}
export const append = (words: string) => `export const run = async event => event.value + ${JSON.stringify(words)};`;
export const requestOf = (f: Flow, runId: string) => f.store(runs => runs.get(runId)!.requestId!);
export const passFor = (f: Flow, ref: string) => bundleNowRead(f.root, db => {
  const pass = passOf(db, 'record', ref) ?? passOf(db, 'delivery', ref) ?? passOf(db, 'reply', ref);
  return pass && { ...pass, steps: passSteps(db, pass.id) };
});
/** The prompt the fake AI was given for a request. */
export const given = (f: Flow, from = 0) => eventually(() => f.prompts.slice(from), prompts => prompts.length > 0).then(prompts => prompts[0]!);

/** Changes what a command records. */
export const recorded = (kind: string, where: object, limits: object = {}): AutomationConfig =>
  ({ on: { before: kind, where }, timezone: 'UTC', limits: { perDay: 50, ...limits } }) as AutomationConfig;
/** Sends a command as a Run does, or as the user without one. */
export function sender(f: Flow, runId?: string, headers: Record<string, string> = {}) {
  const run: Record<string, string> = runId === undefined ? {} : { authorization: `Alpacawork-Run ${runId}:${issueRunCredential(f.root, runId)}` };
  return async (command: string, input: object, opId: string = randomUUID()) => {
    const response = await fetch(new URL(`/api/commands/${command}`, f.url), { method: 'POST', body: JSON.stringify(input),
      headers: { 'content-type': 'application/json', 'x-alpacawork-op-id': opId, ...run, ...headers } });
    return { opId, status: response.status, body: await response.json() as { error?: { code: string; message: string; reason?: { kind: string } } } };
  };
}
export const recordOf = async (f: Flow, task: string, id: string) => (await f.get(task)).meta.log.find(entry => entry.id === id);
/** A Run at work, whose manager the server finds alive until the test ends. */
export async function working(t: TestContext, f: Flow, title: string, options?: Parameters<Flow['task']>[1]) {
  const seat = await f.requestWork(await f.task(title, options)), folder = runFolder(f.root, seat.runId);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const lock = openSync(join(folder, RUN_FILES.managerLock), constants.O_RDWR | constants.O_CREAT, 0o600);
  assert.equal(tryLock(lock), true);
  t.after(() => closeSync(lock));
  f.start(seat);
  return seat;
}
