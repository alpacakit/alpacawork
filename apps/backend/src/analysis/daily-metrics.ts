import { addAnalysisDays, perAcceptedTask, type AnalysisDays, type AnalysisHead } from '@alpacawork/contract/analysis';
import { inDays } from './calendar.js';

export const fraction = (numerator: number, denominator: number) =>
  ({ numerator, denominator, value: perAcceptedTask(numerator, denominator) });
export const average = (total: number, tasks: number) => ({ total, perTask: perAcceptedTask(total, tasks) });

const WEEK = 7;

/** The seven days before the period's last seven. */
export const weekBefore = ({ to }: AnalysisDays): AnalysisDays => ({ from: addAnalysisDays(to, 1 - 2 * WEEK), to: addAnalysisDays(to, -WEEK) });

/** Bounds for both selected periods, the days needed by the first rolling window and the week before the last. */
export function metricsStart({ period, previous }: AnalysisHead) {
  return [addAnalysisDays(period.from, 1 - WEEK), weekBefore(period).from, ...previous ? [previous.from] : []].sort()[0]!;
}

/** A civil-day window includes empty days. Only an empty denominator has no ratio. */
export function* metricDays<T>(period: AnalysisDays, days: ReadonlyMap<string, T>) {
  const window: (T | undefined)[] = [];
  for (let day = addAnalysisDays(period.from, 1 - WEEK); day <= period.to; day = addAnalysisDays(day, 1)) {
    const value = days.get(day);
    window.push(value);
    if (window.length > WEEK) window.shift();
    if (inDays(day, period)) yield { day, value, window: window.filter((each): each is T => each !== undefined) };
  }
}

export function accumulatorAt<Key, T>(items: Map<Key, T>, key: Key, create: () => T): T {
  let value = items.get(key);
  if (value === undefined) {
    value = create();
    items.set(key, value);
  }
  return value;
}
