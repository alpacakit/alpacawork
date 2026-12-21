import { randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { AGENT_ADAPTERS, type BuiltinAdapterId } from '@alpacawork/contract/agent-adapters';
import { settingAdapter, type AgentSetting } from '@alpacawork/contract/agent-settings';
import { BUNDLED_AGENT_MODELS, agentModelListsSchema, modelListFor, modelListKey, retainModelList, type AgentModelList,
  type AgentModelLists, type ListedModel } from '@alpacawork/contract';
import { META_DIRECTORY } from '@alpacawork/raw';
import { platform, resolveExecutable } from '@alpacawork/core';
import { probe, type InspectionEnvironment } from './probe.js';

const cachePath = (root: string) => join(root, META_DIRECTORY, 'agent-model-lists.json');
const disk = new Map<string, { version: string; lists: AgentModelLists }>();
export function readModelLists(root: string): AgentModelLists {
  const previous = disk.get(root);
  try {
    const stat = statSync(cachePath(root), { bigint: true });
    const version = `${stat.ino}:${stat.mtimeNs}:${stat.size}`;
    if (previous?.version === version) return previous.lists;
    const lists = agentModelListsSchema.parse(JSON.parse(readFileSync(cachePath(root), 'utf8')));
    disk.set(root, { version, lists });
    return lists;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !previous)
      console.error('Cannot read agent model lists', error);
    return previous?.lists ?? BUNDLED_AGENT_MODELS;
  }
}

const discovery = z.object({
  family: z.string().optional(), name: z.string(), release_date: z.string().optional(),
  reasoning_options: z.array(z.object({ type: z.string(), values: z.array(z.string()) })).optional(),
  status: z.string().optional(),
});
type Remote = z.infer<typeof discovery>;
type SourceList = { models: ListedModel[]; recommendedModel?: string };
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
async function readCli(adapter: keyof typeof cli, setting: AgentSetting, environment: InspectionEnvironment, signal: AbortSignal) {
  const descriptor = AGENT_ADAPTERS[adapter], names = [...descriptor.fixedEnv, ...(setting.env ?? descriptor.defaultEnv)];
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
const remoteProviders = z.record(z.string(), z.object({ models: z.record(z.string(), z.unknown()) }));
type Providers = z.infer<typeof remoteProviders>;
let remoteCache: { etag: string | null; providers: Providers } | undefined;
async function fetchProviders(signal: AbortSignal): Promise<Providers | undefined> {
  try {
    const headers = remoteCache?.etag ? { 'If-None-Match': remoteCache.etag } : undefined;
    const response = await fetch('https://models.dev/api.json', { headers, signal });
    if (response.status === 304) return remoteCache?.providers;
    if (!response.ok) return;
    const providers = remoteProviders.parse(await response.json());
    remoteCache = { etag: response.headers.get('etag'), providers };
    return providers;
  } catch { return undefined; }
}

const updating = new Map<string, Promise<AgentModelLists>>();
/** Only the server calls this. Readers see either the previous complete file or the new complete file. */
export function refreshModelLists(root: string, agents: Record<string, AgentSetting>,
  environment: InspectionEnvironment = { cwd: root, env: process.env }): Promise<AgentModelLists> {
  const active = updating.get(root);
  if (active) return active;
  const refresh = (async () => {
    const previous = readModelLists(root), next = { ...previous };
    const targets = new Map<string, { profile: string; adapter: BuiltinAdapterId; setting: AgentSetting }>();
    for (const [profile, setting] of Object.entries(agents)) {
      const adapter = settingAdapter(profile, setting);
      if (!adapter || !AGENT_ADAPTERS[adapter].modelDiscovery || setting.params !== undefined) continue;
      const key = modelListKey(profile, adapter, setting.command);
      if (!targets.has(key)) targets.set(key, { profile, adapter, setting });
    }
    if (!targets.size) return previous;
    const signal = AbortSignal.timeout(12_000);
    const providers = fetchProviders(signal);
    await Promise.all([...targets].map(async ([key, { profile, adapter, setting }]) => {
      const descriptor = AGENT_ADAPTERS[adapter].modelDiscovery!;
      const sources: AgentModelList['sources'] = {};
      const found = await Promise.all(descriptor.sources.map(async source => {
        try {
          if (source === 'cli' && Object.hasOwn(cli, adapter)) {
            const result = await readCli(adapter as keyof typeof cli, setting, environment, signal);
            sources[source] = result.status;
            return result.list;
          }
          const raw = (await providers)?.[descriptor.provider]?.models;
          if (raw) {
            const records = Object.fromEntries(Object.entries(raw).flatMap(([id, value]) => {
              const parsed = discovery.safeParse(value);
              return parsed.success ? [[id, parsed.data]] : [];
            }));
            const list = providerModels(adapter, records);
            if (list.models.length) { sources[source] = 'ok'; return list; }
          }
        } catch { /* Keep the last useful list when a source cannot be read. */ }
        sources[source] = 'unavailable';
      }));
      const primary = found[0];
      const old = modelListFor(previous, profile, adapter, setting.command)!;
      const supplementalFailed = found.slice(1).some(source => !source);
      // A partial update must not remove option values whose source was unavailable.
      const combined = primary && !supplementalFailed ? mergeSources(found as SourceList[]) : undefined;
      next[key] = retainModelList(old, sources, combined && {
        models: combined.models, recommendedModel: combined.recommendedModel ?? descriptor.recommendedModel,
      });
    }));
    const temporary = `${cachePath(root)}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(agentModelListsSchema.parse(next)), { flag: 'wx', mode: 0o600 });
      await rename(temporary, cachePath(root));
    } finally { await rm(temporary, { force: true }); }
    return next;
  })().finally(() => updating.delete(root));
  updating.set(root, refresh);
  return refresh;
}
