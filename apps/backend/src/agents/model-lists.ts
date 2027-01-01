import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, readFile, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { AGENT_ADAPTERS, type BuiltinAdapterId } from '@alpacawork/contract/agent-adapters';
import { followsModelList, settingAdapter, type AgentSetting } from '@alpacawork/contract/agent-settings';
import { agentModelListSchema, listedModelSchema, modelListFor, type AgentModelList,
  type AgentModelLists, type ListedModel } from '@alpacawork/contract';
import { META_DIRECTORY } from '@alpacawork/raw';
import { hasCode, platform } from '@alpacawork/core';
import { agentEnvironment } from '../runs/env.js';
import { writeCatalogCache } from './catalog-cache.js';
import { refreshVercelPricing } from './vercel-pricing.js';
import { probe, signInStatus, type InspectionEnvironment } from './probe.js';

const cachePath = (root: string) => join(root, META_DIRECTORY, 'agent-cli-model-lists.json');
const DISCOVERY_TIMEOUT_MS = 12_000;
const discoveredModels = listedModelSchema.array().min(1);
const diskListSchema = z.record(z.string(), agentModelListSchema.extend({
  models: discoveredModels, fetchedAt: z.iso.datetime(),
}));
type ModelListSource = {
  key: string;
  adapter: BuiltinAdapterId;
  explicitCommand: string | undefined;
  environment: InspectionEnvironment;
  variables: readonly (readonly [string, string])[];
  names: readonly string[];
};
type ModelListResult = {
  status: NonNullable<AgentModelList['status']>;
  acquired?: Pick<AgentModelList, 'models' | 'recommendedModel'> & { fetchedAt: string };
};
type Trial = { number: number; keys: Set<string>; done: Promise<void> };
type ModelListState = {
  environment: InspectionEnvironment;
  lists: AgentModelLists;
  attempts: Set<Trial>;
  trials: Map<string, Trial>;
  nextTrial: number;
  lastApplied: Map<string, number>;
  reading?: Promise<void>;
  writing?: Promise<void>;
  dirty: boolean;
  changed?: () => void;
  stop: AbortController;
};
const states = new Map<string, ModelListState>();
const defaultEnvironment = (root: string) => ({ cwd: root, env: process.env });
const sourceDigest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function configuredSource(adapter: BuiltinAdapterId, setting: AgentSetting, environment: InspectionEnvironment): ModelListSource {
  const names = modelListEnvironmentNames(adapter, setting);
  const command = setting.command ?? AGENT_ADAPTERS[adapter].command ?? undefined;
  // Not the PATH: it grows while the server runs (current-path.ts), and the lists already read stay true.
  const variables = Object.entries(agentEnvironment(environment.env, platform.commands.path(environment.env), undefined, names))
    .filter(([name]) => name !== 'PATH').sort(([left], [right]) => left.localeCompare(right));
  const key = sourceDigest([adapter, command, environment.cwd, variables]);
  return { key, adapter, explicitCommand: setting.command, environment, variables, names };
}

export function modelListSourceKey(adapter: BuiltinAdapterId, setting: AgentSetting, environment: InspectionEnvironment): string {
  return configuredSource(adapter, setting, environment).key;
}

async function resolveCommand(source: ModelListSource, signal: AbortSignal): Promise<string | undefined> {
  const { adapter, explicitCommand, environment } = source;
  const name = AGENT_ADAPTERS[adapter].command;
  if (name === null) return;
  const env = { ...platform.commands.childEnvironment(process.env), PATH: platform.commands.path(environment.env) };
  const paths = explicitCommand ? [explicitCommand] : platform.commands.executablePaths(name, env, environment.cwd);
  for (const path of paths) {
    if (signal.aborted) return;
    try {
      if (!(await stat(path)).isFile() || signal.aborted) continue;
      await access(path, constants.X_OK);
      if (!signal.aborted) return await realpath(path);
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].some(code => hasCode(error, code))) throw error;
    }
  }
}

function modelListState(root: string): ModelListState {
  let state = states.get(root);
  if (!state) {
    state = { environment: defaultEnvironment(root), lists: {}, attempts: new Set(), trials: new Map(), nextTrial: 0,
      lastApplied: new Map(), dirty: false, stop: new AbortController() };
    states.set(root, state);
  }
  return state;
}

function configuredSources(agents: Record<string, AgentSetting>, environment: InspectionEnvironment) {
  return Object.entries(agents).flatMap(([profile, setting]) => {
    const adapter = settingAdapter(profile, setting);
    return adapter && followsModelList(adapter, setting) ? [[profile, configuredSource(adapter, setting, environment)] as const] : [];
  });
}

export function initializeModelLists(root: string, environment = defaultEnvironment(root), changed?: () => void): Promise<void> {
  const state = modelListState(root);
  if (state.reading) return state.reading;
  state.environment = environment;
  state.changed = changed;
  state.reading = readFile(cachePath(root), 'utf8').then(contents => {
    state.lists = diskListSchema.parse(JSON.parse(contents));
  }).catch(error => {
    if (!hasCode(error, 'ENOENT')) console.error('Cannot read agent model lists', error);
  });
  return state.reading;
}

export async function releaseModelLists(root: string) {
  const state = states.get(root);
  if (!state) return;
  state.stop.abort();
  try {
    await Promise.allSettled([state.reading, ...[...state.attempts].map(trial => trial.done)]);
    await state.writing;
  } finally {
    states.delete(root);
  }
}

export const modelListSnapshot = (root: string) => modelListState(root).lists;

/** Project effective lists without probing executables or accessing the cache file. */
export function modelListsForAgents(root: string, agents: Record<string, AgentSetting>): AgentModelLists {
  const state = modelListState(root);
  return Object.fromEntries(configuredSources(agents, state.environment).flatMap(([profile, { key, adapter }]) => {
    const list = modelListFor(state.lists, key, adapter);
    return list ? [[profile, list]] : [];
  }));
}

type SourceList = { models: ListedModel[]; recommendedModel?: string | null };
const codexOutput = z.object({
  models: z.array(z.object({
    slug: z.string().min(1), visibility: z.string().min(1), default_reasoning_level: z.string().min(1).nullable(),
    supported_reasoning_levels: z.array(z.object({ effort: z.string().min(1).nullable() })),
    service_tiers: z.array(z.object({ id: z.string().min(1) })).optional(),
  })),
});
function parseCodex(text: string): SourceList {
  const { models } = codexOutput.parse(JSON.parse(text));
  return { models: models.filter(model => model.visibility === 'list').map(model => ({
    id: model.slug, aliases: [],
    options: {
      effort: { recommended: model.default_reasoning_level, values: model.supported_reasoning_levels.map(level => level.effort) },
      fast: { recommended: null, values: (model.service_tiers ?? []).flatMap(({ id }) =>
        id === 'priority' || id === 'fast' ? ['fast'] : id === 'ultrafast' ? [id] : []) },
    },
  })) };
}
function parseAgy(text: string): SourceList {
  const models = new Map<string, ListedModel>();
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [raw, label, extra] = line.split('\t');
    if (!raw || !label?.trim() || extra !== undefined || !/^[\w.-]+$/.test(raw))
      throw new Error('Invalid Antigravity model row');
    const effort = /-(low|medium|high|xhigh|minimal|max|ultra)$/.exec(raw);
    const id = effort ? raw.slice(0, effort.index) : raw;
    let model = models.get(id);
    if (!model) {
      model = { id, aliases: [], options: {} };
      models.set(id, model);
    }
    if (effort) {
      model.options.effort ??= { values: [], recommended: AGENT_ADAPTERS.agy.modelDiscovery!.recommendedEffort };
      model.options.effort.values.push(effort[1]!);
    }
  }
  return { models: [...models.values()] };
}
function parseGrok(text: string): SourceList {
  let recommendedModel: string | undefined;
  const models: ListedModel[] = [];
  const bundled = new Map(modelListFor({}, '', 'grok')!.models.map(model => [model.id, model.options]));
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trim() === 'Available models:' || /^You are logged in with [\w. -]+\.$/.test(line)) continue;
    const defaultLine = /^Default model: ([\w.-]+)\s*$/.exec(line);
    if (defaultLine) {
      recommendedModel = defaultLine[1];
      continue;
    }
    const row = /^ +[*-] ([\w.-]+)(?: \(default\))?\s*$/.exec(line);
    if (!row) throw new Error('Invalid Grok model row');
    const id = row[1]!;
    models.push({ id, aliases: [], options: bundled.get(id) ?? {} });
  }
  return { models, recommendedModel };
}

const claudeInitialize = z.object({
  response: z.object({
    request_id: z.literal('catalog'),
    response: z.object({
      models: z.array(z.object({
        value: z.string().min(1),
        resolvedModel: z.string().min(1).optional(),
        supportedEffortLevels: z.array(z.string().min(1)).optional(),
      })),
    }),
  }),
});
function parseClaude(text: string): SourceList {
  for (const line of text.trim().split(/\r?\n/)) {
    let parsed: unknown;
    try { parsed = JSON.parse(line); }
    catch { continue; }
    const response = claudeInitialize.safeParse(parsed);
    if (!response.success) continue;
    return { models: response.data.response.response.models.filter(model => model.value !== 'default').map(model => {
      const options: ListedModel['options'] = {};
      if (model.supportedEffortLevels?.length) options.effort = {
        values: model.supportedEffortLevels, recommended: AGENT_ADAPTERS.claude.modelDiscovery!.recommendedEffort,
      };
      const alias = model.resolvedModel;
      return { id: model.value, aliases: alias && alias !== model.value ? [alias] : [], options };
    }) };
  }
  return { models: [] };
}
const claudeInput = JSON.stringify({ type: 'control_request', request_id: 'catalog', request: { subtype: 'initialize' } }) + '\n';

const cli: Partial<Record<BuiltinAdapterId, { args: string[]; parse: (text: string) => SourceList; input?: string }>> = {
  claude: {
    args: ['--bare', '--strict-mcp-config', '--no-session-persistence', '--verbose', '-p', '--input-format', 'stream-json', '--output-format', 'stream-json'],
    input: claudeInput, parse: parseClaude,
  },
  codex: { args: ['debug', 'models'], parse: parseCodex },
  agy: { args: ['models'], parse: parseAgy },
  grok: { args: ['models'], parse: parseGrok },
};
const modelListEnvironmentNames = (adapter: BuiltinAdapterId, setting: AgentSetting) => {
  const descriptor = AGENT_ADAPTERS[adapter];
  return [...descriptor.fixedEnv, ...(setting.env ?? descriptor.defaultEnv)];
};
async function readCli(adapter: BuiltinAdapterId, invocation: NonNullable<typeof cli[BuiltinAdapterId]>, command: string, { environment, names }: ModelListSource, signal: AbortSignal) {
  const { auth } = AGENT_ADAPTERS[adapter];
  const ask = (args: readonly string[], input: string | null = null) =>
    probe([command, ...args], environment, names, signal, { input, limit: 4 * 1024 * 1024, captureStderr: true });
  const signIn = auth && await ask(auth.args);
  // A check that cannot tell leaves the answer to the list itself.
  if (signIn && signInStatus(auth, signIn) === 'signed_out') return { status: 'signed_out' } as const;
  // Grok tells its sign-in with its model list, so one answer gives both.
  const output = signIn && isDeepStrictEqual(auth.args, invocation.args) ? signIn : await ask(invocation.args, invocation.input);
  if (output.failed || output.status !== 0) return { status: 'unavailable' } as const;
  const list = invocation.parse(output.stdout);
  return discoveredModels.safeParse(list.models).success
    ? { status: 'ok', list } as const : { status: 'unavailable' } as const;
}
/** Stop waiting at the deadline even when the underlying operation cannot be cancelled. */
async function untilAbort<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T | undefined> {
  if (signal.aborted) return;
  let cancel!: () => void;
  const cancelled = new Promise<undefined>(resolve => { cancel = () => resolve(undefined); });
  signal.addEventListener('abort', cancel, { once: true });
  try { return await Promise.race([work(), cancelled]); }
  finally { signal.removeEventListener('abort', cancel); }
}

async function acquireModelList(source: ModelListSource, command: string | undefined, signal: AbortSignal): Promise<ModelListResult> {
  const { adapter } = source;
  const unavailable = { status: 'unavailable' } as const;
  const invocation = cli[adapter];
  if (!command || !invocation) return unavailable;
  try {
    const result = await readCli(adapter, invocation, command, source, signal);
    return { status: result.status, acquired: result.list && {
      ...result.list,
      recommendedModel: result.list.recommendedModel ?? modelListFor({}, '', adapter)!.recommendedModel,
      fetchedAt: new Date().toISOString(),
    } };
  } catch { return unavailable; }
}

function listContent(list: AgentModelList | undefined) {
  return list && JSON.stringify([list.models, list.recommendedModel, list.status]);
}
function diskLists(lists: AgentModelLists) {
  return Object.fromEntries(Object.entries(lists).filter(([, list]) => list.fetchedAt !== null));
}

function queueWrite(root: string, state: ModelListState) {
  state.dirty = true;
  state.writing ??= (async () => {
    while (state.dirty) {
      state.dirty = false;
      try { await writeCatalogCache(cachePath(root), diskLists(state.lists)); }
      catch (error) { console.error('Cannot write agent model lists', error); }
    }
    state.writing = undefined;
  })();
}

function applyTrial(root: string, state: ModelListState, trial: Trial, adapter: BuiltinAdapterId,
  { status, acquired }: ModelListResult, active: ReadonlySet<string>) {
  let lists = state.lists, changed = false, persist = false;
  for (const key of trial.keys) {
    if (!active.has(key) || trial.number <= (state.lastApplied.get(key) ?? 0)) continue;
    state.lastApplied.set(key, trial.number);

    const previous = state.lists[key];
    const list = acquired ? { ...acquired, status } : { ...modelListFor(state.lists, key, adapter)!, status };
    const contentChanged = listContent(previous) !== listContent(list);
    changed ||= contentChanged;
    persist ||= list.fetchedAt !== null && (acquired !== undefined || contentChanged);
    if (contentChanged || previous?.fetchedAt !== list.fetchedAt) {
      if (lists === state.lists) lists = { ...state.lists };
      lists[key] = list;
    }
  }
  state.lists = lists;
  if (persist) queueWrite(root, state);
  if (changed) state.changed?.();
}

function pruneInactive(root: string, state: ModelListState, active: ReadonlySet<string>) {
  const entries = Object.entries(state.lists);
  const keep = entries.filter(([key]) => active.has(key));
  for (const key of state.lastApplied.keys()) {
    if (!active.has(key) && ![...state.attempts].some(trial => trial.keys.has(key))) state.lastApplied.delete(key);
  }
  if (keep.length === entries.length) return;
  state.lists = Object.fromEntries(keep);
  queueWrite(root, state);
  state.changed?.();
}

function startOrJoinTrial(root: string, state: ModelListState, source: ModelListSource, currentAgents: () => Record<string, AgentSetting>) {
  const signal = AbortSignal.any([state.stop.signal, AbortSignal.timeout(DISCOVERY_TIMEOUT_MS)]);
  const trial: Trial = { number: ++state.nextTrial, keys: new Set([source.key]), done: Promise.resolve().then(async () => {
    const command = await untilAbort(signal, () => resolveCommand(source, signal));
    if (state.stop.signal.aborted) return;
    const identity = command
      ? sourceDigest([source.adapter, command, source.environment.cwd, source.variables])
      : `unavailable:${source.key}`;
    const running = state.trials.get(identity);
    if (running) {
      running.keys.add(source.key);
      return running.done;
    }
    state.trials.set(identity, trial);
    try {
      const result = await acquireModelList(source, command, signal);
      if (state.stop.signal.aborted) return;
      const active = new Set(configuredSources(currentAgents(), state.environment).map(([, target]) => target.key));
      applyTrial(root, state, trial, source.adapter, result, active);
    } finally { state.trials.delete(identity); }
  }).finally(() => { state.attempts.delete(trial); }) };
  state.attempts.add(trial);
  return trial.done;
}

/** Reads again the lists that could not be read last time, of the profiles a check has since found usable. */
export async function retryModelLists(root: string, agents: Record<string, AgentSetting>, usable: ReadonlySet<string>,
  currentAgents: () => Record<string, AgentSetting>): Promise<void> {
  const state = modelListState(root);
  const missed = configuredSources(agents, state.environment).flatMap(([profile, source]) => {
    const status = state.lists[source.key]?.status;
    return usable.has(profile) && (status === 'unavailable' || status === 'signed_out') ? [[source.key, source] as const] : [];
  });
  await Promise.all([...new Map(missed).values()].map(source => startOrJoinTrial(root, state, source, currentAgents)));
}

/** Each target commits as soon as its attempt settles, even after the caller's wait expires. */
export async function refreshModelLists(root: string, agents: Record<string, AgentSetting>,
  environment?: InspectionEnvironment, currentAgents = () => agents): Promise<AgentModelLists> {
  const state = modelListState(root);
  const deadline = AbortSignal.any([state.stop.signal, AbortSignal.timeout(DISCOVERY_TIMEOUT_MS)]);
  const completion = initializeModelLists(root, environment).then(async () => {
    if (state.stop.signal.aborted) return [];
    const targets = new Map(configuredSources(agents, state.environment).map(([, source]) => [source.key, source]));
    pruneInactive(root, state, new Set(targets.keys()));
    if (!targets.size) return [];
    const trials = [...targets.values()].map(target => startOrJoinTrial(root, state, target, currentAgents));
    void refreshVercelPricing(root);
    return Promise.allSettled(trials);
  });
  const results = await untilAbort(deadline, () => completion);
  const failed = results?.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
  return state.stop.signal.aborted ? {} : modelListsForAgents(root, currentAgents());
}
