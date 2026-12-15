import type {
  AnalysisBucket, AnalysisDays, AnalysisHead, AnalysisStatsDetail, AnalysisStatsTrend, AnalysisStatsFirstOk,
  AnalysisStatsInput, AnalysisStatsModel, AnalysisStatsRecord, AnalysisStatsRow, AnalysisStatsView,
} from '@alpacawork/contract/analysis';
import { bucketStart, inDays, periodBuckets } from './calendar.js';
import { pageBytes, pageOf } from './paging.js';

type Actor = Pick<AnalysisStatsModel, 'agent' | 'model' | 'effort'>;
type Cost = Pick<AnalysisStatsRecord, 'runMs' | 'tokens'>;
export type Share = Actor & Cost & Pick<AnalysisStatsRecord, 'run' | 'divisor'>;
export type Verdict = Omit<Extract<AnalysisStatsRecord, { kind: 'ok' | 'ng' }>, keyof Share> & { day: string; runNo: number | null };
export type Created = Omit<Extract<AnalysisStatsRecord, { kind: 'version' }>, keyof Share> & { day: string; runNo: number };
type Identity = Pick<AnalysisStatsRow, 'key' | 'name' | 'path' | 'catalog' | 'check' | 'deliverable' | 'task' | 'evidence'>;
export type Group = { identity: Identity; verdicts: Verdict[]; versions: Created[] };
export type Selected = Group & { trails: Verdict[][] };
type Activity = Verdict | Created;
type Path = { attempts: number; first: Actor; switched: boolean } & Cost;
type Shares = ReadonlyMap<number, Share>;
const actorKey = ({ agent, model, effort }: Actor) => JSON.stringify([agent, model, effort]);
const unknown: Share = { run: null, agent: null, model: null, effort: null, runMs: null, tokens: null, divisor: null };

function share(shares: Shares, input: Activity): Share {
  if (input.runNo === null) return unknown;
  const value = shares.get(input.runNo);
  if (!value) throw new Error('Missing statistics Run ' + input.runNo);
  return value;
}

function usage(terms: readonly Cost[], mode: 'total' | 'path' | 'mean' = 'total') {
  function metric(key: keyof Cost) {
    let sum = 0, missing = 0;
    for (const term of terms) {
      const value = term[key];
      if (value === null) missing++;
      else sum += value;
    }
    const known = terms.length - missing;
    // A partial total is useful on its own, but would understate a path in a first-OK average.
    if (!known || (mode === 'path' && missing)) return { missing, value: null };
    return { missing, value: mode === 'mean' ? sum / known : sum };
  }
  const ms = metric('runMs'), tokens = metric('tokens');
  return { runMs: ms.value, tokens: tokens.value, missingRunMs: ms.missing, missingTokens: tokens.missing };
}

/** Use the complete prefix through the first OK. An in-period recheck of a past success never starts another path. */
export function inPeriod(group: Group, period: AnalysisDays, records: AnalysisStatsInput['records']): Selected {
  const verdicts = group.verdicts.filter(v => inDays(v.day, period) && (records !== 'linked' || v.subjects.length));
  const selected: Selected = { ...group, verdicts, trails: [] };
  if (records || !verdicts.length) return selected;
  const byItem = new Map<string, Verdict[]>();
  for (const verdict of group.verdicts) {
    if (!verdict.valid || verdict.day > period.to) continue;
    const id = verdict.task + '/' + verdict.item;
    const trail = byItem.get(id);
    if (!trail) byItem.set(id, [verdict]);
    else if (trail.at(-1)!.kind !== 'ok') trail.push(verdict);
  }
  for (const trail of byItem.values()) {
    if (trail.at(-1)!.day >= period.from) selected.trails.push(trail);
  }
  return selected;
}

function firstPaths(trails: Verdict[][], shares: Shares) {
  const paths: Path[] = [];
  for (const trail of trails) {
    const last = trail.at(-1)!;
    const costs = trail.map(v => share(shares, v));
    const { agent, model, effort } = costs[0]!, first = { agent, model, effort };
    paths.push({ first, attempts: last.kind === 'ok' ? trail.length : 0,
      switched: costs.some(c => actorKey(c) !== actorKey(first)), ...usage(costs, 'path') });
  }
  return paths;
}

function firstOk(paths: Path[]): AnalysisStatsFirstOk {
  const passed = paths.filter(p => p.attempts > 0), reached = passed.length;
  const count = passed.reduce((sum, p) => sum + p.attempts, 0);
  return { eligible: paths.length, reached, switched: passed.filter(p => p.switched).length,
    attempts: reached ? count / reached : null, retries: reached ? (count - reached) / reached : null, ...usage(passed, 'mean') };
}

function models(costs: Share[], paths: Path[], deliverable: boolean) {
  const groups = new Map<string, { actor: Actor; costs: Cost[]; paths: Path[] }>();
  function forActor({ agent, model, effort }: Actor) {
    const actor = { agent, model, effort }, key = actorKey(actor);
    let group = groups.get(key);
    if (!group) groups.set(key, group = { actor, costs: [], paths: [] });
    return group;
  }
  for (const cost of costs) forActor(cost).costs.push(cost);
  // A path may have started with a different model before the period.
  if (!deliverable) for (const path of paths) forActor(path.first).paths.push(path);
  return [...groups.values()].map(g => ({ ...g.actor, count: g.costs.length, ...usage(g.costs),
    firstOk: deliverable ? null : firstOk(g.paths) }))
    .sort((a, b) => b.count - a.count || actorKey(a).localeCompare(actorKey(b), 'en'));
}

function summarize(group: Selected, shares: Shares, detail: boolean): AnalysisStatsDetail {
  const { identity, versions, verdicts } = group;
  const output = identity.deliverable !== null;
  const costs = (output ? versions : verdicts).map(v => share(shares, v));
  const paths = firstPaths(group.trails, shares), average = firstOk(paths);
  const histogram = new Map<number, number>();
  if (detail) for (const p of paths) histogram.set(p.attempts, (histogram.get(p.attempts) ?? 0) + 1);
  const ok = verdicts.filter(v => v.kind === 'ok').length;
  const row: AnalysisStatsRow = {
    ...identity, ok, ng: verdicts.length - ok, linked: verdicts.filter(v => v.subjects.length).length,
    tasks: new Set(verdicts.map(v => v.task)).size, items: new Set(verdicts.map(v => v.task + '/' + v.item)).size,
    versions: versions.length, changes: versions.some(v => v.changes !== null)
      ? versions.reduce((sum, v) => sum + (v.changes ?? 0), 0) : null,
    pathOnly: versions.reduce((sum, v) => sum + v.pathOnly, 0),
    ...usage(costs), firstOk: average, small: average.reached < 5,
  };
  return { row, models: detail ? models(costs, paths, output) : [],
    distribution: [...histogram].sort(([a], [b]) => (a || Infinity) - (b || Infinity)).map(([attempts, items]) => ({ attempts, items })) };
}

function rank(sort: AnalysisStatsInput['sort']) {
  const count = (r: AnalysisStatsRow) => r.deliverable ? r.versions : r.ok + r.ng;
  const metric = (r: AnalysisStatsRow) => sort === 'retries' ? r.firstOk.retries
    : !sort || sort === 'count' ? count(r) : r[sort];
  return (a: AnalysisStatsRow, b: AnalysisStatsRow) =>
    (sort === 'retries' ? Number(a.small) - Number(b.small) : 0) ||
    (metric(b) ?? -1) - (metric(a) ?? -1) || count(b) - count(a) || a.key.localeCompare(b.key, 'en', { numeric: true });
}

/** A verdict that names multiple deliverables contributes only once to the overall share. */
function trendOf(groups: Selected[], head: AnalysisHead, bucket: AnalysisBucket): AnalysisStatsTrend {
  const points: AnalysisStatsTrend['points'] = periodBuckets(head, head.period, bucket)
    .map(span => ({ ...span, ok: 0, ng: 0, ngShare: null }));
  const bins = new Map(points.map(point => [bucketStart(point.from, bucket), point]));
  const seen = new Set<number>();
  for (const group of groups) for (const verdict of group.verdicts) {
    if (seen.has(verdict.seq)) continue;
    seen.add(verdict.seq);
    bins.get(bucketStart(verdict.day, bucket))![verdict.kind]++;
  }
  for (const point of points) {
    const count = point.ok + point.ng;
    if (count) point.ngShare = point.ng / count;
  }
  return { bucket, points };
}

function page<T>(input: AnalysisStatsInput, head: AnalysisHead, rows: T[], fits?: (row: T) => boolean) {
  const selection = ['stats', head.project, head.timeZone, head.period, input.by, input.kind, input.sort, input.key, input.records];
  return pageOf(rows, selection, input.cursor, input.limit ?? 100, { fits });
}

/** Bound Run and comparison lookups to the requested window before applying the response byte limit. */
export function sourcePage(input: AnalysisStatsInput, head: AnalysisHead, group?: Selected, fits?: (row: Activity) => boolean) {
  const newest: Activity[] = input.records === 'versions'
    ? [...(group?.versions ?? [])].sort((a, b) => b.version - a.version)
    : [...(group?.verdicts ?? [])].reverse();
  return page(input, head, newest, fits);
}

export function* statsView(input: AnalysisStatsInput, head: AnalysisHead, firstDay: string | null,
  groups: Selected[], shares: Shares): Generator<void, AnalysisStatsView> {
  const kind = input.by === 'deliverable' ? input.kind ?? 'task' : null;
  const view: AnalysisStatsView = { head, by: input.by, kind, firstDay, rows: [], detail: null, records: [],
    total: 0, cursor: null, trend: null };
  if (input.records) {
    const render = (source: Activity): AnalysisStatsRecord => {
      const { day: _, runNo: __, ...record } = source;
      return { ...record, ...share(shares, source) };
    };
    const { rows, total, cursor } = sourcePage(input, head, groups[0], pageBytes(render));
    return { ...view, records: rows.map(render), total, cursor };
  }
  view.trend = trendOf(groups, head, input.bucket ?? 'day');
  const rows: AnalysisStatsRow[] = [];
  for (const group of groups) {
    const result = summarize(group, shares, !!input.key);
    if (input.key) return { ...view, detail: result };
    rows.push(result.row);
    yield;
  }
  return { ...view, ...page(input, head, rows.sort(rank(input.sort)), pageBytes((row: AnalysisStatsRow) => row)) };
}
