import type {
  AnalysisDays, AnalysisHead, AnalysisStatsDay, AnalysisStatsDetail, AnalysisStatsFirstOk,
  AnalysisStatsInput, AnalysisStatsModel, AnalysisStatsRecord, AnalysisStatsRow, AnalysisStatsView,
} from '@alpacawork/contract/analysis';
import { inDays } from './calendar.js';
import { pageBytes, pageOf } from './paging.js';

type Actor = Pick<AnalysisStatsModel, 'agent' | 'model' | 'effort'>;
type Cost = Pick<AnalysisStatsRecord, 'runMs' | 'tokens'>;
export type Share = Actor & Cost & Pick<AnalysisStatsRecord, 'run' | 'divisor'>;
export type Verdict = Omit<Extract<AnalysisStatsRecord, { kind: 'ok' | 'ng' }>, keyof Share> & { day: string; runNo: number | null };
export type Created = Omit<Extract<AnalysisStatsRecord, { kind: 'version' }>, keyof Share> & { day: string; runNo: number };
type Identity = Pick<AnalysisStatsRow, 'key' | 'name' | 'path' | 'catalog' | 'check' | 'deliverable' | 'task' | 'evidence'>;
export type Group = { identity: Identity; verdicts: Verdict[]; versions: Created[] };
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

function usage(terms: readonly Cost[], mean = false) {
  function metric(key: keyof Cost) {
    let sum = 0, missing = 0;
    for (const term of terms) {
      const value = term[key];
      if (value === null) missing++;
      else sum += value;
    }
    const known = terms.length - missing;
    return { missing, value: !known || (!mean && missing) ? null : mean ? sum / known : sum };
  }
  const ms = metric('runMs'), tokens = metric('tokens');
  return { runMs: ms.value, tokens: tokens.value, missingRunMs: ms.missing, missingTokens: tokens.missing };
}

/** Use the complete prefix through the first OK. An in-period recheck of a past success never starts another path. */
function firstPaths(verdicts: Verdict[], period: AnalysisDays, shares: Shares) {
  const byItem = new Map<string, Verdict[]>(), paths: Path[] = [];
  for (const verdict of verdicts) {
    if (!verdict.valid || verdict.day > period.to) continue;
    const id = verdict.task + '/' + verdict.item;
    const trail = byItem.get(id);
    if (!trail) byItem.set(id, [verdict]);
    else if (trail.at(-1)!.kind !== 'ok') trail.push(verdict);
  }
  for (const trail of byItem.values()) {
    const last = trail.at(-1)!;
    if (last.day < period.from) continue;
    const costs = trail.map(v => share(shares, v));
    const { agent, model, effort } = costs[0]!, first = { agent, model, effort };
    paths.push({ first, attempts: last.kind === 'ok' ? trail.length : 0,
      switched: costs.some(c => actorKey(c) !== actorKey(first)), ...usage(costs) });
  }
  return paths;
}

function firstOk(paths: Path[]): AnalysisStatsFirstOk {
  const passed = paths.filter(p => p.attempts > 0), reached = passed.length;
  const count = passed.reduce((sum, p) => sum + p.attempts, 0);
  return { eligible: paths.length, reached, switched: passed.filter(p => p.switched).length,
    attempts: reached ? count / reached : null, retries: reached ? (count - reached) / reached : null, ...usage(passed, true) };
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

function summarize(group: Group, period: AnalysisDays, shares: Shares, detail: boolean): AnalysisStatsDetail | null {
  const { identity, versions } = group;
  const verdicts = group.verdicts.filter(v => inDays(v.day, period));
  if (!verdicts.length && !versions.length) return null;
  const output = identity.deliverable !== null;
  const costs = (output ? versions : verdicts).map(v => share(shares, v));
  const paths = firstPaths(group.verdicts, period, shares), average = firstOk(paths);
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

/** A verdict which names multiple deliverables still contributes just once to the overall daily rate. */
function trendOf(groups: Group[], period: AnalysisDays) {
  const seen = new Set<number>(), days = new Map<string, AnalysisStatsDay>();
  for (const group of groups) for (const v of group.verdicts) {
    if (!inDays(v.day, period) || seen.has(v.seq)) continue;
    seen.add(v.seq);
    let day = days.get(v.day);
    if (!day) days.set(v.day, day = { day: v.day, ok: 0, ng: 0, ngShare: null });
    day[v.kind]++;
  }
  const trend = [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
  for (const day of trend) day.ngShare = day.ng / (day.ok + day.ng);
  return trend;
}

export function* statsView(input: AnalysisStatsInput, head: AnalysisHead, firstDay: string | null,
  groups: Group[], shares: Shares): Generator<void, AnalysisStatsView> {
  const kind = input.by === 'deliverable' ? input.kind ?? 'task' : null;
  const selection = ['stats', head.project, head.timeZone, head.period, input.by, kind, input.sort, input.key, input.records];
  const limit = input.limit ?? 100;
  const view: AnalysisStatsView = { head, by: input.by, kind, firstDay, rows: [], detail: null, records: [],
    total: 0, cursor: null, trend: [] };
  if (input.records) {
    const group = groups[0];
    const sources: Activity[] = input.records === 'versions' ? group?.versions ?? [] :
      (group?.verdicts ?? []).filter(v => inDays(v.day, head.period) && (input.records !== 'linked' || v.subjects.length));
    const render = (source: Activity): AnalysisStatsRecord => {
      const { day: _, runNo: __, ...record } = source;
      return { ...record, ...share(shares, source) };
    };
    const page = pageOf([...sources].reverse(), selection, input.cursor, limit, { fits: pageBytes(render) });
    return { ...view, records: page.rows.map(render), total: page.total, cursor: page.cursor };
  }
  view.trend = trendOf(groups, head.period);
  const rows: AnalysisStatsRow[] = [];
  for (const group of groups) {
    const result = summarize(group, head.period, shares, !!input.key);
    if (input.key) return { ...view, detail: result };
    if (result) rows.push(result.row);
    yield;
  }
  return { ...view, ...pageOf(rows.sort(rank(input.sort)), selection, input.cursor, limit,
    { fits: pageBytes((row: AnalysisStatsRow) => row) }) };
}
