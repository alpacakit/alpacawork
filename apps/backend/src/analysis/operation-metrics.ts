import { runUsageMs, runUsageTokens, sumRunUsage, totalTokenCounters } from '@alpacawork/contract';
import { perAcceptedTask, type AnalysisDrillRun, type AnalysisFailureCause, type AnalysisHead,
  type AnalysisUsageOperationsView } from '@alpacawork/contract/analysis';
import { accumulatorAt, metricDays } from './daily-metrics.js';
import type { FactLaunch } from './facts.js';
import type { FailureDiagnostics } from './failure-diagnostics.js';
import { iso } from './rules.js';
import type { Slices } from './slices.js';
import { usageIdentity } from './usage-axes.js';

type DatedRun = { day: string; run: FactLaunch };
type Ops = AnalysisUsageOperationsView;
type OpsPoint = Pick<Ops, 'usage' | 'failures' | 'causes'>;
type OpsDay = Ops['daily'][number];

export function launchTotals(runs: Iterable<FactLaunch>, now: number | null) {
  const { runs: launches, runMs, tokens, tokensUnknown, live } = sumRunUsage(runs, now);
  return { launches, measured: launches - tokensUnknown - live, tokensUnknown, live, runMs,
    tokens: tokens === null ? 0 : totalTokenCounters(tokens) };
}

function opsPoint(runs: readonly FactLaunch[], causes: ReadonlyMap<string, AnalysisFailureCause>, now: number): OpsPoint {
  const failures = [], counts: OpsPoint['causes'] = {};
  for (const run of runs) {
    const cause = causes.get(run.id);
    if (!cause) continue;
    failures.push(run);
    counts[cause] = (counts[cause] ?? 0) + 1;
  }
  const usage = launchTotals(runs, now), failed = launchTotals(failures, now);
  return {
    usage: { launches: usage.launches, measured: usage.measured, tokensUnknown: usage.tokensUnknown, live: usage.live, tokens: usage.tokens },
    causes: counts,
    failures: { failed: failed.launches, failureRate: perAcceptedTask(failed.launches, usage.launches),
      measured: failed.measured, tokensUnknown: failed.tokensUnknown, tokens: failed.tokens },
  };
}

function opsDay(day: string, runs: readonly FactLaunch[], causes: ReadonlyMap<string, AnalysisFailureCause>, now: number): OpsDay {
  let failed = 0;
  for (const run of runs) if (causes.has(run.id)) failed++;
  const { measured, tokensUnknown, live, tokens } = launchTotals(runs, now);
  return { day, usage: { measured, tokensUnknown, live, tokens }, failures: { failed } };
}

export async function operationMetrics(diagnostics: FailureDiagnostics, head: AnalysisHead, launches: readonly DatedRun[], now: number, slices: Slices) {
  const days = new Map<string, FactLaunch[]>();
  const runs: FactLaunch[] = [];
  for (const { day, run } of launches) {
    if (slices.due) await slices.pause();
    runs.push(run);
    accumulatorAt(days, day, () => []).push(run);
  }
  const causes = await diagnostics.causes(runs, slices);
  const daily: Ops['daily'] = [];
  for (const { day, value } of metricDays(head.period, days)) {
    daily.push(opsDay(day, value ?? [], causes, now));
    if (slices.due) await slices.pause();
  }
  return { ...opsPoint(runs, causes, now), daily };
}

export function followUpOf(failed: FactLaunch, later: readonly FactLaunch[]): AnalysisDrillRun['followUp'] {
  if (failed.ended === null) return null;
  const end = failed.ended;
  const subsequent = later.filter(run => run.task === failed.task && run.started >= end &&
    (run.started > failed.started || Number(run.id.slice(1)) > Number(failed.id.slice(1))));
  const retry = subsequent.find(run => run.id === failed.supersededBy || run.resumes === failed.id || run.requestId === failed.requestId);
  const next = retry ?? subsequent[0];
  return next ? { run: next.id as AnalysisDrillRun['run'], state: next.state, relation: retry ? 'retry' : 'laterInTask' } : null;
}

export function launchState(run: FactLaunch) {
  if (run.live) return 'live';
  return runUsageTokens(run) === null ? 'tokensUnknown' : 'measured';
}

export function launchRow(run: FactLaunch, now: number, models: ReadonlyMap<string, string>) {
  const tokens = runUsageTokens(run);
  return { task: run.task, run: run.id, startedAt: iso(run.started), endedAt: run.ended === null ? null : iso(run.ended),
    model: usageIdentity(run, models).name, state: run.state, tokens: tokens === null ? null : totalTokenCounters(tokens),
    runMs: runUsageMs(run, now) };
}

export async function failureRows(diagnostics: FailureDiagnostics, selected: readonly DatedRun[],
  lookup: (task: string) => readonly FactLaunch[], now: number, models: ReadonlyMap<string, string>, slices: Slices) {
  const rows: AnalysisDrillRun[] = [];
  const causes = await diagnostics.causes(selected.map(({ run }) => run), slices);
  for (const { run } of selected) {
    if (slices.due) await slices.pause();
    if (!run.failure) continue;
    rows.push({ ...launchRow(run, now, models), cause: causes.get(run.id)!, followUp: followUpOf(run, lookup(run.task)) });
  }
  return rows;
}
