import type { AutomationConfig } from '@alpacawork/contract/automation-program';
import { bundleNowRead } from '@alpacawork/backend/test-dist/automations/bundle-runtime.js';
import { passOf, passSteps } from '@alpacawork/backend/test-dist/automations/passes.js';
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
  const pass = passOf(db, ref);
  return pass && { ...pass, steps: passSteps(db, pass.id) };
});
/** The prompt the fake AI was given for a request. */
export const given = (f: Flow, from = 0) => eventually(() => f.prompts.slice(from), prompts => prompts.length > 0).then(prompts => prompts[0]!);
