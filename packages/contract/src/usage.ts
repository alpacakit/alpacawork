/** Additive Run usage shared by CLI and browser views. */
import type { ControlRunDTO } from './control-contract.js';
import { isRunEnded, TOKEN_COUNTER_KEYS, type ReadRunRecord, type TokenCounters } from './run-contract.js';

type TimedRun = Pick<ControlRunDTO, 'startedAt' | 'endedAt' | 'state'>;

type UsageRecord = TimedRun & Pick<ControlRunDTO, 'processStarted' | 'usage'>;
type UsageSource = Omit<UsageRecord, 'usage'> & {
  usage?: Pick<NonNullable<UsageRecord['usage']>, 'run'> | null;
};

type UsageRunInput = Pick<ReadRunRecord, 'started_at' | 'ended_at' | 'state'> & {
  pids: Pick<ReadRunRecord['pids'], 'agent'>;
  usage?: Pick<NonNullable<ReadRunRecord['usage']>, 'run' | 'includesEarlier'> | null;
};

export function runUsageSource(run: UsageRunInput): UsageRecord {
  return { startedAt: run.started_at, endedAt: run.ended_at, state: run.state,
    processStarted: run.pids.agent !== null,
    usage: run.usage ? { run: run.usage.run, includesEarlier: run.usage.includesEarlier } : null };
}

export type RunContribution = { started: number; ended: number | null; live: boolean; tokens: TokenCounters | null };

/** A reservation records a timestamp before the process starts. Count only witnessed launches. */
export function runUsage(run: UsageSource): RunContribution | null {
  if (!run.processStarted || run.startedAt === null || run.state === 'queued' || run.state === 'joined') return null;
  const started = Date.parse(run.startedAt);
  if (!Number.isFinite(started)) return null;
  const end = run.endedAt === null ? NaN : Date.parse(run.endedAt);
  return { started, ended: Number.isFinite(end) ? end : null,
    live: run.state === 'running' && run.endedAt === null, tokens: run.usage?.run ?? null };
}

/** Passing no clock keeps live time out of a saved total; the reader can add it from the recorded start. */
export function runUsageMs(run: RunContribution, now: number | null): number {
  return Math.max(0, (run.ended ?? (run.live ? now : null) ?? run.started) - run.started);
}

/** Token totals count recorded usage once a launch has ended. */
export const runUsageTokens = (run: RunContribution): TokenCounters | null => run.live ? null : run.tokens;

/** Add observed counters into an accumulator, allocating one when the first counts are known. */
export function addTokenCounters(total: TokenCounters | null, counts: TokenCounters): TokenCounters {
  const sum = total ?? { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  for (const key of TOKEN_COUNTER_KEYS) sum[key] += counts[key];
  return sum;
}

/** All measured tokens, including both cache counters. */
export const totalTokenCounters = ({ input, cacheRead, cacheWrite, output }: TokenCounters): number =>
  input + cacheRead + cacheWrite + output;

/** The counted tokens of one ended Run, when its launch and independent usage were recorded. */
export function countedRunTokens(run: Parameters<typeof runUsageSource>[0]): number | null {
  if (!isRunEnded(run.state) || run.usage?.includesEarlier) return null;
  const usage = runUsage(runUsageSource(run));
  const tokens = usage ? runUsageTokens(usage) : null;
  return tokens ? totalTokenCounters(tokens) : null;
}

export type UsageTotal = {
  runs: number;
  runMs: number;
  tokens: TokenCounters | null;
  tokensUnknown: number;
};

export function sumUsage(runs: readonly UsageSource[], now: number | null): UsageTotal {
  const { live: _live, ...total } = sumRunUsage(runs.map(runUsage), now);
  return total;
}

export function sumRunUsage(runs: Iterable<RunContribution | null>, now: number | null): UsageTotal & { live: number } {
  let count = 0, runMs = 0, live = 0, tokensUnknown = 0;
  let tokens: TokenCounters | null = null;
  for (const usage of runs) {
    if (!usage) continue;
    count++;
    runMs += runUsageMs(usage, now);
    const recorded = runUsageTokens(usage);
    if (recorded) tokens = addTokenCounters(tokens, recorded);
    else if (usage.live) live++;
    else tokensUnknown++;
  }
  return { runs: count, runMs, tokens, tokensUnknown, live };
}

/** Start timestamps (epoch ms, ascending) of live Runs whose elapsed time is still accruing. */
export function runningSinceOf(runs: Iterable<RunContribution | null>): number[] {
  const starts: number[] = [];
  for (const usage of runs) {
    if (usage?.live) starts.push(usage.started);
  }
  return starts.sort((a, b) => a - b);
}

/** Combine recorded elapsed time with still-accruing live Runs at `now`. */
export function liveWorkTimeMs(doneMs: number, runningSince: readonly number[], now: number): number {
  return runningSince.reduce((total, since) => total + Math.max(0, now - since), doneMs);
}
