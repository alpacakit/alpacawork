/** Every list of tasks, whichever number it stands behind: the order it comes in, what a search keeps, and what a row tells of its task. */
import type { AnalysisListInput } from '@alpacawork/contract/analysis';
import { matchesTaskText } from '../control/task-views.js';
import { acceptedLaunches } from './accepted-selection.js';
import type { Unit } from './facts.js';
import { readRates, runCost, totalCost } from './run-cost.js';
import type { Slices } from './slices.js';

/** `value`: what the list was opened for, by task. `unit`: none for a task that is counted under another. */
export type ListedTask = { id: string; title: string; value: number | null; unit: Unit | undefined };
type Arranged = Pick<AnalysisListInput, 'sort' | 'text'>;
export type CostOf = (unit: Unit | undefined) => number | null;

/** What a task and those under it cost from its request to its acceptance, or so far; null when a Run of it has no known price. */
export async function taskCosts(root: string, models: ReadonlyMap<string, string>, now: number): Promise<CostOf> {
  const ratesOf = await readRates(root), costs = new Map<Unit, number | null>();
  return unit => {
    if (!unit) return null;
    let cost = costs.get(unit);
    if (cost === undefined) {
      const at = unit.outcome.acceptedAt ? Date.parse(unit.outcome.acceptedAt) : now;
      costs.set(unit, cost = totalCost(acceptedLaunches({ unit, at }).map(run => runCost(run, models, ratesOf))));
    }
    return cost;
  };
}

/** When a task ended: accepted or stopped by the user, or reported done and not accepted. */
export const endsOf = (unit: Unit | undefined) => ({ finishedAt: unit?.outcome.finishedAt ?? null,
  ...(unit?.outcome.doneAt ? { doneAt: unit.outcome.doneAt } : {}) });
const endedMs = (unit: Unit | undefined) => {
  const { finishedAt, doneAt } = endsOf(unit), at = finishedAt ?? doneAt;
  return at === undefined ? null : Date.parse(at);
};
/** The most first; one with nothing to order by, last. */
const descending = (a: number | null, b: number | null) =>
  a === null || b === null ? Number(a === null) - Number(b === null) : b - a;

/** The most first by `sort`; among equals the last to end first, then by number. */
export async function orderTasks<T extends ListedTask>(rows: Iterable<T>, sort: AnalysisListInput['sort'], costOf: CostOf, slices: Slices): Promise<T[]> {
  const keyed: { row: T; by: number | null; ended: number | null; number: number }[] = [];
  for (const row of rows) {
    const ended = endedMs(row.unit);
    keyed.push({ row, ended, by: sort === 'day' ? ended : sort === 'cost' ? costOf(row.unit) : row.value, number: Number(row.id.slice(1)) });
    if (slices.due) await slices.pause();
  }
  return keyed.sort((a, b) => descending(a.by, b.by) || descending(a.ended, b.ended) || a.number - b.number).map(({ row }) => row);
}

export const searchTasks = <T extends ListedTask>(rows: readonly T[], text: Arranged['text']) =>
  text === undefined ? rows : rows.filter(({ id, title }) => matchesTaskText(text, [id, title]));
