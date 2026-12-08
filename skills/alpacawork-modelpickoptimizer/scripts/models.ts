import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const catalogUrl = 'https://models.dev/api.json';
const providerByAdapter: Readonly<Record<string, string>> = {
  claude: 'anthropic', codex: 'openai', agy: 'google', grok: 'xai', copilot: 'github-copilot',
};
const effortOrder = ['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

type ModelPick = { agent: string; model: string; effort: string | null };
type Agent = {
  enabled?: boolean;
  adapter?: string;
  params: { model?: string[]; effort?: string[] };
  without?: Record<string, string[]>;
};
type Config = { agents: Record<string, Agent> };
type Rates = { input?: number; output?: number };
type Cost = Rates & { tiers?: (Rates & { tier: { type: string; size: number } })[] };
type Model = {
  family?: string;
  release_date?: string;
  status?: string;
  reasoning_options?: { type: string; values?: string[] }[];
  cost?: Cost;
};
type Catalog = Record<string, { models: Record<string, Model> }>;
type PricedModel = {
  model: string;
  modelsDevId: string;
  match: 'exact' | 'estimated';
  efforts: string[];
  usualEffort: string | null | undefined;
  price: number;
  tiers: { aboveInputTokens: number; price: number }[];
};

function resolveModel(catalog: Catalog, adapter: string, value: string) {
  const slash = value.indexOf('/');
  const provider = slash < 0 ? providerByAdapter[adapter] : value.slice(0, slash);
  const name = slash < 0 ? value : value.slice(slash + 1);
  if (!provider || !Object.hasOwn(catalog, provider)) return;
  const { models } = catalog[provider]!;
  if (Object.hasOwn(models, name)) return { id: `${provider}/${name}`, entry: models[name]!, match: 'exact' } as const;

  const latest = Object.entries(models).filter(([id, entry]) => {
    const family = entry.family;
    if (typeof family !== 'string' || (family !== name && !family.endsWith(`-${name}`))) return false;
    // Match versioned family IDs, keeping preview and special-purpose variants out of alias resolution.
    return id.startsWith(`${family}-`) && /^\d+(?:[.-]\d+)*$/.test(id.slice(family.length + 1)) &&
      !entry.status;
  }).sort(([idA, a], [idB, b]) => releaseDate(b).localeCompare(releaseDate(a)) ||
    idB.localeCompare(idA, 'en', { numeric: true }))[0];
  if (latest) return { id: `${provider}/${latest[0]}`, entry: latest[1], match: 'estimated' } as const;
}

function releaseDate(model: Model) {
  return typeof model.release_date === 'string' ? model.release_date : '';
}

function modelEfforts(agent: Agent, model: string, entry: Model) {
  const configured = agent.params.effort ?? [];
  if (!configured.length || agent.without?.[model]?.includes('effort')) return { efforts: [], usualEffort: null };
  const options = entry.reasoning_options;
  const known = Array.isArray(options) ? options.find(option => option?.type === 'effort')?.values : undefined;
  const choices = configured.filter(effort => effort === '-' || !Array.isArray(known) || known.includes(effort));
  return { efforts: choices.filter(effort => effort !== '-'), usualEffort: choices[0] === '-' ? null : choices[0] };
}

function priceModel(catalog: Catalog, agent: Agent, adapter: string, model: string): PricedModel | undefined {
  const resolved = resolveModel(catalog, adapter, model);
  if (!resolved) return;
  const { entry, id, match } = resolved;
  const cost = entry.cost;
  const input = cost?.input, output = cost?.output;
  if (!isNonNegativeFiniteNumber(input) || !isNonNegativeFiniteNumber(output)) return;

  const tiers: PricedModel['tiers'] = [];
  for (const row of Array.isArray(cost?.tiers) ? cost.tiers : []) {
    if (row?.tier?.type !== 'context' || !Number.isSafeInteger(row.tier.size) || row.tier.size <= 0) continue;
    const tierInput = row.input ?? input, tierOutput = row.output ?? output;
    if (isNonNegativeFiniteNumber(tierInput) && isNonNegativeFiniteNumber(tierOutput)) {
      tiers.push({ aboveInputTokens: row.tier.size, price: tierInput + tierOutput });
    }
  }
  tiers.sort((a, b) => b.aboveInputTokens - a.aboveInputTokens);
  return { model, modelsDevId: id, match, ...modelEfforts(agent, model, entry), price: input + output, tiers };
}

function isNonNegativeFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function roundedRatio(price: number, baseline: number) {
  return baseline === 0 ? null : Number((price / baseline).toFixed(3));
}

function priceRatio(candidate: PricedModel, baseline: PricedModel) {
  const thresholds = [...new Set([...baseline.tiers, ...candidate.tiers].map(row => row.aboveInputTokens))].sort((a, b) => a - b);
  const priceAbove = (model: PricedModel, threshold: number) =>
    model.tiers.find(row => row.aboveInputTokens <= threshold)?.price ?? model.price;
  return {
    base: roundedRatio(candidate.price, baseline.price),
    longContext: thresholds.map(aboveInputTokens => ({
      aboveInputTokens,
      ratio: roundedRatio(priceAbove(candidate, aboveInputTokens), priceAbove(baseline, aboveInputTokens)),
    })),
  };
}

function suggest(config: Config, start: ModelPick, catalog: Catalog | null) {
  const agent = Object.hasOwn(config.agents, start.agent) ? config.agents[start.agent] : undefined;
  if (!agent || agent.enabled === false) throw new Error(`Agent is missing or disabled: ${start.agent}`);
  const models = (agent.params.model ?? []).filter(model => model !== '-');
  if (!models.includes(start.model)) throw new Error(`Model is not configured for ${start.agent}: ${start.model}`);
  if (!catalog || new Set(models).size < 2) return { baseline: null, candidates: [] };

  const priced = models.map(model => priceModel(catalog, agent, agent.adapter ?? start.agent, model))
    .filter(model => model !== undefined);
  const baseline = priced.find(row => row.model === start.model);
  if (!baseline || baseline.price === 0) return { baseline: null, candidates: [] };

  const candidate = (change: 'effort' | 'model', row: PricedModel, effort: string | null) => ({
    change,
    pick: `${start.agent}:${row.model}:${effort ?? ''}`,
    modelsDevId: row.modelsDevId,
    match: row.match,
    priceRatio: priceRatio(row, baseline),
  });
  const result = [];
  if (start.effort !== null && baseline.efforts.includes(start.effort)) {
    const level = effortOrder.indexOf(start.effort);
    const lower = effortOrder.filter((effort, index) => index < level && baseline.efforts.includes(effort)).at(-1);
    if (lower !== undefined) result.push(candidate('effort', baseline, lower));
  }
  const cheaper = priced.filter(row => row.price < baseline.price && row.modelsDevId !== baseline.modelsDevId)
    .sort((a, b) => b.price - a.price)[0];
  if (cheaper && cheaper.usualEffort !== undefined) result.push(candidate('model', cheaper, cheaper.usualEffort));
  return { baseline: { modelsDevId: baseline.modelsDevId, match: baseline.match }, candidates: result };
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isCatalog(value: unknown): value is Catalog {
  if (!record(value)) return false;
  let modelCount = 0;
  for (const provider of Object.values(value)) {
    if (!record(provider) || !record(provider.models)) return false;
    const models = Object.values(provider.models);
    if (!models.every(record)) return false;
    modelCount += models.length;
  }
  return modelCount > 0;
}

async function saveCatalog(file: string, catalog: Catalog, savedAt: number) {
  const dir = dirname(file);
  await mkdir(dir, { recursive: true });
  const temporary = await mkdtemp(join(dir, '.models-'));
  try {
    const copy = join(temporary, 'models.json');
    await writeFile(copy, JSON.stringify({ savedAt, catalog }));
    await rename(copy, file);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

async function loadCatalog(file: string) {
  let catalog: Catalog;
  try {
    const response = await fetch(catalogUrl, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body: unknown = await response.json();
    if (!isCatalog(body)) throw new Error('Invalid catalog');
    catalog = body;
  } catch (error) {
    const fetchError = errorMessage(error);
    try {
      const copy: unknown = JSON.parse(await readFile(file, 'utf8'));
      if (!record(copy) || !isNonNegativeFiniteNumber(copy.savedAt) || !isCatalog(copy.catalog)) throw new Error('Invalid catalog copy');
      const ageSeconds = Math.max(0, Math.floor((Date.now() - copy.savedAt) / 1_000));
      return { catalog: copy.catalog, data: { source: 'cache', ageSeconds, fetchError } };
    } catch (cacheError) {
      return { catalog: null, data: { source: 'unavailable', fetchError, cacheError: errorMessage(cacheError) } };
    }
  }
  try {
    await saveCatalog(file, catalog, Date.now());
    return { catalog, data: { source: 'live', ageSeconds: 0 } };
  } catch (error) {
    return { catalog, data: { source: 'live', ageSeconds: 0, cacheError: errorMessage(error) } };
  }
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

async function main(args: string[]) {
  const match = args.length === 1 && /^([^:\s]+):(\S+):([^:\s]*)$/.exec(args[0]!);
  if (!match) throw new Error('Usage: node models.ts agent:model:effort (leave effort empty when omitted)');
  const start = { agent: match[1]!, model: match[2]!, effort: match[3] || null };
  const config: Config = JSON.parse(execFileSync('alpacawork', ['config', 'get'], {
    encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'pipe'],
  }));
  if (!record(config?.agents)) throw new Error('alpacawork config get returned no agents');
  const { catalog, data } = await loadCatalog(join(homedir(), '.cache', 'alpacawork', 'models.json'));
  console.log(JSON.stringify({ start, data, ...suggest(config, start, catalog) }, null, 2));
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(`models.ts: ${errorMessage(error)}`);
    process.exitCode = 1;
  }
}
