import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import {
  modelPricingSchema, resolveModelPricing, tokenPriceSchema, vercelPricingSnapshotSchema,
  type AgentModelLists, type AgentSetting, type ModelPricing, type PricingBand,
  type ResolvedModelPricing, type VercelPricingSnapshot,
} from '@alpacawork/contract';
import { settingAdapter } from '@alpacawork/contract/agent-settings';
import { AGENT_ADAPTERS, launchModelAndEffort, type BuiltinAdapterId } from '@alpacawork/contract/agent-adapters';
import { hasCode } from '@alpacawork/core';
import { META_DIRECTORY } from '@alpacawork/raw';
import { writeCatalogCache } from './catalog-cache.js';

const snapshotPath = (root: string) => join(root, META_DIRECTORY, 'vercel-model-prices.json');
const gatewayUrl = 'https://ai-gateway.vercel.sh/v1/models';
const metrics = { input: 'input', output: 'output', cacheRead: 'input_cache_read', cacheWrite: 'input_cache_write' } as const;
const metricEntries = Object.entries(metrics) as [keyof typeof metrics, (typeof metrics)[keyof typeof metrics]][];
const bound = z.number().int().nonnegative();
const rangeSchema = z.object({ cost: tokenPriceSchema, min: bound.optional(), max: bound.optional() });
const priceShape = Object.fromEntries(metricEntries.map(([, field]) => [field, tokenPriceSchema.optional()])) as Record<
  (typeof metrics)[keyof typeof metrics], z.ZodOptional<typeof tokenPriceSchema>>;
const rateSchema = z.object(priceShape);
const tieredRateSchema = rateSchema.extend({
  input_tiers: rangeSchema.array().optional(), output_tiers: rangeSchema.array().optional(),
  input_cache_read_tiers: rangeSchema.array().optional(), input_cache_write_tiers: rangeSchema.array().optional(),
});
const pricingSchema = tieredRateSchema.extend({
  fast: tieredRateSchema.optional(),
  service_tiers: z.object({
    ultrafast: rateSchema.extend({ long_context: rateSchema.extend({ threshold: bound.positive() }).optional() }).optional(),
  }).optional(),
});
const gatewaySchema = z.object({ data: z.array(z.object({ id: z.string().min(1), pricing: z.unknown() })).min(1) });

/** Shift the decimal point without rounding rates or introducing exponential notation. */
function perMillion(value: string): string {
  const [whole = '', fraction = ''] = value.split('.');
  const digits = `${whole}${fraction.padEnd(6, '0')}`;
  const point = whole.length + 6;
  const integer = digits.slice(0, point).replace(/^0+(?=\d)/, '');
  const decimals = digits.slice(point).replace(/0+$/, '');
  return decimals ? `${integer}.${decimals}` : integer;
}

function band(minInputTokensInclusive: number, read: (field: (typeof metrics)[keyof typeof metrics]) => string | undefined): PricingBand {
  const result: PricingBand = { minInputTokensInclusive };
  for (const [metric, field] of metricEntries) {
    const value = read(field);
    if (value !== undefined) result[metric] = perMillion(value);
  }
  return result;
}
function tieredBands(prices: z.infer<typeof tieredRateSchema>): PricingBand[] {
  const boundaries = new Set([0]);
  for (const [, field] of metricEntries) {
    for (const { min, max } of prices[`${field}_tiers`] ?? []) {
      if (min !== undefined) boundaries.add(min);
      if (max !== undefined) boundaries.add(max);
    }
  }
  return [...boundaries].sort((a, b) => a - b).map(min => band(min, field => {
    const ranges = prices[`${field}_tiers`];
    return ranges?.length
      ? ranges.find(range => (range.min ?? 0) <= min && (range.max === undefined || min < range.max))?.cost
      : min === 0 ? prices[field] : undefined;
  }));
}

function normalizeModel(raw: unknown): ModelPricing | undefined {
  const result = pricingSchema.safeParse(raw);
  if (!result.success) return;
  const { fast, service_tiers, ...standard } = result.data;
  const ultra = service_tiers?.ultrafast;
  const speeds = {
    standard: tieredBands(standard),
    fast: fast && tieredBands(fast),
    ultrafast: ultra && [band(0, field => ultra[field]), ...(ultra.long_context ? [
      band(ultra.long_context.threshold, field => ultra.long_context?.[field]),
    ] : [])],
  };
  const valid = Object.fromEntries(Object.entries(speeds).filter(([, bands]) =>
    bands?.some(value => Object.keys(value).length > 1)));
  return Object.keys(valid).length ? modelPricingSchema.parse(valid) : undefined;
}

export function normalizeVercelPricing(raw: unknown, fetchedAt: string): VercelPricingSnapshot {
  const models = Object.fromEntries(gatewaySchema.parse(raw).data.flatMap(row => {
    const prices = normalizeModel(row.pricing);
    return prices ? [[row.id, prices]] : [];
  }));
  if (!Object.keys(models).length) throw new Error('Vercel returned no token prices');
  return { schemaVersion: 1, source: 'vercel', fetchedAt, models };
}

type PricingCache = {
  stop: AbortController;
  snapshot?: VercelPricingSnapshot;
  ready: Promise<void>;
  pending?: Promise<void>;
};
const caches = new Map<string, PricingCache>();
function cacheFor(root: string): PricingCache {
  const existing = caches.get(root);
  if (existing) return existing;
  const cache: PricingCache = {
    stop: new AbortController(),
    ready: readFile(snapshotPath(root), 'utf8').then(contents => {
      cache.snapshot = vercelPricingSnapshotSchema.parse(JSON.parse(contents));
    }).catch(error => {
      if (!hasCode(error, 'ENOENT')) console.error('Cannot read Vercel pricing cache', error);
    }),
  };
  caches.set(root, cache);
  return cache;
}
export const initializeVercelPricing = (root: string) => cacheFor(root).ready;

export function refreshVercelPricing(root: string): Promise<void> {
  const cache = cacheFor(root);
  cache.pending ??= cache.ready.then(async () => {
    if (cache.stop.signal.aborted) return;
    const signal = AbortSignal.any([cache.stop.signal, AbortSignal.timeout(12_000)]);
    const response = await fetch(gatewayUrl, { signal });
    if (!response.ok) throw new Error(`Vercel returned HTTP ${response.status}`);
    const snapshot = normalizeVercelPricing(await response.json(), new Date().toISOString());
    if (cache.stop.signal.aborted) return;
    await writeCatalogCache(snapshotPath(root), snapshot);
    cache.snapshot = snapshot;
  }).catch(error => {
    if (!cache.stop.signal.aborted) console.error('Cannot refresh Vercel pricing', error);
  }).finally(() => { delete cache.pending; });
  return cache.pending;
}

export async function releaseVercelPricing(root: string) {
  const cache = caches.get(root);
  if (!cache) return;
  cache.stop.abort();
  await Promise.all([cache.ready, cache.pending]);
  caches.delete(root);
}

const gatewayProviders: Partial<Record<BuiltinAdapterId, string>> = { claude: 'anthropic', codex: 'openai', agy: 'google', grok: 'spacexai' };
function gatewayId(adapter: BuiltinAdapterId, model: string, resolved: string | undefined): string | undefined {
  const provider = gatewayProviders[adapter];
  if (!provider || adapter === 'agy' && !model.startsWith('gemini-')) return;
  const candidate = resolved ?? model;
  if (adapter === 'claude' && !candidate.startsWith('claude-')) return;
  const id = adapter === 'claude' ? candidate.replace(/-(\d+)-(\d+)$/, '-$1.$2') : model;
  return `${provider}/${id}`;
}

const suffixes = new WeakMap<VercelPricingSnapshot, ReadonlyMap<string, string | null>>();
/** Published IDs by their part after the provider; null for a part that several providers publish. */
function publishedSuffixes(snapshot: VercelPricingSnapshot): ReadonlyMap<string, string | null> {
  const known = suffixes.get(snapshot);
  if (known) return known;
  const bySuffix = new Map<string, string | null>();
  for (const id of Object.keys(snapshot.models)) {
    const suffix = id.slice(id.lastIndexOf('/') + 1);
    bySuffix.set(suffix, bySuffix.has(suffix) ? null : id);
  }
  suffixes.set(snapshot, bySuffix);
  return bySuffix;
}
/** The ID a model's price is published under. A router lists another provider's models under its own prefix, so the
 * published ID differs only there. `resolved`: the model an alias stands for. */
function publishedId(snapshot: VercelPricingSnapshot | undefined, adapter: BuiltinAdapterId | null, model: string, resolved?: string): string | undefined {
  const id = adapter ? gatewayId(adapter, model, resolved) : undefined;
  return id ?? (snapshot && publishedSuffixes(snapshot).get(model.slice(model.lastIndexOf('/') + 1))) ?? undefined;
}

export function pricingForAgents(root: string, agents: Record<string, AgentSetting>, lists: AgentModelLists):
  Record<string, Record<string, ResolvedModelPricing>> {
  const snapshot = caches.get(root)?.snapshot;
  return Object.fromEntries(Object.entries(agents).flatMap(([profile, setting]) => {
    const adapter = settingAdapter(profile, setting);
    if (!adapter) return [];
    const list = lists[profile];
    const listed = new Map(list?.models.map(model => [model.id, model.aliases[0]]));
    const modelIds = new Set([
      ...listed.keys(), ...Object.keys(setting.models ?? {}), ...(setting.params?.model ?? []),
      ...Object.keys(setting.pricing ?? {}),
    ]);
    const priced = [...modelIds].flatMap(id => {
      const pricing = resolveModelPricing(setting.pricing?.[id], snapshot,
        publishedId(snapshot, adapter, launchModelAndEffort({ adapter, values: { model: id } }).modelId ?? id, listed.get(id)));
      return Object.keys(pricing).length ? [[id, pricing] as const] : [];
    });
    return priced.length ? [[profile, Object.fromEntries(priced)]] : [];
  }));
}

/** What a model's tokens cost, in dollars per million. */
export type TokenRates = Record<keyof typeof metrics, number>;
const isAdapter = (id: string): id is BuiltinAdapterId => Object.hasOwn(AGENT_ADAPTERS, id);

/**
 * The price of the model a Run recorded: the one registered for its agent, else the published one. Every Run is priced
 * at the standard speed and the lowest input band, because a Run records neither its speed nor the size of each request.
 */
export async function recordedModelRates(root: string, agents: Record<string, AgentSetting>) {
  const cache = cacheFor(root);
  await cache.ready;
  const { snapshot } = cache;
  const found = new Map<string, TokenRates | null>();
  return (run: { agent: string; provider: string }, model: string): TokenRates | null => {
    const key = JSON.stringify([run.agent, run.provider, model]), known = found.get(key);
    if (known !== undefined) return known;
    const setting = agents[run.agent];
    const adapter = (setting ? settingAdapter(run.agent, setting) : null) ?? (isAdapter(run.provider) ? run.provider : null);
    const rates = standardRates(resolveModelPricing(setting?.pricing?.[model], snapshot, publishedId(snapshot, adapter, model)), adapter);
    found.set(key, rates);
    return rates;
  };
}

function standardRates({ standard }: ResolvedModelPricing, adapter: BuiltinAdapterId | null): TokenRates | null {
  const lowest = standard?.bands[0];
  if (lowest?.input === undefined) return null;
  const input = Number(lowest.input), rate = (metric: keyof typeof metrics) => Number(lowest[metric] ?? input);
  // Claude Code writes its prompt cache for one hour, which costs twice the input; the published rate is the 5-minute one.
  const cacheWrite = adapter === 'claude' && standard!.source === 'vercel' ? 2 * input : rate('cacheWrite');
  return { input, output: rate('output'), cacheRead: rate('cacheRead'), cacheWrite };
}
