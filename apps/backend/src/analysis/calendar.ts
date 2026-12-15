import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { addAnalysisDays as addDays, analysisChartStart, analysisPeriodDays, analysisRecordStart, analysisWeekday, countAnalysisDays, type AnalysisBucket, type AnalysisDays, type AnalysisHead, type AnalysisPeriod } from '@alpacawork/contract/analysis';

export const monday = (day: string) => addDays(day, -analysisWeekday(day));
export const serverZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

/**
 * The local day of an instant in a zone. A zone's day turns only at a quarter hour (every offset in use is whole
 * quarters), so the day of each quarter hour whose start and end fall on one day is kept and shared by every read: the
 * days of a long record are worked out once, not once per Run and read. Few zones are kept; the one least used goes.
 */
const QUARTER = 900_000;
const ZONES_KEPT = 8;
const zones = new Map<string, { format: (time: number) => string; days: Map<number, string> }>();
export function calendar(timeZone: string) {
  let zone = zones.get(timeZone);
  if (zone) zones.delete(timeZone);
  else {
    const formatter = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    zone = { format: time => formatter.format(time), days: new Map() };
    if (zones.size >= ZONES_KEPT) zones.delete(zones.keys().next().value!);
  }
  zones.set(timeZone, zone);
  const { format, days } = zone;
  return (time: number) => {
    const quarter = Math.floor(time / QUARTER);
    const kept = days.get(quarter);
    if (kept !== undefined) return kept;
    const day = format(time);
    if (day === format(quarter * QUARTER) && day === format(quarter * QUARTER + QUARTER - 1)) days.set(quarter, day);
    return day;
  };
}

/** Last millisecond of a closed civil day in the same zone used to date the record. */
export function endOfDay(day: string, date: ReturnType<typeof calendar>) {
  const midnight = Date.parse(day);
  // Start after every possible local end of this day. Search back by quarter hours so even a
  // day that repeats around midnight uses its final end; the last quarter gives the exact boundary.
  let after = midnight + 2 * 86_400_000;
  while (date(after - QUARTER) > day) after -= QUARTER;
  let before = after - QUARTER;
  while (after - before > 1) {
    const at = Math.floor((after + before) / 2);
    if (date(at) > day) after = at;
    else before = at;
  }
  return before;
}

export function makeHead(project: string | null, timeZone: string, today: string, firstDay: string | null,
  input: { period?: AnalysisPeriod; end?: string; from?: string; to?: string }): AnalysisHead {
  const end = input.to ?? input.end ?? today;
  if (end > today || input.end && firstDay !== null && end < firstDay || input.period === 'all' && input.end && end !== today)
    throw new Problem(PROBLEM_CODE.invalidInput, 'Choose an end day within the available history. All time ends today.');
  const first = analysisRecordStart({ firstDay, today });
  const head = { timeZone, today, firstDay, project, previous: null };
  let from = input.from;
  if (!from) {
    if (!input.period || input.period === 'all') return { ...head, period: { from: first, to: today } };
    from = addDays(end, 1 - analysisPeriodDays[input.period]);
  }
  const size = countAnalysisDays(from, end);
  const before = addDays(from, -size);
  return { ...head, period: { from, to: end }, previous: before < first ? null : { from: before, to: addDays(from, -1) } };
}

export const inDays = (day: string, range: AnalysisDays | null) => range !== null && range.from <= day && day <= range.to;

const mondays = new Map<string, string>();
export function bucketStart(day: string, bucket: AnalysisBucket): string {
  if (bucket === 'day') return day;
  if (bucket === 'month') return day.slice(0, 7) + '-01';
  // Days are few and asked for again and again (each launch's): each Monday is worked out once.
  let start = mondays.get(day);
  if (start === undefined) mondays.set(day, start = monday(day));
  return start;
}

export function buckets(first: string | null, today: string, bucket: AnalysisBucket) {
  const result: (AnalysisDays & { complete: boolean })[] = [];
  if (!first) return result;
  for (let start = bucketStart(first, bucket); start <= today;) {
    const next = bucket === 'month' ? addDays(start, 32).slice(0, 7) + '-01'
      : addDays(start, bucket === 'day' ? 1 : 7);
    const end = addDays(next, -1);
    result.push({ from: start < first ? first : start, to: end > today ? today : end, complete: first <= start && end <= today });
    start = next;
  }
  return result;
}

export function periodBuckets(head: AnalysisHead, range: AnalysisDays | null, bucket: AnalysisBucket) {
  const first = analysisChartStart(head);
  if (!range || range.to < first) return [];
  const from = range.from < first ? first : range.from;
  return buckets(from, range.to, bucket).map(point => ({ ...point, complete: point.complete && point.to < head.today }));
}
