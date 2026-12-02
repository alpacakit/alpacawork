import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { addTokenCounters, sumRunUsage, type RunContribution } from '@alpacawork/contract';
import type { AnalysisTurnCounts, AnalysisTurnRow, AnalysisTurnsInput, AnalysisTurnsView, AnalysisTurnUsage } from '@alpacawork/contract/analysis';
import type { Tally } from '../agents/adapters/tally.js';
import { tokenTotal, turnFacts, turnLaunch } from '../receiver/history-turn-work.js';
import { excerpt } from '../receiver/history-turn-words.js';
import type { HistoryTurnRecords } from '../receiver/history-turn-records.js';
import type { PublishedFrame, RecordsReader } from '../receiver/projection-contract.js';
import { recordedTurnSteps } from '../receiver/task-reads.js';
import { calendar, inDays, makeHead } from './calendar.js';
import { pageBytes, pageOf } from './paging.js';
import { type ModelRun, modelRun, median } from './rules.js';
import { analysisProject, matchingProject } from './scope.js';
import { Slices } from './slices.js';
import { matchesUsage, modelKeyOf, tallyGroups, usageGroup, usageIdentity } from './usage-axes.js';
import { askWords, turnAsk, turnAsker } from './turn-words.js';

type Usage = { total: AnalysisTurnUsage; liveFrom: readonly number[] };
type Coordinator = { id: string; usage: RunContribution };
type SummaryRow = Omit<AnalysisTurnRow, 'owner' | 'launches' | 'runMs' | 'tokens' | 'tokensUnknown' | 'live' | 'value'>;
type Summary = { row: SummaryRow; from: number; owner: ModelRun | null; usage: Usage; coordinator: Coordinator[];
  ids: string[]; link: AnalysisTurnCounts['link'] };
type Group = { key: string; label: string };
const alone = (key: string, label = key): Group[] => [{ key, label }];

export function turnUsage(launches: Iterable<RunContribution | null>, now: number | null): AnalysisTurnUsage {
  const { runs, ...usage } = sumRunUsage(launches, now);
  return { launches: runs, ...usage };
}

function addUsage(sum: AnalysisTurnUsage, usage: AnalysisTurnUsage) {
  sum.launches += usage.launches;
  sum.runMs += usage.runMs;
  sum.live += usage.live;
  sum.tokensUnknown += usage.tokensUnknown;
  if (usage.tokens) sum.tokens = addTokenCounters(sum.tokens, usage.tokens);
}
const emptyLinks = () => ({ request: 0, caller: 0, return: 0, time: 0 });

function* summary(records: RecordsReader, task: string, project: string, self: boolean): Generator<void, Summary[], void> {
  const index: HistoryTurnRecords = yield* recordedTurnSteps(records, task);
  const title = index.bundles.get(task)!.task.meta.title, rows: Summary[] = [];
  for (const turn of index.turns.values()) {
    const { boundary, merged } = turn, facts = turnFacts(index, task, turn);
    const launches: RunContribution[] = [], coordinator: Coordinator[] = [], ids: string[] = [];
    const agents = new Set<string>(), link = emptyLinks();
    let first: { run: ModelRun; at: number; number: number } | undefined;
    for (const run of facts.runs) {
      yield;
      if (self && run.task !== task) continue;
      const usage = turnLaunch(run);
      if (!usage) continue;
      launches.push(usage);
      if (!usage.live) ids.push(run.id);
      agents.add(run.placementId);
      link[index.links.get(run.id)!]++;
      if (run.task !== task || run.role !== 'owner') continue;
      const number = Number(run.id.slice(1));
      if (!first || usage.started < first.at || usage.started === first.at && number < first.number)
        first = { at: usage.started, number, run: modelRun(run) };
    }
    for (const run of turn.coordinator) {
      const usage = turnLaunch(run);
      if (usage) coordinator.push({ id: run.id, usage });
    }
    const ask = turnAsk(boundary), preview = ask && askWords(ask);
    const words = excerpt(preview?.words ?? '', 120, preview?.more);
    rows.push({ row: { task, title, project, turn: boundary.key, from: boundary.from, resultAt: boundary.result?.at ?? null, by: turnAsker(ask),
      ...words, asks: boundary.asks.length, agents: agents.size, wall: facts.ms, verdicts: facts.decisions.map(({ taken: { code, cause } }) => ({ code, cause })),
      reasons: facts.reasons, merged }, from: Date.parse(boundary.from), owner: first?.run ?? null,
      usage: { total: turnUsage(launches, null), liveFrom: launches.flatMap(run => run.live ? [run.started] : []) }, coordinator, ids, link });
    yield;
  }
  return rows;
}

const outcomes = (row: SummaryRow): readonly (AnalysisTurnRow['verdicts'][number]['code'] | 'none')[] =>
  row.verdicts.length ? [...new Set(row.verdicts.map(verdict => verdict.code))] : ['none' as const];

function groups(input: AnalysisTurnsInput, item: Summary, owner: AnalysisTurnRow['owner'], frame: PublishedFrame, tallies: ReadonlyMap<string, Tally>): Group[] {
  switch (input.by) {
    case 'agent': return owner ? alone(owner.agent) : alone('owner:none', 'No owner Run');
    case 'model': return owner ? [modelKeyOf(owner.model, owner.effort)] : alone('owner:none', 'No owner Run');
    case 'effort': return [usageGroup('effort', owner?.effort ?? null)];
    case 'project': return alone(item.row.project, frame.records.bundle(item.row.project)?.task.meta.title ?? item.row.project);
    case 'taken': return outcomes(item.row).map(key => ({ key, label: key }));
    case 'skill': case 'mcp': return [...tools(item, input.by, tallies).values()];
    default: return [];
  }
}

function tools(item: Summary, by: 'skill' | 'mcp', tallies: ReadonlyMap<string, Tally>) {
  const groups = new Map<string, Group>();
  for (const id of tallyIds(item)) {
    const tally = tallies.get(id);
    if (tally && tally.state !== 'unsupported')
      for (const group of tallyGroups(tally, by)) groups.set(group.key, group);
  }
  return groups;
}

function* tallyIds(item: Summary) {
  yield* item.ids;
  for (const { id, usage } of item.coordinator) if (!usage.live) yield id;
}

function turnTime({ total, liveFrom }: Usage, now: number) {
  return total.runMs + liveFrom.reduce((sum, started) => sum + Math.max(0, now - started), 0);
}

type Entry = { item: Summary; owner: AnalysisTurnRow['owner']; value: number | null };
function valueOf({ usage, row }: Summary, value: AnalysisTurnsInput['value'], now: number): number | null {
  switch (value) {
    case 'tokens': return tokenTotal(usage.total);
    case 'output': return usage.total.tokens?.output ?? null;
    case 'runMs': return turnTime(usage, now);
    case 'wall': return row.wall;
    case 'launches': return usage.total.launches;
    default: return null;
  }
}
const byValue = (a: Entry, b: Entry) => (b.value ?? -1) - (a.value ?? -1) ||
  b.item.from - a.item.from || b.item.row.turn.localeCompare(a.item.row.turn, 'en') || a.item.row.task.localeCompare(b.item.row.task, 'en');

function outputRow({ item, owner, value }: Entry, now: number): AnalysisTurnRow {
  const { launches, tokensUnknown, live } = item.usage.total;
  return { ...item.row, owner, launches, runMs: turnTime(item.usage, now), tokens: tokenTotal(item.usage.total), tokensUnknown, live, value };
}

/** Cache by top-level task and History version, keeping only the facts read by the list. */
export class AnalysisTurnReader {
  private generation?: string;
  private kept = new Map<string, { pv: number; rows: Promise<Summary[]> }>();

  async read(frame: PublishedFrame, input: AnalysisTurnsInput, ownProject: string | null, timeZone: string,
    models: ReadonlyMap<string, string>, tallies: ReadonlyMap<string, Tally>): Promise<AnalysisTurnsView> {
    if (this.generation !== frame.generation) { this.generation = frame.generation; this.kept = new Map(); }
    const cache = this.kept, records = frame.records, slices = new Slices(20);
    const project = analysisProject(input.project, ownProject);
    const allows = matchingProject(id => {
      const meta = records.bundle(id)?.task.meta;
      return meta && { kind: meta.kind, lifecycle: meta.lifecycle, parent: meta.parentId };
    }, project, ownProject);
    const scope = input.scope ?? 'self', zone = input.timeZone ?? timeZone, date = calendar(zone), now = Date.now();
    const candidates: Summary[] = [];
    let first = Infinity;

    for (const id of input.task ? [input.task] : records.taskIds()) {
      const meta = records.bundle(id)?.task.meta;
      const parent = meta?.parentId ? records.bundle(meta.parentId)?.task.meta : undefined;
      const projectId = meta?.kind === 'task' && meta.lifecycle !== 'deleted' ? records.projectOf(id) : undefined;
      const included = projectId && allows(projectId);
      if (input.task && !included) throw new Problem(PROBLEM_CODE.notFound, 'Task does not exist in the analysis scope');
      if (included && (input.task || parent?.kind === 'project')) {
        const self = !!input.task && scope === 'self';
        const key = self ? `${id}:self` : id, pv = frame.requiredPv.history[id] ?? 0, held = cache.get(key);
        let current = held?.pv === pv ? held : undefined;
        if (!current) {
          current = { pv, rows: slices.finish(summary(records, id, projectId, self)) };
          if (!held || held.pv <= pv) cache.set(key, current);
        }
        let available: Summary[];
        try { available = await current.rows; }
        catch (error) { if (cache.get(key) === current) cache.delete(key); throw error; }
        for (const item of available) {
          first = Math.min(first, item.from); candidates.push(item);
          if (slices.due) await slices.pause();
        }
      }
      if (slices.due) await slices.pause();
    }

    const today = date(now), head = makeHead(project, zone, today, Number.isFinite(first) ? date(Math.min(now, first)) : null, input);
    const selection = ['turns', project, ownProject, zone, head.period, input.task, input.task && scope, input.by, input.key, input.value,
      input.model, input.effort, input.effortMissing === true, input.skill, input.mcp, input.taken, input.reason];
    const breakdown = !!input.by && !input.key;
    const missingTallies = breakdown && (input.by === 'skill' || input.by === 'mcp') ? new Set<string>() : undefined;
    const grouped = new Map<string, { key: string; label: string; turns: number; tokens: number | null; fix: number }>();
    const counts: AnalysisTurnCounts = { turns: 0, unanswered: 0, oneRun: 0, wallMedianMs: null, tokensMedian: null,
      taken: { adopted: 0, fix: 0, redo: 0, addition: 0, new_request: 0, dropped: 0, none: 0 },
      usage: turnUsage([], null), coordinator: turnUsage([], null), link: emptyLinks() };
    const coordinator = new Map<string, RunContribution>(), entries: Entry[] = [], tokens: number[] = [], wall: number[] = [];
    for (const item of candidates) {
      if (slices.due) await slices.pause();
      const codes = outcomes(item.row);
      if (!inDays(date(item.from), head.period) || input.taken && !codes.includes(input.taken)) continue;
      if (input.reason && !item.row.reasons.includes(input.reason)) continue;
      const identity = item.owner && usageIdentity(item.owner, models);
      if (!matchesUsage(identity ?? { name: '', effort: null }, input)) continue;
      if (input.skill && !tools(item, 'skill', tallies).has(input.skill)) continue;
      if (input.mcp && !tools(item, 'mcp', tallies).has(input.mcp)) continue;
      const owner = item.owner && identity ? { agent: item.owner.agent, model: identity.name, effort: identity.effort } : null;
      const keys = groups(input, item, owner, frame, tallies);
      if (input.key && !keys.some(row => row.key === input.key)) continue;
      const { total } = item.usage, sum = tokenTotal(total);
      counts.turns++;
      counts.unanswered += Number(item.row.resultAt === null);
      counts.oneRun += Number(total.launches === 1);
      for (const code of codes) counts.taken[code]++;
      addUsage(counts.usage, { ...total, runMs: turnTime(item.usage, now) });
      for (const key of Object.keys(counts.link) as (keyof typeof counts.link)[]) counts.link[key] += item.link[key];
      for (const { id, usage } of item.coordinator) coordinator.set(id, usage);
      if (sum !== null) tokens.push(sum);
      wall.push(item.row.wall);
      if (breakdown) {
        if (missingTallies) for (const id of tallyIds(item)) {
          const tally = tallies.get(id);
          if (!tally || tally.state === 'unsupported') missingTallies.add(id);
        }
        for (const { key, label } of keys) {
          const row = grouped.get(key) ?? { key, label, turns: 0, tokens: null, fix: 0 };
          row.turns++;
          if (sum !== null) row.tokens = (row.tokens ?? 0) + sum;
          row.fix += Number(codes.includes('fix'));
          grouped.set(key, row);
        }
      } else entries.push({ item, owner, value: valueOf(item, input.value, now) });
    }
    counts.coordinator = turnUsage(coordinator.values(), now);
    counts.tokensMedian = median(tokens);
    counts.wallMedianMs = median(wall);
    const limit = input.limit ?? 20;
    if (breakdown) {
      const rows = [...grouped.values()].sort((a, b) => b.turns - a.turns || a.label.localeCompare(b.label, 'en') || a.key.localeCompare(b.key, 'en'));
      const page = pageOf(rows, selection, input.cursor, limit, { fits: pageBytes(row => row) });
      return { head, counts, rows: null, breakdown: { by: input.by!, rows: page.rows,
        ...(missingTallies && { usesUnknown: missingTallies.size }) }, total: page.total, cursor: page.cursor };
    }
    const page = pageOf(entries.sort(byValue), selection, input.cursor, limit, { fits: pageBytes(item => outputRow(item, now)) });
    return { head, counts, ...page, rows: page.rows.map(item => outputRow(item, now)), breakdown: null };
  }
}
