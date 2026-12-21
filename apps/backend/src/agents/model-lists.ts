import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { AGENT_ADAPTERS, type BuiltinAdapterId } from '@alpacawork/contract/agent-adapters';
import { followsModelList, settingAdapter, type AgentSetting } from '@alpacawork/contract/agent-settings';
import { agentModelListsSchema, modelListFor, retainModelList, type AgentModelList,
  type AgentModelLists, type ListedModel } from '@alpacawork/contract';
import { META_DIRECTORY } from '@alpacawork/raw';
import { platform, resolveExecutable } from '@alpacawork/core';
import { agentEnvironment } from '../runs/env.js';
import { probe, type InspectionEnvironment } from './probe.js';

const cachePath = (root: string) => join(root, META_DIRECTORY, 'agent-model-lists.json');
type ModelListState = {
  environment: InspectionEnvironment;
  lists: AgentModelLists;
  reading?: Promise<void>;
  updating?: Promise<void>;
  changed?: () => void;
  stop: AbortController;
};
const states = new Map<string, ModelListState>();
const defaultEnvironment = (root: string) => ({ cwd: root, env: process.env });
export function modelListSourceKey(adapter: BuiltinAdapterId, setting: AgentSetting, environment: InspectionEnvironment): string {
  const childEnv = modelListEnvironment(adapter, setting, environment);
  const identity = [adapter, setting.command ?? AGENT_ADAPTERS[adapter].command, environment.cwd,
    Object.entries(childEnv).sort(([left], [right]) => left.localeCompare(right))];
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}
function modelListState(root: string): ModelListState {
  let state = states.get(root);
  if (!state) {
    state = { environment: defaultEnvironment(root), lists: {}, stop: new AbortController() };
    states.set(root, state);
  }
  return state;
}
export function initializeModelLists(root: string, environment = defaultEnvironment(root), changed?: () => void): Promise<void> {
  const state = modelListState(root);
  if (state.reading) return state.reading;
  state.environment = environment;
  state.changed = changed;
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
  try { await state.updating; } finally { states.delete(root); }
}

export const modelListSnapshot = (root: string) => modelListState(root).lists;

/** Project discovered lists for the currently configured profiles. Bundled lists are selected by the contract. */
export function modelListsForAgents(root: string, agents: Record<string, AgentSetting>): AgentModelLists {
  const { lists, environment } = modelListState(root);
  return Object.fromEntries(Object.entries(agents).flatMap(([profile, setting]) => {
    const adapter = settingAdapter(profile, setting);
    if (!adapter || !followsModelList(adapter, setting)) return [];
    const list = lists[modelListSourceKey(adapter, setting, environment)];
    return list ? [[profile, list]] : [];
  }));
}

const discovery = z.object({
  family: z.string().optional(), name: z.string(), release_date: z.string().optional(),
  reasoning_options: z.array(z.object({ type: z.string(), values: z.array(z.string()) })).optional(),
  status: z.string().optional(),
});
type Remote = z.infer<typeof discovery>;
type SourceList = { models: ListedModel[]; recommendedModel?: string | null };
const remoteModel = (id: string, input: Remote, recommended: string | null, alias?: string): ListedModel => {
  const values = input.reasoning_options?.find(option => option.type === 'effort')?.values;
  return { id: alias ?? id, name: input.name, aliases: alias ? [id] : [],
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
    slug: z.string(), display_name: z.string(), visibility: z.string(), default_reasoning_level: z.string(),
    supported_reasoning_levels: z.array(z.object({ effort: z.string() })),
    service_tiers: z.array(z.object({ id: z.string() })).optional(),
  })),
});
function parseCodex(text: string): SourceList {
  const { models } = codexOutput.parse(JSON.parse(text));
  return { models: models.filter(model => model.visibility === 'list').map(model => ({
    id: model.slug, name: model.display_name, aliases: [],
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
    const [raw, name] = line.split('\t');
    if (!raw || !name || !/^[\w.-]+$/.test(raw)) continue;
    const effort = /-(low|medium|high|xhigh|minimal|max|ultra)$/.exec(raw);
    const id = effort ? raw.slice(0, effort.index) : raw;
    let model = models.get(id);
    if (!model) {
      model = { id, name: effort ? name.replace(/ \([^()]*\)$/, '') : name, aliases: [], options: {} };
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
    .map(([, id]) => ({ id: id!, name: id!, aliases: [], options: {} }));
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
async function readCli(adapter: keyof typeof cli, setting: AgentSetting, environment: InspectionEnvironment, signal: AbortSignal) {
  const descriptor = AGENT_ADAPTERS[adapter], names = modelListEnvironmentNames(adapter, setting);
  const command = resolveExecutable(descriptor.command!, setting.command, platform.commands.path(environment.env), environment.cwd);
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

/** Refresh each source once. Readers retain the current in-memory snapshot until the entire update is published. */
export async function refreshModelLists(root: string, agents: Record<string, AgentSetting>,
  environment?: InspectionEnvironment, currentAgents = () => agents): Promise<AgentModelLists> {
  await initializeModelLists(root, environment);
  const state = modelListState(root);
  state.updating ??= updateModelLists(root, state, agents, currentAgents).finally(() => { state.updating = undefined; });
  await state.updating;
  return modelListsForAgents(root, currentAgents());
}

function discoveryTargets(agents: Record<string, AgentSetting>, environment: InspectionEnvironment) {
  const targets = new Map<string, { adapter: BuiltinAdapterId; setting: AgentSetting }>();
  for (const [profile, setting] of Object.entries(agents)) {
    const adapter = settingAdapter(profile, setting);
    if (adapter && followsModelList(adapter, setting))
      targets.set(modelListSourceKey(adapter, setting, environment), { adapter, setting });
  }
  return targets;
}

async function updateModelLists(root: string, state: ModelListState, agents: Record<string, AgentSetting>,
  currentAgents: () => Record<string, AgentSetting>) {
  const { lists: previous, environment } = state;
  const targets = discoveryTargets(agents, environment);
  const signal = AbortSignal.any([state.stop.signal, AbortSignal.timeout(12_000)]);
  const providers = targets.size ? fetchProviders(signal) : undefined;
  const entries = await Promise.all([...targets].map(async ([key, { adapter, setting }]) => {
    const descriptor = AGENT_ADAPTERS[adapter].modelDiscovery!;
    const sources: AgentModelList['sources'] = Object.fromEntries(descriptor.sources.map(source => [source, 'unavailable']));
    const found = await Promise.all(descriptor.sources.map(async source => {
      try {
        if (source === 'cli' && Object.hasOwn(cli, adapter)) {
          const result = await readCli(adapter as keyof typeof cli, setting, environment, signal);
          sources[source] = result.status;
          return result.list;
        }
        const list = (await providers)?.[adapter];
        if (list) { sources[source] = 'ok'; return list; }
      } catch { /* Keep the last useful list when a source cannot be read. */ }
      sources[source] = 'unavailable';
    }));
    const old = modelListFor(previous, key, adapter)!;
    const bundled = modelListFor({}, key, adapter)!;
    const primary = found[0];
    const combined = primary && mergeSources([
      primary, ...found.slice(1).map(list => list ?? old),
    ]);
    const next = retainModelList(old, sources, combined && {
      models: combined.models, recommendedModel: combined.recommendedModel ?? bundled.recommendedModel,
    });
    return [key, listContent(previous[key]) === listContent(next) ? previous[key]! : next] as const;
  }));
  if (state.stop.signal.aborted) return;
  const active = discoveryTargets(currentAgents(), environment);
  const acquired = Object.fromEntries(entries);
  const next = Object.fromEntries([...active.keys()].flatMap(key => {
    const list = acquired[key] ?? previous[key];
    return list ? [[key, list]] : [];
  }));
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
