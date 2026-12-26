import { runUsageTokens, totalTokenCounters } from '@alpacawork/contract';
import { readAgentsSettings } from '../agents-settings.js';
import { recordedModelRates, type TokenRates } from '../agents/vercel-pricing.js';
import type { FactLaunch } from './facts.js';
import { recordedModelName } from './usage-axes.js';

export type RatesOf = (run: Pick<FactLaunch, 'agent' | 'provider'>, model: string) => TokenRates | null;
/** The prices as they stand now: those the settings register, else the published ones. */
export async function readRates(root: string): Promise<RatesOf> {
  const settings = readAgentsSettings(root);
  if (!settings.ok) throw settings.error;
  return recordedModelRates(root, settings.config.agents);
}

/** Every token a Run recorded; 0 when it recorded none. */
export function usedTokens(run: FactLaunch): number {
  const tokens = runUsageTokens(run);
  return tokens ? totalTokenCounters(tokens) : 0;
}

/** A Run's tokens at its model's price, in dollars: 0 when it recorded no tokens, null when it did but has no price. */
export function runCost(run: FactLaunch, models: ReadonlyMap<string, string>, ratesOf: RatesOf): number | null {
  const tokens = runUsageTokens(run);
  if (!tokens || !totalTokenCounters(tokens)) return 0;
  const model = recordedModelName(run, models), rates = model === null ? null : ratesOf(run, model);
  return rates && (tokens.input * rates.input + tokens.output * rates.output + tokens.cacheRead * rates.cacheRead +
    tokens.cacheWrite * rates.cacheWrite) / 1e6;
}

const UNRECORDED_AFTER_MS = 60_000;
/** Whether a Run worked long enough to have used tokens and left no record of them, so that its cost of 0 is not all it cost. */
export const usageUnrecorded = (run: FactLaunch) =>
  !run.live && run.ended !== null && run.ended - run.started >= UNRECORDED_AFTER_MS && !runUsageTokens(run);

/** What several Runs cost together; null when there is none, or when any of them cannot be priced, so that a part is never read as the whole. */
export function totalCost(costs: Iterable<number | null>): number | null {
  let total: number | null = null;
  for (const cost of costs) {
    if (cost === null) return null;
    total = (total ?? 0) + cost;
  }
  return total;
}
