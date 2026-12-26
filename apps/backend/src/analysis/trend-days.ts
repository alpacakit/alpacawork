/** The days each point of a trend counts: by day, week and month. */
import { addAnalysisDays, type AnalysisBucket, type AnalysisDays, type AnalysisHead } from '@alpacawork/contract/analysis';
import { buckets, bucketStart } from './calendar.js';
import { weeksOf } from './compare-views.js';

export type TrendDays = AnalysisDays & { /** Whether the record holds the whole of the days. */ complete: boolean };
type Head = Pick<AnalysisHead, 'period' | 'firstDay'>;

function bucketDays(period: AnalysisDays, bucket: AnalysisBucket): (AnalysisDays & { complete?: boolean })[] {
  if (bucket === 'day') return buckets(period.from, period.to, 'day');
  if (bucket === 'week') return weeksOf(period, Infinity);
  const last = bucketStart(period.to, 'month'), before = bucketStart(addAnalysisDays(last, -1), 'month'), first = bucketStart(period.from, 'month');
  return buckets(first < before ? first : before, period.to, 'month');
}

/** Each day of the period; whole weeks back from its last day; calendar months. Weeks and months are at least two, so the last has one to be read against. */
export const trendDays = ({ period, firstDay }: Head, bucket: AnalysisBucket): TrendDays[] =>
  bucketDays(period, bucket).map(({ from, to, complete = true }) => ({ from, to, complete: complete && firstDay !== null && firstDay <= from }));

/** The first day any of the points counts. */
export const trendStart = (head: Head) =>
  (['day', 'week', 'month'] as const).map(bucket => trendDays(head, bucket)[0]!.from).sort()[0]!;
