import { runUsageTokens, totalTokenCounters } from '@alpacawork/contract';
import { perAcceptedTask, type AnalysisDimensionBy, type AnalysisHead, type AnalysisUsageDimensionsView,
  type AnalysisUsageInput } from '@alpacawork/contract/analysis';
import { acceptanceOf, withoutCorrection } from './core-metrics.js';
import { accumulatorAt } from './daily-metrics.js';
import { acceptedLaunches, type AcceptedUnit } from './accepted-selection.js';
import type { FactLaunch } from './facts.js';
import { pageBytes, pageOf } from './paging.js';
import type { Slices } from './slices.js';

export type DimensionKey = Pick<AnalysisUsageDimensionsView["rows"][number], "key" | "label" | "status">;
const noRun: DimensionKey = { key: 'run:none', label: 'No recorded launch', status: 'noRun' };
type AxisKeys = (run: FactLaunch, axis: AnalysisDimensionBy) => readonly DimensionKey[];

export type MakerRuns = (runs: readonly FactLaunch[]) => readonly FactLaunch[];

/** Accepted work counts once under what made it (its model, effort and agent), and under every skill, tool and role it used. */
export function acceptedDimensionKeys(by: AnalysisDimensionBy, accepted: AcceptedUnit,
  makers: MakerRuns, keysOf: AxisKeys): readonly DimensionKey[] {
  const runs = acceptedLaunches(accepted);
  if (by === 'model' || by === 'agent' || by === 'effort') {
    const [run] = makers(runs);
    return run ? keysOf(run, by) : [noRun];
  }
  const keys = new Map<string, DimensionKey>();
  for (const run of runs) for (const key of keysOf(run, by)) keys.set(key.key, key);
  return [...keys.values()];
}

export async function dimensionMetrics(head: AnalysisHead, input: AnalysisUsageInput, by: AnalysisDimensionBy,
  accepted: readonly AcceptedUnit[], launches: Iterable<{ run: FactLaunch }>,
  makers: MakerRuns, keysOf: AxisKeys, slices: Slices): Promise<AnalysisUsageDimensionsView> {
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
    for (const key of acceptedDimensionKeys(by, item, makers, keysOf)) {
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
