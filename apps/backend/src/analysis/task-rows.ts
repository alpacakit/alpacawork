/** Every list of tasks, whichever number it stands behind: the order it comes in, what a search keeps, and what a row tells of its task. */
import type { AnalysisListInput } from '@alpacawork/contract/analysis';
import { matchesTaskText } from '../control/task-views.js';
import { acceptedLaunches } from './accepted-selection.js';
import type { FactLaunch, Unit } from './facts.js';
import { runCost, totalCost, type RatesOf } from './run-cost.js';
import type { Slices } from './slices.js';

/** `unit`: none for a task that is counted under another. `runs`: the Runs the list counts of it, where it counts Runs. */
type Costed = { unit: Unit | undefined; runs?: readonly FactLaunch[] };
/** `value`: what the list was opened for, by task. */
export type ListedTask = Costed & { id: string; title: string; value: number | null };
type Arranged = Pick<AnalysisListInput, 'order' | 'text'>;
export type CostOf = (row: Costed) => number | null;

/**
 * What a list's task cost: the Runs the list counts of it, so that its rows add up to the amount it was opened from, else
 * all of it and of those under it from its request to its acceptance, or so far. Null when one of those Runs has no known price.
 */
export function taskCosts(ratesOf: RatesOf, models: ReadonlyMap<string, string>, now: number): CostOf {
  const costs = new Map<object, number | null>();
  const runsOf = (unit: Unit) => acceptedLaunches({ unit, at: unit.outcome.acceptedAt ? Date.parse(unit.outcome.acceptedAt) : now });
  return ({ unit, runs }) => {
    const of = runs ?? unit;
    if (!of) return null;
    let cost = costs.get(of);
    if (cost === undefined) costs.set(of, cost = totalCost((runs ?? runsOf(unit!)).map(run => runCost(run, models, ratesOf))));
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

/** The most first by `order`; among equals the last to end first, then by number. */
export async function orderTasks<T extends ListedTask>(rows: Iterable<T>, order: AnalysisListInput['order'], costOf: CostOf, slices: Slices): Promise<T[]> {
  const keyed: { row: T; by: number | null; ended: number | null; number: number }[] = [];
  for (const row of rows) {
    const ended = endedMs(row.unit);
    keyed.push({ row, ended, by: order === 'day' ? ended : order === 'cost' ? costOf(row) : row.value, number: Number(row.id.slice(1)) });
    if (slices.due) await slices.pause();
  }
  return keyed.sort((a, b) => descending(a.by, b.by) || descending(a.ended, b.ended) || a.number - b.number).map(({ row }) => row);
}

export const searchTasks = <T extends ListedTask>(rows: readonly T[], text: Arranged['text']) =>
  text === undefined ? rows : rows.filter(({ id, title }) => matchesTaskText(text, [id, title]));
