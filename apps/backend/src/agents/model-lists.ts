import { createHash, randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { AGENT_ADAPTERS, type BuiltinAdapterId } from '@alpacawork/contract/agent-adapters';
import { followsModelList, settingAdapter, type AgentSetting } from '@alpacawork/contract/agent-settings';
import { agentModelListsSchema, modelListFor, retainModelList, type AgentModelList,
  type AgentModelLists, type ListedModel } from '@alpacawork/contract';
import { META_DIRECTORY } from '@alpacawork/raw';
import { ExecutableUnavailable, hasCode, platform, resolveExecutable } from '@alpacawork/core';
import { agentEnvironment } from '../runs/env.js';
import { probe, type InspectionEnvironment } from './probe.js';

const cachePath = (root: string) => join(root, META_DIRECTORY, 'agent-model-lists.json');
type ModelListSource = { key: string; adapter: BuiltinAdapterId; setting: AgentSetting; command: string | undefined };
type ModelListResult = { sources: AgentModelList['sources']; acquired?: Pick<AgentModelList, 'models' | 'recommendedModel'> };
type ModelListState = {
  environment: InspectionEnvironment;
  lists: AgentModelLists;
  resolved: Map<string, ModelListSource>;
  acquiring: Map<string, Promise<ModelListResult>>;
  reading?: Promise<void>;
  publishing?: Promise<void>;
  changed?: () => void;
  stop: AbortController;
};
const states = new Map<string, ModelListState>();
const defaultEnvironment = (root: string) => ({ cwd: root, env: process.env });
const sourceDigest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function sourceContext(adapter: BuiltinAdapterId, setting: AgentSetting, environment: InspectionEnvironment) {
  const variables = Object.entries(modelListEnvironment(adapter, setting, environment))
    .sort(([left], [right]) => left.localeCompare(right));
  return [adapter, environment.cwd, variables] as const;
}

function resolveModelListSource(adapter: BuiltinAdapterId, setting: AgentSetting, environment: InspectionEnvironment,
  context = sourceContext(adapter, setting, environment)): ModelListSource {
  const name = AGENT_ADAPTERS[adapter].command;
  let command: string | undefined;
  let executable: string | undefined;
  try {
    if (name !== null) {
      command = resolveExecutable(name, setting.command, platform.commands.path(environment.env), environment.cwd);
      executable = realpathSync(command);
    }
  } catch (error) {
    if (!(error instanceof ExecutableUnavailable) &&
      !['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].some(code => hasCode(error, code))) throw error;
    command = undefined;
  }
  const key = sourceDigest([context, executable ?? [null, setting.command ?? name]]);
  return { key, adapter, setting, command };
}

export function modelListSourceKey(adapter: BuiltinAdapterId, setting: AgentSetting, environment: InspectionEnvironment): string {
  return resolveModelListSource(adapter, setting, environment).key;
}

function modelListState(root: string): ModelListState {
  let state = states.get(root);
  if (!state) {
    state = { environment: defaultEnvironment(root), lists: {}, resolved: new Map(), acquiring: new Map(), stop: new AbortController() };
    states.set(root, state);
  }
  return state;
}

function configuredSources(state: ModelListState, agents: Record<string, AgentSetting>,
  resolution: 'read' | 'missing' | 'refresh'): Map<string, ModelListSource> {
  const resolved = new Map<string, ModelListSource>();
  const byProfile = new Map<string, ModelListSource>();
  let moved = false;
  for (const [profile, setting] of Object.entries(agents)) {
    const adapter = settingAdapter(profile, setting);
    if (!adapter || !followsModelList(adapter, setting)) continue;
    const context = sourceContext(adapter, setting, state.environment);
    const request = sourceDigest([context, setting.command]);
    const previous = state.resolved.get(request);
    const source = resolved.get(request) ?? (resolution === 'refresh' ? undefined : previous)
      ?? (resolution === 'read' ? undefined : resolveModelListSource(adapter, setting, state.environment, context));
    if (!source) continue;
    byProfile.set(profile, source);
    resolved.set(request, source);
    if (previous?.key !== source.key) moved = true;
  }
  if (resolution !== 'read') {
    for (const [request, source] of resolved) state.resolved.set(request, source);
    if (moved) state.lists = { ...state.lists };
  }
  return byProfile;
}

export function resolveModelListSources(root: string, agents: Record<string, AgentSetting>): void {
  configuredSources(modelListState(root), agents, 'refresh');
}

export function initializeModelLists(root: string, environment = defaultEnvironment(root), changed?: () => void,
  agents?: Record<string, AgentSetting>): Promise<void> {
  const state = modelListState(root);
  if (state.reading) return state.reading;
  state.environment = environment;
  state.changed = changed;
  if (agents) resolveModelListSources(root, agents);
  state.reading = readFile(cachePath(root), 'utf8').then(contents => {
    state.lists = Object.fromEntries(Object.entries(agentModelListsSchema.parse(JSON.parse(contents)))
      .filter(([, list]) => list.fetchedAt !== null));
  }).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('Cannot read agent model lists', error);
  });
  return state.reading;
}

export async function releaseModelLists(root: string) {
  const state = states.get(root);
  if (!state) return;
  state.stop.abort();
  try { await Promise.allSettled([...state.acquiring.values(), state.publishing]); } finally { states.delete(root); }
}

export const modelListSnapshot = (root: string) => modelListState(root).lists;

/** Project discovered lists without probing executables or accessing the cache file. */
export function modelListsForAgents(root: string, agents: Record<string, AgentSetting>): AgentModelLists {
  const state = modelListState(root);
  return Object.fromEntries([...configuredSources(state, agents, 'read')].flatMap(([profile, { key }]) => {
    const list = state.lists[key];
    return list ? [[profile, list]] : [];
  }));
}

const discovery = z.object({
  family: z.string().optional(), release_date: z.string().optional(),
  reasoning_options: z.array(z.object({ type: z.string(), values: z.array(z.string()) })).optional(),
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
    slug: z.string(), visibility: z.string(), default_reasoning_level: z.string(),
    supported_reasoning_levels: z.array(z.object({ effort: z.string() })),
    service_tiers: z.array(z.object({ id: z.string() })).optional(),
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
    const [raw, label] = line.split('\t');
    if (!raw || !label || !/^[\w.-]+$/.test(raw)) continue;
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
  const recommendedModel = /^Default model: (\S+)\s*$/m.exec(text)?.[1];
  const models = [...text.matchAll(/^ +[*-] ([\w.-]+)(?: \(default\))?\s*$/gm)]
    .map(([, id]) => ({ id: id!, aliases: [], options: {} }));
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
function modelListEnvironment(adapter: BuiltinAdapterId, setting: AgentSetting, { env }: InspectionEnvironment) {
  return agentEnvironment(env, platform.commands.path(env), undefined, modelListEnvironmentNames(adapter, setting));
}
async function readCli(adapter: keyof typeof cli, command: string, setting: AgentSetting, environment: InspectionEnvironment, signal: AbortSignal) {
  const descriptor = AGENT_ADAPTERS[adapter], names = modelListEnvironmentNames(adapter, setting);
  if (descriptor.auth) {
    const auth = await probe([command, ...descriptor.auth.args], environment, names, signal);
    if (!auth.failed && auth.status === descriptor.auth.signedOut) return { status: 'signed_out' } as const;
    if (auth.failed || auth.status !== descriptor.auth.ready) return { status: 'unavailable' } as const;
  }
  const output = await probe([command, ...cli[adapter].args], environment, names, signal, { limit: 4 * 1024 * 1024, captureStderr: true });
  if (signedOut.test(output.stdout) || signedOut.test(output.stderr ?? '')) return { status: 'signed_out' } as const;
  if (output.failed || output.status !== 0) return { status: 'unavailable' } as const;
  const list = cli[adapter].parse(output.stdout);
  return list.models.length ? { status: 'ok', list } as const : { status: 'unavailable' } as const;
}
function mergeSources(sources: SourceList[]): SourceList | undefined {
  const [primary, ...remaining] = sources;
  if (!primary) return;
  const supplemental = remaining.map(source => new Map(source.models.map(model => [model.id, model])));
  return { recommendedModel: primary.recommendedModel, models: primary.models.map(model => ({
    ...model, options: Object.assign({}, ...supplemental.slice().reverse().map(source => source.get(model.id)?.options), model.options),
  })) };
}
const providerModelsSchema = z.object({ models: z.record(z.string(), z.unknown()) });
const providerAdapters = Object.entries(AGENT_ADAPTERS).flatMap(([id, adapter]) =>
  adapter.modelDiscovery ? [[id as BuiltinAdapterId, adapter.modelDiscovery.provider] as const] : []);
type Providers = Partial<Record<BuiltinAdapterId, SourceList>>;
let remoteCache: { etag: string | null; providers: Providers } | undefined;
let remoteRequest: Promise<Providers | undefined> | undefined;
function fetchProviders(signal: AbortSignal): Promise<Providers | undefined> {
  if (remoteRequest) return remoteRequest;
  remoteRequest = (async () => {
    try {
      const headers = remoteCache?.etag ? { 'If-None-Match': remoteCache.etag } : undefined;
      const response = await fetch('https://models.dev/api.json', { headers, signal });
      if (response.status === 304) return remoteCache?.providers;
      if (!response.ok) return;
      const raw = z.record(z.string(), z.unknown()).parse(await response.json());
      const providers = Object.fromEntries(providerAdapters.flatMap(([adapter, provider]) => {
        const result = providerModelsSchema.safeParse(raw[provider]);
        if (!result.success) return [];
        const records = Object.fromEntries(Object.entries(result.data.models).flatMap(([id, value]) => {
          const parsed = discovery.safeParse(value);
          return parsed.success ? [[id, parsed.data]] : [];
        }));
        const list = providerModels(adapter, records);
        return list.models.length ? [[adapter, list]] : [];
      }));
      remoteCache = { etag: response.headers.get('etag'), providers };
      return providers;
    } catch { return undefined; }
  })().finally(() => { remoteRequest = undefined; });
  return remoteRequest;
}

function listContent(list: AgentModelList | undefined) {
  return list && JSON.stringify([list.models, list.recommendedModel, list.sources]);
}
function diskLists(lists: AgentModelLists) {
  return Object.fromEntries(Object.entries(lists).filter(([, list]) => list.fetchedAt !== null));
}

/** Share acquisition only for requests that resolve to the same source. Publish each batch against the latest snapshot. */
export async function refreshModelLists(root: string, agents: Record<string, AgentSetting>,
  environment?: InspectionEnvironment, currentAgents = () => agents): Promise<AgentModelLists> {
  await initializeModelLists(root, environment);
  const state = modelListState(root);
  if (state.stop.signal.aborted) return {};
  const targets = new Map([...configuredSources(state, agents, 'refresh').values()].map(source => [source.key, source]));
  const pending = [...targets].map(([key, source]) => {
    let acquisition = state.acquiring.get(key);
    if (!acquisition) {
      acquisition = acquireModelList(state, source);
      state.acquiring.set(key, acquisition);
    }
    return [source, acquisition] as const;
  });
  try {
    const acquired = await Promise.all(pending.map(async ([source, result]) => [source, await result] as const));
    const publish = () => {
      if (!state.stop.signal.aborted) return publishModelLists(root, state, acquired, currentAgents());
    };
    const publication = (state.publishing ?? Promise.resolve()).then(publish, publish);
    state.publishing = publication;
    try { await publication; } finally { if (state.publishing === publication) state.publishing = undefined; }
    return state.stop.signal.aborted ? {} : modelListsForAgents(root, currentAgents());
  } finally {
    for (const [{ key }, acquisition] of pending) {
      if (state.acquiring.get(key) === acquisition) state.acquiring.delete(key);
    }
  }
}

async function acquireModelList(state: ModelListState, { adapter, setting, command }: ModelListSource): Promise<ModelListResult> {
  const descriptor = AGENT_ADAPTERS[adapter].modelDiscovery!;
  const signal = AbortSignal.any([state.stop.signal, AbortSignal.timeout(12_000)]);
  const sources: AgentModelList['sources'] = Object.fromEntries(descriptor.sources.map(source => [source, 'unavailable']));
  const found = await Promise.all(descriptor.sources.map(async source => {
    try {
      if (source === 'cli') {
        if (command && Object.hasOwn(cli, adapter)) {
          const result = await readCli(adapter as keyof typeof cli, command, setting, state.environment, signal);
          sources[source] = result.status;
          return result.list;
        }
      } else {
        const list = (await fetchProviders(signal))?.[adapter];
        if (list) { sources[source] = 'ok'; return list; }
      }
    } catch { /* Keep the previous catalogue when any configured source cannot be read. */ }
  }));
  const complete = found.filter(list => list !== undefined);
  const combined = complete.length === descriptor.sources.length ? mergeSources(complete) : undefined;
  const bundled = modelListFor({}, '', adapter)!;
  return { sources, acquired: combined && {
    models: combined.models, recommendedModel: combined.recommendedModel ?? bundled.recommendedModel,
  } };
}

async function publishModelLists(root: string, state: ModelListState,
  acquired: readonly (readonly [ModelListSource, ModelListResult])[], agents: Record<string, AgentSetting>) {
  const active = new Set([...configuredSources(state, agents, 'missing').values()].map(source => source.key));
  const previous = state.lists;
  const next = Object.fromEntries(Object.entries(previous).filter(([key]) => active.has(key)));
  for (const [{ key, adapter }, { sources, acquired: complete }] of acquired) {
    if (!active.has(key)) continue;
    const list = retainModelList(modelListFor(previous, key, adapter)!, sources, complete);
    next[key] = listContent(previous[key]) === listContent(list) ? previous[key]! : list;
  }
  if (JSON.stringify(diskLists(previous)) !== JSON.stringify(diskLists(next))) {
    const temporary = `${cachePath(root)}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(diskLists(next)), { flag: 'wx', mode: 0o600 });
      await rename(temporary, cachePath(root));
    } finally { await rm(temporary, { force: true }); }
  }
  if (Object.keys(previous).length !== Object.keys(next).length || Object.entries(next).some(([key, value]) => previous[key] !== value)) {
    state.lists = next;
    state.changed?.();
  }
}
