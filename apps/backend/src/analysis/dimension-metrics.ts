import { runUsageTokens, totalTokenCounters } from '@alpacawork/contract';
import { perAcceptedTask, type AnalysisDimensionBy, type AnalysisHead, type AnalysisUsageDimensionsView,
  type AnalysisUsageInput } from '@alpacawork/contract/analysis';
import { acceptanceOf, withoutCorrection } from './core-metrics.js';
import { accumulatorAt } from './daily-metrics.js';
import type { AcceptedUnit } from './accepted-selection.js';
import type { FactLaunch } from './facts.js';
import { pageBytes, pageOf } from './paging.js';
import type { Slices } from './slices.js';
import { usageIdentity, usageGroup } from './usage-axes.js';

export type DimensionKey = Pick<AnalysisUsageDimensionsView["rows"][number], "key" | "label" | "status">;
const noRun: DimensionKey = { key: 'run:none', label: 'No recorded launch', status: 'noRun' };
type AxisKeys = (run: FactLaunch, axis: AnalysisDimensionBy) => readonly DimensionKey[];

export function dominantModel(runs: readonly FactLaunch[], models: ReadonlyMap<string, string>, at: number) {
  const byModel = new Map<string, { model: string; runs: FactLaunch[]; ms: number; output: number }>();
  for (const run of runs) {
    const model = usageIdentity(run, models).name;
    const group = accumulatorAt(byModel, model, () => ({ model, runs: [], ms: 0, output: 0 }));
    group.runs.push(run);
    group.ms += Math.max(0, Math.min(at, run.ended ?? at) - run.started);
    if (run.ended !== null && run.ended <= at) group.output += runUsageTokens(run)?.output ?? 0;
  }
  return [...byModel.values()].sort((a, b) => b.runs.length - a.runs.length || b.ms - a.ms ||
    b.output - a.output || a.model.localeCompare(b.model, 'en'))[0];
}

export function acceptedDimensionKeys(by: AnalysisDimensionBy, { unit, at }: AcceptedUnit,
  models: ReadonlyMap<string, string>, keysOf: AxisKeys): readonly DimensionKey[] {
  const from = Date.parse(unit.outcome.requestedAt);
  const runs = unit.launches.filter(run => run.started >= from && run.started <= at);
  if (by === 'model' || by === 'agent' || by === 'effort') {
    const dominant = dominantModel(runs, models, at);
    if (!dominant) return [noRun];
    if (by === 'model') return [usageGroup(by, dominant.model)];
    const counts = new Map<string, { count: number; key: DimensionKey }>();
    for (const run of dominant.runs) for (const key of keysOf(run, by))
      accumulatorAt(counts, key.key, () => ({ key, count: 0 })).count++;
    const top = [...counts.values()].sort((a, b) => b.count - a.count || a.key.label.localeCompare(b.key.label, 'en') ||
      a.key.key.localeCompare(b.key.key, 'en'))[0];
    return top ? [top.key] : [noRun];
  }
  const keys = new Map<string, DimensionKey>();
  for (const run of runs) for (const key of keysOf(run, by)) keys.set(key.key, key);
  return [...keys.values()];
}

export async function dimensionMetrics(head: AnalysisHead, input: AnalysisUsageInput, by: AnalysisDimensionBy,
  accepted: readonly AcceptedUnit[], launches: Iterable<{ run: FactLaunch }>,
  models: ReadonlyMap<string, string>, keysOf: AxisKeys, slices: Slices): Promise<AnalysisUsageDimensionsView> {
  type Counts = Pick<AnalysisUsageDimensionsView['rows'][number], 'accepted' | 'withoutCorrection' | 'launches' | 'failed' | 'measured' | 'tokens'>;
  const groups = new Map<string, Counts & DimensionKey>();
  const groupOf = (key: DimensionKey) => accumulatorAt(groups, key.key,
    () => ({ key: key.key, label: key.label, status: key.status, accepted: 0, withoutCorrection: 0, launches: 0, failed: 0, measured: 0, tokens: 0 }));
  for (const { run } of launches) {
    const tokens = runUsageTokens(run);
    for (const key of keysOf(run, by)) {
      const group = groupOf(key);
      group.launches++;
      group.failed += Number(run.failure !== null);
      if (tokens) {
        group.measured++;
        group.tokens += totalTokenCounters(tokens);
      }
    }
    if (slices.due) await slices.pause();
  }
  for (const item of accepted) {
    const clean = Number(withoutCorrection(acceptanceOf(item.unit)));
    for (const key of acceptedDimensionKeys(by, item, models, keysOf)) {
      const group = groupOf(key);
      group.accepted++;
      group.withoutCorrection += clean;
    }
    if (slices.due) await slices.pause();
  }
  const rows = [...groups.values()].map(group => ({ ...group,
    withoutCorrectionRate: perAcceptedTask(group.withoutCorrection, group.accepted),
    failureRate: perAcceptedTask(group.failed, group.launches), measurementRate: perAcceptedTask(group.measured, group.launches),
  })).sort((a, b) => b.launches - a.launches || b.accepted - a.accepted || a.label.localeCompare(b.label, 'en') || a.key.localeCompare(b.key, 'en'));
  return { head, by, ...pageOf(rows, ['dimensions', head.project, head.timeZone, head.period, by, rows.map(row => row.key)],
    input.cursor, input.limit ?? 7, { fits: pageBytes(row => row) }) };
}
