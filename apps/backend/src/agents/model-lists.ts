import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { AGENT_ADAPTERS, type BuiltinAdapterId } from '@alpacawork/contract/agent-adapters';
import { followsModelList, settingAdapter, type AgentSetting } from '@alpacawork/contract/agent-settings';
import { agentModelListSchema, listedModelSchema, modelListFor, type AgentModelList,
  type AgentModelLists, type ListedModel } from '@alpacawork/contract';
import { META_DIRECTORY } from '@alpacawork/raw';
import { hasCode, platform } from '@alpacawork/core';
import { agentEnvironment } from '../runs/env.js';
import { probe, type InspectionEnvironment } from './probe.js';

const cachePath = (root: string) => join(root, META_DIRECTORY, 'agent-model-lists.json');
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
  sources: AgentModelList['sources'];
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
  const variables = Object.entries(agentEnvironment(environment.env, platform.commands.path(environment.env), undefined, names))
    .sort(([left], [right]) => left.localeCompare(right));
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

const discovery = z.object({
  family: z.string().min(1).optional(), release_date: z.string().optional(),
  reasoning_options: z.array(z.object({ type: z.string().min(1), values: z.array(z.string().min(1).nullable()) })).optional(),
  status: z.string().optional(),
});
type Remote = z.infer<typeof discovery>;
type SourceList = { models: ListedModel[]; recommendedModel?: string | null };
const remoteModel = (id: string, input: Remote, recommended: string | null, alias?: string): ListedModel => {
  const values = input.reasoning_options?.find(option => option.type === 'effort')?.values;
  return { id: alias ?? id, aliases: alias ? [id] : [],
    options: values?.length ? { effort: { values, recommended } } : {} };
};
function providerModels(adapter: BuiltinAdapterId, models: Record<string, Remote>): SourceList {
  const discovery = AGENT_ADAPTERS[adapter].modelDiscovery!;
  if (adapter !== 'claude') return { models: Object.entries(models).map(([id, model]) => remoteModel(id, model, discovery.recommendedEffort)) };
  const latest = new Map<string, [string, Remote]>();
  for (const [id, model] of Object.entries(models)) {
    if (!model.family?.startsWith('claude-') || model.status === 'deprecated') continue;
    const alias = model.family.slice('claude-'.length);
    const previous = latest.get(alias);
    if (!previous || (previous[1].release_date ?? '') < (model.release_date ?? '')) latest.set(alias, [id, model]);
  }
  return { models: [...latest].sort(([left], [right]) => left.localeCompare(right))
    .map(([alias, [id, model]]) => remoteModel(id, model, discovery.recommendedEffort, alias)) };
}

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
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trim() === 'Available models:') continue;
    const defaultLine = /^Default model: ([\w.-]+)\s*$/.exec(line);
    if (defaultLine) {
      recommendedModel = defaultLine[1];
      continue;
    }
    const row = /^ +[*-] ([\w.-]+)(?: \(default\))?\s*$/.exec(line);
    if (!row) throw new Error('Invalid Grok model row');
    models.push({ id: row[1]!, aliases: [], options: {} });
  }
  return { models, recommendedModel };
}

const cli = {
  codex: { args: ['debug', 'models'], parse: parseCodex },
  agy: { args: ['models'], parse: parseAgy },
  grok: { args: ['models'], parse: parseGrok },
} satisfies Partial<Record<BuiltinAdapterId, { args: string[]; parse: (text: string) => SourceList }>>;
const signedOut = /not (?:authenticated|logged in|signed in)|sign[- ]in required|login required/i;
const modelListEnvironmentNames = (adapter: BuiltinAdapterId, setting: AgentSetting) => {
  const descriptor = AGENT_ADAPTERS[adapter];
  return [...descriptor.fixedEnv, ...(setting.env ?? descriptor.defaultEnv)];
};
async function readCli(adapter: keyof typeof cli, command: string, { environment, names }: ModelListSource, signal: AbortSignal) {
  const descriptor = AGENT_ADAPTERS[adapter];
  if (descriptor.auth) {
    const auth = await probe([command, ...descriptor.auth.args], environment, names, signal);
    if (!auth.failed && auth.status === descriptor.auth.signedOut) return { status: 'signed_out' } as const;
    if (auth.failed || auth.status !== descriptor.auth.ready) return { status: 'unavailable' } as const;
  }
  const output = await probe([command, ...cli[adapter].args], environment, names, signal, { limit: 4 * 1024 * 1024, captureStderr: true });
  if (signedOut.test(output.stdout) || signedOut.test(output.stderr ?? '')) return { status: 'signed_out' } as const;
  if (output.failed || output.status !== 0) return { status: 'unavailable' } as const;
  const list = cli[adapter].parse(output.stdout);
  return discoveredModels.safeParse(list.models).success
    ? { status: 'ok', list } as const : { status: 'unavailable' } as const;
}
function mergeSources(sources: SourceList[]): SourceList | undefined {
  const [primary, ...remaining] = sources;
  if (!primary) return;
  const supplemental = remaining.map(source => new Map(source.models.map(model => [model.id, model])));
  return { recommendedModel: primary.recommendedModel, models: primary.models.map(model => ({
    ...model, options: Object.assign({}, ...supplemental.slice().reverse().map(source => source.get(model.id)?.options), model.options),
  })) };
}
const providerModelsSchema = z.object({ models: z.record(z.string().min(1), discovery) });
const providerAdapters = Object.entries(AGENT_ADAPTERS).flatMap(([id, adapter]) =>
  adapter.modelDiscovery ? [[id as BuiltinAdapterId, adapter.modelDiscovery.provider] as const] : []);
type Providers = Partial<Record<BuiltinAdapterId, SourceList>>;
let remoteCache: { etag: string | null; providers: Providers } | undefined;
let remoteRequest: Promise<Providers | undefined> | undefined;
function fetchProviders(): Promise<Providers | undefined> {
  if (remoteRequest) return remoteRequest;
  remoteRequest = (async () => {
    try {
      const cached = remoteCache;
      const headers = cached?.etag ? { 'If-None-Match': cached.etag } : undefined;
      const response = await fetch('https://models.dev/api.json', { headers, signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS) });
      if (response.status === 304) return cached?.etag ? cached.providers : undefined;
      if (!response.ok) return;
      const raw = z.record(z.string(), z.unknown()).parse(await response.json());
      const providers = Object.fromEntries(providerAdapters.flatMap(([adapter, provider]) => {
        const result = providerModelsSchema.safeParse(raw[provider]);
        if (!result.success) return [];
        const list = providerModels(adapter, result.data.models);
        return discoveredModels.safeParse(list.models).success ? [[adapter, list]] : [];
      }));
      remoteCache = { etag: response.headers.get('etag'), providers };
      return providers;
    } catch { return undefined; }
  })().finally(() => { remoteRequest = undefined; });
  return remoteRequest;
}

/** Stop waiting at the deadline even when the underlying system call or shared download cannot be cancelled. */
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
  const descriptor = AGENT_ADAPTERS[adapter].modelDiscovery!;
  const sources: AgentModelList['sources'] = Object.fromEntries(descriptor.sources.map(name => [name, 'unavailable']));
  if (!command) return { sources };

  const found = await Promise.all(descriptor.sources.map(async name => {
    try {
      if (name === 'cli') {
        if (!Object.hasOwn(cli, adapter)) return;
        const result = await readCli(adapter as keyof typeof cli, command, source, signal);
        sources[name] = result.status;
        return result.list;
      }
      const list = (await untilAbort(signal, fetchProviders))?.[adapter];
      if (list) { sources[name] = 'ok'; return list; }
    } catch { /* An unreadable source leaves the last successful list usable. */ }
  }));
  const complete = found.filter(list => list !== undefined);
  const combined = complete.length === descriptor.sources.length ? mergeSources(complete) : undefined;
  const bundled = modelListFor({}, '', adapter)!;
  return { sources, acquired: combined && {
    models: combined.models, recommendedModel: combined.recommendedModel ?? bundled.recommendedModel,
    fetchedAt: new Date().toISOString(),
  } };
}

function listContent(list: AgentModelList | undefined) {
  return list && JSON.stringify([list.models, list.recommendedModel, list.sources]);
}
function diskLists(lists: AgentModelLists) {
  return Object.fromEntries(Object.entries(lists).filter(([, list]) => list.fetchedAt !== null));
}

async function writeModelLists(root: string, lists: AgentModelLists) {
  const path = cachePath(root), temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(diskLists(lists)), { flag: 'wx', mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

function queueWrite(root: string, state: ModelListState) {
  state.dirty = true;
  state.writing ??= (async () => {
    while (state.dirty) {
      state.dirty = false;
      try { await writeModelLists(root, state.lists); }
      catch (error) { console.error('Cannot write agent model lists', error); }
    }
    state.writing = undefined;
  })();
}

function applyTrial(root: string, state: ModelListState, trial: Trial, adapter: BuiltinAdapterId,
  { sources, acquired }: ModelListResult, active: ReadonlySet<string>) {
  let lists = state.lists, changed = false, persist = false;
  for (const key of trial.keys) {
    if (!active.has(key) || trial.number <= (state.lastApplied.get(key) ?? 0)) continue;
    state.lastApplied.set(key, trial.number);

    const previous = state.lists[key];
    const list = acquired ? { ...acquired, sources } : { ...modelListFor(state.lists, key, adapter)!, sources };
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

/** Each target commits as soon as its attempt settles, even after the caller's wait expires. */
export async function refreshModelLists(root: string, agents: Record<string, AgentSetting>,
  environment?: InspectionEnvironment, currentAgents = () => agents): Promise<AgentModelLists> {
  const state = modelListState(root);
  const deadline = AbortSignal.any([state.stop.signal, AbortSignal.timeout(DISCOVERY_TIMEOUT_MS)]);
  const completion = initializeModelLists(root, environment).then(async () => {
    if (state.stop.signal.aborted) return [];
    const targets = new Map(configuredSources(agents, state.environment).map(([, source]) => [source.key, source]));
    pruneInactive(root, state, new Set(targets.keys()));
    return Promise.allSettled([...targets.values()].map(target => startOrJoinTrial(root, state, target, currentAgents)));
  });
  const results = await untilAbort(deadline, () => completion);
  const failed = results?.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
  return state.stop.signal.aborted ? {} : modelListsForAgents(root, currentAgents());
}
