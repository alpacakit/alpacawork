import type { AnalysisChangeResultsInput } from '@alpacawork/contract/change-results';
import type { AnalysisCompareInput } from '@alpacawork/contract/analysis-compare';
import { countedProject, readChangeResults } from './change-result-reads.js';
import { readCompareChoices, readComparison, runFigures } from './compare.js';
import { acceptedCosts, modelCosts } from './cost-metrics.js';
import { perTaskStart } from './per-task-trend.js';
import { trendStart } from './trend-days.js';
import { outputSpeed, usageTotals } from './usage-totals.js';
import { acceptanceOf, coreMetrics, withoutCorrection } from './core-metrics.js';
import { reworkMetrics } from './rework-metrics.js';
import { performance } from 'node:perf_hooks';
import type { DatabaseSync } from 'node:sqlite';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { runUsageTokens, sumRunUsage, totalTokenCounters } from '@alpacawork/contract';
import { ControlStore, type ChangeLog } from '@alpacawork/db';
import { addAnalysisDays as addDays, analysisTokenParts, analysisTokenTotal, analysisUserWaitMs,
  hasAnalysisUsageFilters, isAnalysisAxisBy, isAnalysisTallyBy, perAcceptedTask, type AnalysisAcceptedTotals, type AnalysisBucket, type AnalysisDays, type AnalysisHead,
  type AnalysisTurnsInput, type AnalysisAxisBy, type AnalysisJudgment, type AnalysisJudgmentCounts, type AnalysisListInput, type AnalysisModel, type AnalysisTallyBy, type AnalysisTaskInput, type AnalysisTaskBy,
  type AnalysisTaskCounts, type AnalysisTasksInput, type AnalysisTasksView, type AnalysisWork, type AnalysisUnitList,
  type AnalysisUnitValues, type AnalysisUsageBy, type AnalysisUsageCounts, type AnalysisUsageFilters, type AnalysisUsageInput,
  analysisAxisBy, analysisDimensionBy, type AnalysisDimensionBy, type AnalysisTasksProcessView, type AnalysisTasksWaitingView,
  type AnalysisTasksBreakdownView, type AnalysisUsageBreakdownView, type AnalysisUsageHistoryBreakdownView, type AnalysisUsageChoicesView, type AnalysisUsageView } from '@alpacawork/contract/analysis';
import { authorize, type Caller } from '../control/authorize.js';
import { Kept, SLICE_MS, Slices } from './slices.js';
import type { Tally } from '../agents/adapters/tally.js';
import { finishedClock, roundsOf, summedRoundsOf, unitWaits, type AnalysisFacts, type FactLaunch, type Unit, type Waste } from './facts.js';
import { bucketStart, buckets, calendar, endOfDay, inDays, makeHead, monday, serverZone } from './calendar.js';
import { clocks, emptyClock, iso, lastEndedAt, median, shareOf, unitMarks, type ModelRun } from './rules.js';
import { waitAge, waitAt, waitingSnapshots } from './waiting.js';
import { CluesSum, DecisionSum, waitsOf, waitsOfResult } from './clues.js';
import { addSplit, emptySplit, splitWaits, type WaitSplit } from './presence.js';
import { readConditionChanges } from './timeline-reads.js';
import { analysisChartStart, type AnalysisConditionChangesInput } from '@alpacawork/contract/analysis';
import { matchesUsage, modelKeyOf, recordedModelName, tallyCalls, tallyGroups, usageGroup, usageIdentity, type UsageIdentity } from './usage-axes.js';
import { analysisProject, matchingProject } from './scope.js';
import { pageOf } from './paging.js';
import { checkDetail } from './check-detail.js';
import { readAcceptedChecks, summarizeChecks } from './check-metrics.js';
import { acceptedMembers, type AcceptedUnit } from './accepted-selection.js';
import { AnalysisStore } from './analysis-store.js';
import { summarizeProcessFacts } from './process-facts.js';
import { judgedBy, makerRuns, readVerdictsBy } from './compared-work.js';
import { acceptedDimensionKeys, dimensionMetrics, type DimensionKey, type MakerRuns } from './dimension-metrics.js';
import { acceptedDrilldown, acceptedTaskDrilldown, accumulateTask, drillPage, failureDrilldown, taskDrillPage, type CountedTask, type TaskReading } from './drilldown.js';
import { readRates } from './run-cost.js';
import { endsOf, orderTasks, searchTasks, taskCosts, type CostOf, type ListedTask } from './task-rows.js';
import { failureRows, launchRow, launchState, operationMetrics } from './operation-metrics.js';
import { AnalysisTurnReader } from './turn-reads.js';
import type { PublishedFrame } from '../receiver/projection-contract.js';

type DatedUnit = { day: string; unit: Unit };
type CountedUnit = DatedUnit & { deliverablePrCount: number };
type DatedJudgment = DatedUnit & { kind: AnalysisJudgment };

function judgmentCounts(items: readonly DatedJudgment[]): AnalysisJudgmentCounts {
  const counts = { answers: 0, accepts: 0, sendBacks: 0, stops: 0 };
  for (const { kind } of items) counts[kind]++;
  return counts;
}
/**
 * A launch with its local day and its unit (`root`, and `slot`, the unit's own number for counting units once). Whether it
 * began its conversation is read from the facts it is counted with (`AnalysisFacts.first`): another unit's Run can change it.
 */
type DatedLaunch = { day: string; root: string; slot: number; run: FactLaunch; waste: Waste | undefined };
type WaitingSnapshot = Awaited<ReturnType<typeof waitingSnapshots>> extends Map<number, infer V> ? V : never;
type TaskSeriesPoint = NonNullable<AnalysisTasksView['series']>['points'][number];
type GroupValue = { key: string; label: string };
type DimensionValue = GroupValue & { model?: { name: string }; effort?: string | null };
type TaskDimensionValue = GroupValue & { model?: AnalysisModel; noOwnerRun?: true };
const group = <T, D extends GroupValue>(items: Iterable<T>, keys: (item: T) => readonly D[]) => {
  const result = new Map<string, D & { items: T[] }>();
  for (const item of items) for (const dimension of keys(item)) {
    const found = result.get(dimension.key);
    if (found) found.items.push(item);
    else result.set(dimension.key, { ...dimension, items: [item] });
  }
  return result;
};
const single = (key: string, label = key) => [{ key, label }];
const compareKey = (a: { label: string; key: string }, b: { label: string; key: string }) =>
  a.label.localeCompare(b.label, 'en') || a.key.localeCompare(b.key, 'en');
const compareTask = (a: Unit, b: Unit) => Number(a.node.id.slice(1)) - Number(b.node.id.slice(1));

function taskCounts(units: readonly DatedUnit[]): AnalysisTaskCounts {
  let passed = 0, accepted = 0, stopped = 0, doneUnaccepted = 0;
  for (const { unit: { outcome } } of units) {
    if (outcome.passed) passed++;
    if (outcome.acceptedAt) accepted++;
    else if (outcome.stoppedAt) stopped++;
    else if (outcome.doneAt) doneUnaccepted++;
  }
  return { passed, reworked: accepted - passed, stopped, doneUnaccepted, accepted, finished: accepted + stopped, share: shareOf(passed, accepted) };
}
/** Accepted or stopped: a unit done without acceptance is dated too, but is not among the finished. */
const isFinished = (unit: Unit) => !!unit.outcome.finishedAt;
function creditAcceptedPrs(units: readonly DatedUnit[]): Map<Unit, number> {
  // Attribute a PR in the project scope before selecting dates or task groups.
  const first = new Map<string, { unit: Unit; acceptedAt: string }>();
  for (const { unit } of units) {
    const { acceptedAt } = unit.outcome;
    if (!acceptedAt) continue;
    for (const link of unit.deliverablePrs) {
      const earlier = first.get(link);
      if (!earlier || acceptedAt < earlier.acceptedAt ||
        acceptedAt === earlier.acceptedAt && compareTask(unit, earlier.unit) < 0) {
        first.set(link, { unit, acceptedAt });
      }
    }
  }
  const counts = new Map<Unit, number>();
  for (const { unit } of first.values()) counts.set(unit, (counts.get(unit) ?? 0) + 1);
  return counts;
}
/** `waits`: a unit's waits split and canonical settled flag (clues.waitsOfResult over the facts counted). */
type Waits = (unit: Unit) => { split: WaitSplit; settled: boolean };
function acceptedTotals(units: readonly CountedUnit[], waits: Waits): { accepted: AnalysisAcceptedTotals; settled: boolean } {
  let submits = 0, questions = 0, deliverablePrs = 0, noQuestions = 0, passedNoQuestions = 0;
  let settled = true;
  const leads: number[] = [], time = emptyClock(), clues = new CluesSum();
  const rounds = { first: { ms: 0, tokens: 0 }, later: { ms: 0, tokens: 0 } };
  for (const { unit, deliverablePrCount } of units) {
    if (!unit.outcome.acceptedAt) continue;
    leads.push(unit.outcome.leadMs!);
    submits += unit.outcome.submits; questions += unit.questions;
    deliverablePrs += deliverablePrCount;
    if (unit.asked.every(question => question.accept)) {
      noQuestions++;
      if (unit.outcome.passed) passedNoQuestions++;
    }
    const clock = finishedClock(unit)!.time;
    time.review += clock.review; time.answer += clock.answer; time.ai += clock.ai; time.other += clock.other;
    const waitResult = waits(unit);
    if (!waitResult.settled) settled = false;
    clues.add(unit, waitResult.split);
    const unitRounds = summedRoundsOf(unit);
    for (const key of ['first', 'later'] as const) {
      rounds[key].ms += unitRounds[key].ms;
      rounds[key].tokens += unitRounds[key].tokens;
    }
  }
  return {
    accepted: { leadMedianMs: median(leads), submits, questions, deliverablePrs, time, ...clues.clues(), noQuestions, passedNoQuestions, rounds },
    settled,
  };
}

/** Counts distinct units (by slot) again and again, each count in one pass, without a set per count. */
const seen = { marks: new Uint32Array(0), round: 0 };
function newCount() {
  if (++seen.round === 0xffffffff) { seen.marks.fill(0); seen.round = 1; }
}
function firstSeen(slot: number) {
  if (slot >= seen.marks.length) { const grown = new Uint32Array(Math.max(slot + 1, seen.marks.length * 2)); grown.set(seen.marks); seen.marks = grown; }
  if (seen.marks[slot] === seen.round) return false;
  seen.marks[slot] = seen.round;
  return true;
}
function* launchRuns(items: Iterable<DatedLaunch>) {
  for (const item of items) yield item.run;
}

function addWaste(wasted: AnalysisUsageCounts['wasted'], run: FactLaunch, waste: Waste | undefined) {
  if (!waste) return 0;
  const counters = runUsageTokens(run), tokens = counters ? totalTokenCounters(counters) : 0;
  wasted[waste] += tokens;
  return tokens;
}

function usageCounts(items: readonly DatedLaunch[], first: ReadonlySet<string>, now: number): AnalysisUsageCounts {
  let newConversations = 0, tasks = 0;
  const wasted = { stopped: 0, stalled: 0 };
  newCount();
  for (const { run, slot, waste } of items) {
    if (first.has(run.id)) newConversations++;
    if (firstSeen(slot)) tasks++;
    addWaste(wasted, run, waste);
  }
  const { runs, runMs, tokens, tokensUnknown, live } = sumRunUsage(launchRuns(items), now);
  return { launches: runs, runMs, live, newConversations, tokensUnknown, tasks, tokens: analysisTokenParts(tokens), wasted };
}

/**
 * A scope's launches summed day by day: the usage of any whole days is the sum of their days (by the one Run rule,
 * sumRunUsage), with the launches still running counted to now and each unit once. Made once per reading of the facts
 * (giving the loop back as it goes), so a span, the span before, the whole record and every bin of a chart each read
 * only their days; it also holds each day's launches, so a span's launches are read without going through the others.
 */
export class DailyUsage {
  private readonly days: string[] = [];
  private readonly ended: { runs: number; runMs: number; tokensUnknown: number; newConversations: number;
    output: number; input: number; cache: number; wasted: AnalysisUsageCounts['wasted'] }[] = [];
  private readonly running: FactLaunch[][] = [];
  private readonly slots: Int32Array[] = [];
  static async of(launches: Iterable<DatedLaunch>, first: ReadonlySet<string>, slices: Slices) {
    const byDay = new Map<string, DatedLaunch[]>();
    for (const item of launches) {
      const found = byDay.get(item.day);
      if (found) found.push(item);
      else byDay.set(item.day, [item]);
      if (slices.due) await slices.pause();
    }
    return DailyUsage.fromByDay(byDay, first, slices);
  }

  static async fromByDay(byDay: ReadonlyMap<string, readonly DatedLaunch[]>, first: ReadonlySet<string>, slices: Slices) {
    const daily = new DailyUsage();
    for (const day of [...byDay.keys()].sort()) {
      const items = byDay.get(day)!;
      const endedRuns: FactLaunch[] = [], runningRuns: FactLaunch[] = [], slotList: number[] = [];
      const wasted = { stopped: 0, stalled: 0 };
      let newConversations = 0;
      newCount();
      for (const { run, slot, waste } of items) {
        if (first.has(run.id)) newConversations++;
        if (firstSeen(slot)) slotList.push(slot);
        if (run.live) {
          runningRuns.push(run);
        } else {
          endedRuns.push(run);
          addWaste(wasted, run, waste);
        }
      }
      const { runs, runMs, tokens, tokensUnknown } = sumRunUsage(endedRuns, null);
      daily.days.push(day);
      daily.ended.push({ runs, runMs, tokensUnknown, newConversations, ...analysisTokenParts(tokens), wasted });
      daily.running.push(runningRuns);
      daily.slots.push(Int32Array.from(slotList));
      if (slices.due) await slices.pause();
    }
    return daily;
  }

  private index(day: string) {
    let low = 0, high = this.days.length;
    while (low < high) { const mid = (low + high) >>> 1; if (this.days[mid]! < day) low = mid + 1; else high = mid; }
    return low;
  }

  count(range: AnalysisDays | null, now: number): AnalysisUsageCounts {
    let launches = 0, runMs = 0, live = 0, newConversations = 0, tokensUnknown = 0, output = 0, input = 0, cache = 0, tasks = 0;
    const wasted = { stopped: 0, stalled: 0 };
    newCount();
    for (let at = range ? this.index(range.from) : 0; at < this.days.length && (!range || this.days[at]! <= range.to); at++) {
      const day = this.ended[at]!;
      launches += day.runs; runMs += day.runMs; tokensUnknown += day.tokensUnknown; newConversations += day.newConversations;
      output += day.output; input += day.input; cache += day.cache;
      wasted.stopped += day.wasted.stopped; wasted.stalled += day.wasted.stalled;
      if (this.running[at]!.length) {
        const running = sumRunUsage(this.running[at]!, now);
        launches += running.runs; runMs += running.runMs; live += running.live;
      }
      for (const slot of this.slots[at]!) if (firstSeen(slot)) tasks++;
    }
    return { launches, runMs, live, newConversations, tokensUnknown, tasks, tokens: { output, input, cache }, wasted };
  }
}

const byBucket = <T extends { day: string }>(records: readonly T[], bucket: AnalysisBucket) =>
  group(records, record => single(bucketStart(record.day, bucket)));

const within = <T extends { day: string }>(items: readonly T[], range: AnalysisDays | null) =>
  items.filter(({ day }) => inDays(day, range));

function usageBuckets(head: AnalysisHead, range: AnalysisDays | null, bucket: AnalysisBucket) {
  const first = analysisChartStart(head);
  if (!range || range.to < first) return [];
  const from = range.from < first ? first : range.from;
  return buckets(from, range.to, bucket).map(point => ({ ...point, complete: point.complete && point.to < head.today }));
}

function usageChart(head: AnalysisHead, bucket: AnalysisBucket | undefined, view: AnalysisUsageInput['view'] = 'period') {
  const history = view === 'history' || view === 'history-breakdown' ? { from: analysisChartStart(head), to: head.today } : null;
  const range = history ?? head.period;
  return { history, trend: bucket ? { bucket, points: usageBuckets(head, range, bucket) } : null };
}
type UsageChart = ReturnType<typeof usageChart>;

function row(unit: Unit, value: number | null) {
  // A unit done without acceptance has not finished: its row names no outcome, and its time is when it was done.
  return { id: unit.node.id, project: unit.node.project!, title: unit.node.title,
    outcome: unit.outcome.outcome === 'doneUnaccepted' ? null : unit.outcome.outcome, ...endsOf(unit), value };
}

/**
 * What the reads keep between them, apart from the facts (kept once, AnalysisStore): for a few zones, every unit's and
 * launch's local day (`ZoneDays`, one per zone whatever the project); for a few scopes (a project in a zone), their
 * share of those days and their day sums (`ScopeView`, references and sums only, kept with their zone). The least used
 * goes past the bounds; all of it goes when the facts change. Each is made once, giving the loop back as it goes.
 */
const ZONES_KEPT = 3, SCOPES_KEPT = 4, LISTS_KEPT = 6;
/** One unit's part of a zone's days: kept with the unit, so facts that change only other units date only theirs again. */
type UnitDays = { unit: Unit; project: string; dated: DatedUnit | null; first: number; launches: ZoneLaunch[]; judgments: DatedJudgment[];
  /** A requested unit open now: not yet ended (accepted, stopped or done), or reopened after it ended. */
  open: Unit | null };
type ZoneDays = { units: UnitDays[]; launches: ZoneLaunch[] };
/** A launch in a zone's days, with its unit's project (the same object in the unit's days and the zone's). */
type ZoneLaunch = DatedLaunch & { project: string };
type AxisCount = UsageIdentity & { count: number };
type UsageCountBy = Exclude<AnalysisUsageBy, AnalysisTallyBy>;
type DimensionDays = DimensionValue & { daily: DailyUsage };
/** A scope's units and launches indexed by day. Usage sums, axis counts and settled task history are built only when read. */
type ScopeView = { allUnits: Unit[]; units: DatedUnit[]; launches: DatedLaunch[]; judgments: DatedJudgment[]; first: number; open: Unit[]; daily?: Promise<DailyUsage>;
  taskLists: Kept<string, Entry[]>; byDay: Map<string, DatedLaunch[]>; axes: WeakMap<ReadonlyMap<string, string>, Map<string, Promise<AxisCount[]>>>;
  dimensions: Map<UsageCountBy, { models: ReadonlyMap<string, string> | null; days: Promise<DimensionDays[]> }>;
  deliverablePrCounts?: Map<Unit, number>; countedUnits?: CountedUnit[]; finishedByDay?: Map<string, number>; clocksWarmed?: boolean;
  waitingSnapshots: Map<number, WaitingSnapshot>; taskSeriesBins: Map<string, TaskSeriesPoint>;
  everBase?: { today: string; counts: AnalysisTaskCounts; accepted: AnalysisAcceptedTotals; judgments: AnalysisJudgmentCounts } };
/**
 * A zone's days for the facts they were made from and, with them, its scopes' (a zone let go takes its scopes and its
 * units' days with it). New facts make the zone's days again from the units' kept days, dating only changed units.
 */
type ZoneKept = { facts?: AnalysisFacts; days?: Promise<ZoneDays>; units: WeakMap<Unit, UnitDays>;
  scopes: Kept<string, { facts: AnalysisFacts; view: Promise<ScopeView> }> };
const kept = { zones: new Kept<string, ZoneKept>(ZONES_KEPT) };
/** How many zones and scopes the analysis keeps now (they stay within their bounds however many are read). */
export const analysisKept = () => {
  let scopes = 0;
  for (const zone of kept.zones.values()) scopes += zone.scopes.count;
  return { zones: kept.zones.count, scopes };
};
/** Each unit's own number for counting units once, the same in every scope and reading of the facts. */
const slots = new Map<string, number>();
const slotOf = (id: string) => { let slot = slots.get(id); if (slot === undefined) slots.set(id, slot = slots.size); return slot; };

async function zoneDays(facts: AnalysisFacts, kept: WeakMap<Unit, UnitDays>, date: (time: number) => string, slices: Slices): Promise<ZoneDays> {
  const zone: ZoneDays = { units: [], launches: [] };
  for (const unit of facts.units.values()) {
    let days = kept.get(unit);
    if (!days) {
      const project = unit.node.project!, slot = slotOf(unit.node.id);
      days = { unit, project, dated: null, first: Infinity, launches: [], judgments: [], open: null };
      if (unit.node.requested) {
        days.first = Date.parse(unit.outcome.requestedAt);
        const ended = unit.outcome.finishedAt ?? unit.outcome.doneAt;
        if (ended) days.dated = { unit, day: date(Date.parse(ended)) };
        if (unit.node.state !== 'done' && unit.node.state !== 'stopped') days.open = unit;
      // A top-level Task the user did not request counts only when its owner reported it done (nobody accepts it).
      } else if (unit.outcome.doneAt) days.dated = { unit, day: date(Date.parse(unit.outcome.doneAt)) };
      for (const run of unit.launches) {
        days.first = Math.min(days.first, run.started);
        days.launches.push({ root: unit.node.id, slot, run, day: date(run.started), project, waste: unit.wasteByTask.get(run.task) });
      }
      for (const { kind, at } of unit.judgments) days.judgments.push({ unit, kind, day: date(at) });
      kept.set(unit, days);
    }
    zone.units.push(days);
    for (const launch of days.launches) zone.launches.push(launch);
    if (slices.due) await slices.pause();
  }
  return zone;
}

async function scopeView(zone: ZoneDays, allows: (project: string) => boolean, slices: Slices): Promise<ScopeView> {
  const allowed = new Map<string, boolean>(), inScope = (project: string) => {
    let found = allowed.get(project);
    if (found === undefined) allowed.set(project, found = allows(project));
    return found;
  };
  const view: ScopeView = { allUnits: [], units: [], launches: [], judgments: [], byDay: new Map(), axes: new WeakMap(), dimensions: new Map(),
    taskLists: new Kept(LISTS_KEPT), waitingSnapshots: new Map(), taskSeriesBins: new Map(), first: Infinity, open: [] };
  for (const unit of zone.units) {
    if (!inScope(unit.project)) continue;
    view.first = Math.min(view.first, unit.first);
    view.allUnits.push(unit.unit);
    if (unit.dated) view.units.push(unit.dated);
    if (unit.open) view.open.push(unit.open);
    for (const judgment of unit.judgments) view.judgments.push(judgment);
    if (slices.due) await slices.pause();
  }
  for (const launch of zone.launches) {
    if (inScope(launch.project)) {
      view.launches.push(launch);
      const day = view.byDay.get(launch.day);
      if (day) day.push(launch);
      else view.byDay.set(launch.day, [launch]);
    }
    if (slices.due) await slices.pause();
  }
  return view;
}

class ScopedAnalysis {
  readonly today: string;
  readonly firstDay: string | null;
  readonly datedUnits: readonly DatedUnit[];
  readonly datedLaunches: readonly DatedLaunch[];
  private readonly openUnits: readonly Unit[];
  private readonly datedJudgments: readonly DatedJudgment[];
  private readonly tallyDay: string;

  /** `view`: the scope's units and launches, for the reads that count over them (one task's values need none). */
  constructor(private readonly facts: AnalysisFacts, private readonly view: ScopeView | null, first: number, readonly project: string | null,
    readonly allows: (project: string) => boolean, private readonly timeZone: string, readonly now: number,
    tallySince: number, private readonly tallies: ReadonlyMap<string, Tally>, private readonly models: ReadonlyMap<string, string>,
    readonly date: ReturnType<typeof calendar>) {
    this.today = date(now);
    this.tallyDay = date(tallySince);
    this.datedUnits = view?.units ?? [];
    this.datedLaunches = view?.launches ?? [];
    this.openUnits = view?.open ?? [];
    this.datedJudgments = view?.judgments ?? [];
    this.firstDay = Number.isFinite(first) ? date(Math.min(first, now)) : null;
  }

  head(input: Parameters<typeof makeHead>[4]) {
    return makeHead(this.project, this.timeZone, this.today, this.firstDay, input);
  }

  /** What the counted projects hold, for a read that counts it by rules of its own. */
  counted() {
    return { nodes: this.facts.nodes, units: this.view!.allUnits, launches: this.datedLaunches.map(item => item.run) };
  }

  private taskKeys(unit: Unit, by: AnalysisTaskBy): TaskDimensionValue[] {
    if (by === 'project') return this.projectKey(unit);
    const run = unit.firstOwner;
    // The colon keeps this key distinct from agent names and hashed model keys.
    if (!run) return [{ key: 'owner:none', label: 'No owner Run', noOwnerRun: true }];
    return by === 'agent' ? single(run.agent) : [this.modelKey(run)];
  }

  private matchesTaskListGroup(unit: Unit, { by, key }: AnalysisListInput) {
    return !by || this.taskKeys(unit, by as AnalysisTaskBy).some(group => group.key === key);
  }

  private projectKey(unit: Unit) {
    const id = unit.node.project!;
    return single(id, this.facts.nodes.get(id)?.title ?? id);
  }

  private modelKey(run: ModelRun) {
    // Tallies can arrive after the Run facts have been cached.
    const model = recordedModelName(run, this.models);
    return modelKeyOf(model ?? run.agent, model === null ? null : run.effort);
  }

  /** One launch's key on an AI usage or dimension axis, using the same eligibility for tallies and models. */
  private launchKeys(run: FactLaunch, by: AnalysisDimensionBy): GroupValue[] {
    if (by === 'model') {
      const { key, label } = usageGroup('model', usageIdentity(run, this.models).name);
      return [{ key, label }];
    }
    if (by === 'effort') {
      const { key, label } = usageGroup('effort', run.effort);
      return [{ key, label }];
    }
    if (by === 'agent') return single(run.agent);
    const tally = this.tallyOf(run);
    return tally ? tallyGroups(tally, by).map(({ key, label }) => ({ key, label })) : [];
  }

  private usageKeys(item: DatedLaunch, by: AnalysisUsageBy): DimensionValue[] {
    const { run } = item;
    if (by === 'project') return this.projectKey(this.facts.units.get(item.root)!);
    if (by === 'role') return single(run.role === 'owner' ? 'owner' : 'member');
    const keys = this.launchKeys(run, by);
    if (by === 'model') {
      const { name } = usageIdentity(run, this.models);
      return keys.map(key => ({ ...key, model: { name } }));
    }
    if (by === 'effort') return keys.map(key => ({ ...key, effort: run.effort }));
    return keys;
  }

  private calls(run: FactLaunch, by: AnalysisUsageBy | undefined, key: string | undefined): number {
    const tally = this.tallies.get(run.id);
    if (!tally || !isAnalysisTallyBy(by)) return 0;
    const name = key === undefined || by === 'skill' ? key : (JSON.parse(key) as [string, string])[1];
    return tallyCalls(tally, by, name);
  }

  /** Whether a launch's tools were counted (its tally collected, and not of an adapter the tally cannot read). */
  private tallyOf(run: FactLaunch): Tally | undefined {
    const tally = run.tallyEligible ? this.tallies.get(run.id) : undefined;
    return tally && tally.state !== 'unsupported' ? tally : undefined;
  }

  private tallied(item: DatedLaunch) {
    return this.tallyOf(item.run) !== undefined;
  }

  private hasTallied() {
    for (const item of this.datedLaunches) if (this.tallied(item)) return true;
    return false;
  }

  private *launchesIn(range: AnalysisDays | null, filters: AnalysisUsageFilters) {
    const filtered = hasAnalysisUsageFilters(filters);
    for (const [day, items] of this.view!.byDay) {
      if (!inDays(day, range)) continue;
      for (const item of items) {
        if (!filtered || matchesUsage(usageIdentity(item.run, this.models), filters)) yield item;
      }
    }
  }

  /** Keep measured day sums for whole-scope dimensions, across period changes. */
  private async dimensionDays(by: UsageCountBy, slices: Slices) {
    const { dimensions } = this.view!;
    const models = by === 'model' ? this.models : null;
    let cached = dimensions.get(by);
    if (cached?.models !== models) {
      cached = { models, days: this.sumDimensionDays(by, slices) };
      dimensions.set(by, cached);
    }
    try { return await cached.days; }
    catch (error) {
      if (dimensions.get(by) === cached) dimensions.delete(by);
      throw error;
    }
  }

  private async sumDimensionDays(by: UsageCountBy, slices: Slices) {
    const rows = new Map<string, DimensionValue & { items: DatedLaunch[] }>();
    for (const item of this.datedLaunches) {
      const dimension = this.usageKeys(item, by)[0]!, row = rows.get(dimension.key);
      if (row) row.items.push(item);
      else rows.set(dimension.key, { ...dimension, items: [item] });
      if (slices.due) await slices.pause();
    }
    const days: DimensionDays[] = [];
    for (const { items, ...dimension } of rows.values()) {
      days.push({ ...dimension, daily: await DailyUsage.of(items, this.facts.first, slices) });
    }
    return days;
  }

  /** Lazily count each day once for this scope and model snapshot. Filters read these counts without scanning Runs. */
  private async axisCounts(day: string, launches: readonly DatedLaunch[], slices: Slices) {
    const { axes } = this.view!;
    let byDay = axes.get(this.models);
    if (!byDay) axes.set(this.models, byDay = new Map());
    let pending = byDay.get(day);
    if (!pending) {
      pending = (async () => {
        const groups = new Map<string, Map<string | null, AxisCount>>();
        for (const { run } of launches) {
          const identity = usageIdentity(run, this.models);
          let byEffort = groups.get(identity.name);
          if (!byEffort) groups.set(identity.name, byEffort = new Map());
          const found = byEffort.get(identity.effort);
          if (found) found.count++;
          else byEffort.set(identity.effort, { ...identity, count: 1 });
          if (slices.due) await slices.pause();
        }
        const counts: AxisCount[] = [];
        for (const byEffort of groups.values()) for (const count of byEffort.values()) counts.push(count);
        return counts;
      })();
      byDay.set(day, pending);
    }
    try { return await pending; }
    catch (error) { byDay.delete(day); throw error; }
  }

  /** Launches by model or effort: the groups over the chart's days, and each bin's counts by group. */
  private async axisSeries(by: AnalysisAxisBy, head: AnalysisHead, filters: AnalysisUsageFilters, { bucket, points }: NonNullable<UsageChart['trend']>,
    slices: Slices) {
    const cells = points.map(point => ({ point, counts: new Map<string | null, number>(), launches: 0 }));
    const byBucket = new Map(cells.map(cell => [bucketStart(cell.point.from, bucket), cell]));
    const totals = new Map<string | null, number>();
    const periodTotals = new Map<string | null, number>();
    for (const [day, launches] of cells.length ? this.view!.byDay : []) {
      const cell = byBucket.get(bucketStart(day, bucket));
      const inCell = !!cell && inDays(day, cell.point);
      const inPeriod = inDays(day, head.period);
      if (!inCell && !inPeriod) continue;
      for (const identity of await this.axisCounts(day, launches, slices)) {
        if (!matchesUsage(identity, filters)) continue;
        const value = by === 'model' ? identity.name : identity.effort;
        if (inCell) {
          cell!.counts.set(value, (cell!.counts.get(value) ?? 0) + identity.count);
          totals.set(value, (totals.get(value) ?? 0) + identity.count);
          cell!.launches += identity.count;
        }
        if (inPeriod) periodTotals.set(value, (periodTotals.get(value) ?? 0) + identity.count);
      }
      if (slices.due) await slices.pause();
    }
    const groups = [...totals].map(([value, total]) => ({
      ...usageGroup(by, value), total, period: periodTotals.get(value) ?? 0,
    })).sort((a, b) => b.total - a.total || compareKey(a, b));
    const index = new Map(groups.map(({ value }, position) => [value, position]));
    return { groups, series: cells.map(({ point, counts, launches }) => ({ ...point, calls: null, launches,
      counts: [...counts].map(([value, count]): [number, number] => [index.get(value)!, count]).sort((a, b) => a[0] - b[0]) })) };
  }

  private taskBreakdown(head: AnalysisHead, by: AnalysisTaskBy, current: readonly DatedUnit[],
    page: Pick<AnalysisTasksInput, 'cursor' | 'limit'>) {
    const rows = [...group(current, ({ unit }) => this.taskKeys(unit, by)).values()].map(({ items, ...dimension }) => {
      const { finished, accepted, passed, share } = taskCounts(items);
      const leads: number[] = [];
      let submits = 0;
      for (const { unit: { outcome } } of items) if (outcome.acceptedAt) {
        leads.push(outcome.leadMs!);
        submits += outcome.submits;
      }
      return { ...dimension, finished, accepted, passed, share, leadMedianMs: median(leads),
        submitsPerAccepted: perAcceptedTask(submits, accepted) };
    }).sort((a, b) => b.finished - a.finished || compareKey(a, b));
    return { by, ...pageOf(rows, ['tasks-breakdown', head.project, head.timeZone, head.period, by, rows.map(row => row.key)],
      page.cursor, page.limit ?? 20) };
  }


  /** A unit's waits split by where the user was, over these facts. */
  private readonly waits: Waits = unit => waitsOfResult(this.facts, unit, this.now);
  private readonly taskTotals = (units: readonly CountedUnit[]) => ({ counts: taskCounts(units), ...acceptedTotals(units, this.waits) });

  /**
   * The requested tasks open now, with their waits for the user so far: from the request, or for one reopened after it
   * ended, from that end; an open wait runs to now. Each is counted once per read (it moves with the time of the read).
   */
  private unfinished() {
    const time = { review: 0, answer: 0 }, waits = emptySplit();
    for (const clock of this.openClocks().values()) {
      time.review += clock.time.review; time.answer += clock.time.answer;
      addSplit(waits, clock.split);
    }
    return { tasks: this.openUnits.length, time, waits };
  }
  private openClocksMade?: Map<Unit, ReturnType<typeof clocks> & { split: WaitSplit }>;
  private openClocks() {
    if (this.openClocksMade) return this.openClocksMade;
    const made = new Map<Unit, ReturnType<typeof clocks> & { split: WaitSplit }>(), activity = this.facts.activity();
    for (const unit of this.openUnits) {
      // A unit reopened after it ended waits again from its latest end, not its first.
      const ended = lastEndedAt(unit.log, this.now), id = unit.node.id;
      const clock = clocks(unit.log, unit.ownQuestions, unit.childQuestions, unit.launches,
        ended ?? Date.parse(unit.outcome.requestedAt), this.now, this.now);
      made.set(unit, { ...clock, split: splitWaits(clock.waits, activity, task => task === id || this.facts.rootOf.get(task) === id, this.now).split });
    }
    return this.openClocksMade = made;
  }

  private snapshotTime(day: string) {
    return day === this.today ? this.now : endOfDay(day, this.date);
  }

  private deliverablePrCounts() {
    return this.view!.deliverablePrCounts ??= creditAcceptedPrs(this.datedUnits);
  }
  private countedUnits() {
    return this.view!.countedUnits ??= this.datedUnits.map(item => ({
      ...item,
      deliverablePrCount: this.deliverablePrCounts().get(item.unit) ?? 0,
    }));
  }

  private async snapshotsFor(days: ReadonlySet<string>, slices: Slices) {
    const times = new Map<string, number>();
    for (const day of days) times.set(day, this.snapshotTime(day));
    const cached = this.view!.waitingSnapshots, missing = new Set<number>();
    for (const [day, time] of times) {
      if (day < this.today && cached.has(time)) continue;
      missing.add(time);
    }
    const fresh = missing.size ? await waitingSnapshots(this.view!.allUnits, [...missing], slices) : new Map<number, WaitingSnapshot>();
    for (const [day, time] of times) {
      if (day < this.today && fresh.has(time)) cached.set(time, fresh.get(time)!);
    }
    return (day: string) => {
      const time = times.get(day)!;
      return (day < this.today ? cached.get(time) : undefined) ?? fresh.get(time)!;
    };
  }

  private lifetimeTotals(units: readonly CountedUnit[], judgments: readonly DatedJudgment[], lifetime: AnalysisDays, snapshot: WaitingSnapshot) {
    const view = this.view!;
    let base = view.everBase;
    if (!base || base.today !== this.today) {
      const lifeUnits = within(units, lifetime), lifeJudgments = within(judgments, lifetime);
      const { counts, accepted, settled } = this.taskTotals(lifeUnits);
      base = { today: this.today, counts, accepted, judgments: judgmentCounts(lifeJudgments) };
      if (settled) view.everBase = base;
    }
    return { counts: base.counts, accepted: base.accepted, judgments: base.judgments, ...snapshot };
  }

  core(input: AnalysisTasksInput, slices: Slices) {
    return coreMetrics(this.head(input), this.datedUnits, this.facts, this.now, slices);
  }

  rework(input: AnalysisTasksInput, slices: Slices) {
    return reworkMetrics(this.head(input), this.datedUnits, slices);
  }

  private async acceptedIn({ period }: { period: AnalysisDays }, slices: Slices) {
    const selected: (AcceptedUnit & { day: string })[] = [];
    for (const { unit, day } of this.datedUnits) {
      if (unit.outcome.acceptedAt && inDays(day, period))
        selected.push({ unit, at: Date.parse(unit.outcome.acceptedAt), day });
      if (slices.due) await slices.pause();
    }
    return selected;
  }

  async process(input: AnalysisTasksInput, slices: Slices): Promise<AnalysisTasksProcessView> {
    const head = this.head(input);
    const units = await this.acceptedIn(head, slices), tasks = await acceptedMembers(units, this.facts, slices);
    const { items, deliverables, ...excluded } = await summarizeProcessFacts(tasks, this.facts.process, this.facts.nodes, this.allows, slices);
    const { counts } = await summarizeChecks(items, slices);
    const decisions = new DecisionSum('ai');
    for (const { unit } of units) {
      decisions.add(unit.instructions);
      if (slices.due) await slices.pause();
    }
    return { head, checks: { counts, ...excluded }, deliverables, aiDecisions: decisions.side('ai') };
  }

  async compare(db: DatabaseSync, root: string, caller: Caller, input: AnalysisCompareInput, slices: Slices) {
    const head = this.head(input);
    const scope = { head, now: this.now, facts: this.facts, accepted: await this.acceptedIn(head, slices),
      acceptedOn: (period: AnalysisDays) => this.acceptedIn({ period }, slices),
      launches: [...this.launchesIn(head.period, {})], allows: this.allows, date: this.date, models: this.models };
    return input.by ? readComparison(db, root, caller, input.by, input, scope, slices) : readCompareChoices(db, root, caller, scope, slices);
  }

  async acceptedCost(db: DatabaseSync, root: string, input: AnalysisTasksInput, slices: Slices) {
    const head = this.head(input), accepted = await this.acceptedIn({ period: { from: perTaskStart(head), to: head.period.to } }, slices);
    return acceptedCosts(head, accepted, await runFigures(db, root, this.facts, this.models), slices);
  }

  async modelCost(db: DatabaseSync, root: string, input: AnalysisUsageInput, slices: Slices) {
    const head = this.head(input), figures = await runFigures(db, root, this.facts, this.models);
    return { ...await modelCosts(head, this.launchesIn(head.period, input), figures, task => this.facts.nodes.get(task)?.title ?? task, slices),
      totals: await usageTotals(head, this.launchesIn({ from: trendStart(head), to: head.period.to }, input), figures, this.now, slices) };
  }

  async selectedCheck(db: DatabaseSync, input: AnalysisTasksInput, slices: Slices) {
    const head = this.head(input);
    const units = await this.acceptedIn(head, slices), tasks = await acceptedMembers(units, this.facts, slices);
    const { items } = await readAcceptedChecks(db, tasks, { kind: 'visible', allows: this.allows, refs: true }, slices, { check: input.check });
    return { head, items, models: this.models };
  }

  async waiting(input: AnalysisTasksInput, slices: Slices): Promise<AnalysisTasksWaitingView> {
    const head = this.head(input), snapshot = await this.snapshotsFor(new Set([this.today]), slices);
    return { head, ...snapshot(this.today), grass: this.finishedDays(head) };
  }

  async operations(input: AnalysisUsageInput, slices: Slices) {
    const head = this.head(input), wasted = { stopped: 0, stalled: 0 }, stopped = new Set<string>(), launches = [];
    for (const item of this.launchesIn(head.period, input)) {
      // Use the same positive token test and analysis unit as list --set used --value wastedStopped.
      if (addWaste(wasted, item.run, item.waste) > 0 && item.waste === 'stopped') stopped.add(item.root);
      launches.push(item);
      if (slices.due) await slices.pause();
    }
    return { head, ...await operationMetrics(head, launches, this.now, slices),
      wasted: { ...wasted, stoppedTasks: stopped.size } };
  }

  /** What made a piece of work, by the rule the comparison uses. */
  private makers(db: DatabaseSync): MakerRuns {
    // Only a breakdown by what made the work asks for it.
    let judges: ReturnType<typeof judgedBy> | undefined;
    return runs => makerRuns(runs, judges ??= judgedBy(readVerdictsBy(db, this.facts)), this.models);
  }

  private dimensionKeys = (run: FactLaunch, axis: AnalysisDimensionBy): DimensionKey[] =>
    this.launchKeys(run, axis).map(key => axis === 'effort' && run.effort === null
      ? { ...key, status: 'unrecorded' as const } : key);

  async dimensions(db: DatabaseSync, input: AnalysisUsageInput, slices: Slices) {
    const head = this.head(input), by = analysisDimensionBy.parse(input.by);
    return dimensionMetrics(head, input, by, await this.acceptedIn(head, slices), this.launchesIn(head.period, input),
      this.makers(db), this.dimensionKeys, slices);
  }

  private static pickDimension({ key, label, status }: DimensionKey): DimensionKey {
    return { key, label, ...(status === undefined ? {} : { status }) };
  }

  /** Resolve a selected axis row from the same launches and accepted items that dimensionMetrics counts. */
  private async resolveDimension(makers: MakerRuns, input: AnalysisListInput, head: AnalysisHead, slices: Slices,
    seen?: DimensionKey): Promise<DimensionKey | undefined> {
    if (!input.by || !input.key) return undefined;
    if (seen?.key === input.key) return ScopedAnalysis.pickDimension(seen);
    const by = analysisDimensionBy.parse(input.by), key = input.key;
    for (const { run } of this.launchesIn(head.period, {})) {
      const match = this.dimensionKeys(run, by).find(each => each.key === key);
      if (match) return ScopedAnalysis.pickDimension(match);
      if (slices.due) await slices.pause();
    }
    for (const item of await this.acceptedIn(head, slices)) {
      const match = acceptedDimensionKeys(by, item, makers, this.dimensionKeys).find(each => each.key === key);
      if (match) return ScopedAnalysis.pickDimension(match);
      if (slices.due) await slices.pause();
    }
    return undefined;
  }

  /** What a list's rows tell of a task beside its value: when it ended and what it cost. */
  async taskReading(root: string): Promise<TaskReading> {
    return { unitOf: task => this.facts.units.get(task), costOf: taskCosts(await readRates(root), this.models, this.now) };
  }

  async drilldownTaskMetrics(db: DatabaseSync, input: AnalysisListInput, reading: TaskReading, slices: Slices) {
    const head = this.head(input), makers = this.makers(db), waits = (unit: Unit) => waitsOf(this.facts, unit, this.now);
    const accepted = await this.acceptedIn(head, slices);
    if (input.source !== 'dimensionAcceptance')
      return acceptedTaskDrilldown(head, input, accepted.map(({ unit }) => unit), waits, reading, slices);
    const by = analysisDimensionBy.parse(input.by), rows: CountedTask[] = [];
    let found: DimensionKey | undefined;
    for (const item of accepted) {
      if (slices.due) await slices.pause();
      const { unit } = item;
      const keys = acceptedDimensionKeys(by, item, makers, this.dimensionKeys);
      if (input.key && !found) found = keys.find(({ key }) => key === input.key);
      if (input.task && !unit.taskIds.includes(input.task)) continue;
      if (input.facet === 'withoutCorrection' && !withoutCorrection(acceptanceOf(unit))) continue;
      if (keys.some(({ key }) => input.key === key))
        rows.push({ task: unit.node.id, title: unit.node.title, count: 1, tokens: null, runMs: null });
    }
    const dimension = await this.resolveDimension(makers, input, head, slices, found);
    const page = await taskDrillPage(head, input, rows, reading, slices);
    return dimension ? { ...page, dimension } : page;
  }

  private async selectedLaunches(input: AnalysisListInput, head: AnalysisHead, slices: Slices) {
    const by = input.by && analysisDimensionBy.parse(input.by), candidates: DatedLaunch[] = [];
    let found: DimensionKey | undefined;
    for (const launch of this.launchesIn(head.period, input)) {
      if (slices.due) await slices.pause();
      const { run } = launch;
      const keys = by ? this.dimensionKeys(run, by) : undefined;
      if (keys && input.key && !found) found = keys.find(({ key }) => key === input.key);
      if (input.source === 'runFailures' && !run.failure) continue;
      if (input.task && input.task !== run.task && input.task !== launch.root) continue;
      if (keys && !keys.some(({ key }) => key === input.key)) continue;
      if (input.facet && input.facet !== launchState(run)) continue;
      candidates.push(launch);
    }
    return { candidates, found };
  }

  async drilldownLaunches(db: DatabaseSync, input: AnalysisListInput, reading: TaskReading, slices: Slices) {
    const head = this.head(input), makers = this.makers(db), { candidates, found } = await this.selectedLaunches(input, head, slices);
    const dimension = await this.resolveDimension(makers, input, head, slices, found);
    if (input.tab === 'launches') {
      const rows = candidates.slice().reverse().map(({ run }) => launchRow(run, this.now, this.models));
      const page = { tab: 'launches' as const, ...drillPage(head, input, rows, row => row.run) };
      return dimension ? { ...page, dimension } : page;
    }
    const tasks = new Map<string, CountedTask>();
    for (const { root, run } of candidates) {
      const row = accumulateTask(tasks, root, task => this.facts.nodes.get(task)?.title ?? task);
      const launch = launchRow(run, this.now, this.models);
      row.count++;
      (row.runs ??= []).push(run);
      row.runMs = (row.runMs ?? 0) + launch.runMs;
      if (launch.tokens !== null) row.tokens = (row.tokens ?? 0) + launch.tokens;
      if (slices.due) await slices.pause();
    }
    const page = await taskDrillPage(head, input, tasks.values(), reading, slices);
    return dimension ? { ...page, dimension } : page;
  }

  async drilldownAccepted(db: DatabaseSync, input: AnalysisListInput, reading: TaskReading, slices: Slices) {
    const head = this.head(input), units = await this.acceptedIn(head, slices);
    const tasks = await acceptedMembers(units, this.facts, slices);
    return acceptedDrilldown(db, head, input, tasks, units, this.facts, this.allows, reading, slices);
  }

  async drilldownFailures(db: DatabaseSync, input: AnalysisListInput, reading: TaskReading, slices: Slices) {
    const head = this.head(input), makers = this.makers(db), byTask = new Map<string, FactLaunch[]>();
    const { candidates, found } = await this.selectedLaunches(input, head, slices);
    const dimension = await this.resolveDimension(makers, input, head, slices, found);
    const rootOf = (task: string) => this.facts.usageRootOf.get(task) ?? task;
    if (input.tab === 'runs') {
      const tasks = new Set(candidates.map(({ run }) => run.task));
      for (const { run } of this.datedLaunches) {
        if (tasks.has(run.task)) {
          const entries = byTask.get(run.task);
          if (entries) entries.push(run);
          else byTask.set(run.task, [run]);
        }
        if (slices.due) await slices.pause();
      }
      for (const entries of byTask.values())
        entries.sort((a, b) => a.started - b.started || Number(a.id.slice(1)) - Number(b.id.slice(1)));
    }
    const failed = await failureRows(candidates, task => byTask.get(task) ?? [], this.now, this.models, slices);
    const result = await failureDrilldown(head, input, failed, rootOf, task => this.facts.nodes.get(task)?.title ?? task, reading, slices);
    return dimension ? { ...result, dimension } : result;
  }

  async tasks(input: AnalysisTasksInput, slices: Slices): Promise<Omit<AnalysisTasksView, 'activeWork'>> {
    // The record's days, none while nothing is recorded (`ever` is null then, as for any span without a record).
    const head = this.head(input), view = this.view!, lifetime = head.firstDay === null ? null : this.head({}).period;
    const judgments = this.datedJudgments, bucket = input.bucket;
    const bins = bucket ? buckets(analysisChartStart(head), head.today, bucket) : [];
    const binKeys = bucket ? bins.map(point => `${bucket}:${point.from}:${point.to}:${point.complete ? 1 : 0}`) : [];
    const endDays = new Set([head.period.to, head.previous?.to ?? head.today, head.today]);
    for (let i = 0; i < bins.length; i++) {
      if (!view.taskSeriesBins.has(binKeys[i]!)) endDays.add(bins[i]!.to);
    }
    const snapshotFor = await this.snapshotsFor(endDays, slices);
    const taskTotals = (units: readonly CountedUnit[], events: readonly DatedJudgment[], end: string) => {
      const { counts, accepted, settled } = this.taskTotals(units);
      return { point: { counts, accepted, judgments: judgmentCounts(events), ...snapshotFor(end) }, settled };
    };
    const units = this.countedUnits();
    if (!view.clocksWarmed) {
      for (const { unit } of units) {
        if (unit.outcome.acceptedAt) finishedClock(unit);
        if (slices.due) await slices.pause();
      }
      view.clocksWarmed = true;
    }
    const current = within(units, head.period);
    const isLifetime = lifetime !== null && head.period.from === lifetime.from && head.period.to === lifetime.to;
    const ever = lifetime ? this.lifetimeTotals(units, judgments, lifetime, snapshotFor(lifetime.to)) : null;
    const value = isLifetime ? ever! : taskTotals(current, within(judgments, head.period), head.period.to).point;
    const before = head.previous && taskTotals(within(units, head.previous), within(judgments, head.previous), head.previous.to).point;
    let series: AnalysisTasksView['series'];
    if (bucket) {
      let uncachedCount = 0;
      for (const key of binKeys) if (!view.taskSeriesBins.has(key)) uncachedCount++;
      const finishedBins = uncachedCount > 4 ? byBucket(units, bucket) : null;
      const judgmentBins = uncachedCount > 4 ? byBucket(judgments, bucket) : null;
      const points = bins.map((point, index) => {
        const key = binKeys[index]!;
        const cached = view.taskSeriesBins.get(key);
        if (cached) return cached;
        const start = finishedBins ? bucketStart(point.from, bucket) : '';
        const binUnits = within(finishedBins ? finishedBins.get(start)?.items ?? [] : units, point);
        const binJudgments = within(judgmentBins ? judgmentBins.get(start)?.items ?? [] : judgments, point);
        const { point: totals, settled } = taskTotals(binUnits, binJudgments, point.to);
        const computed: TaskSeriesPoint = { ...point, ...totals };
        if (point.to < head.today && settled) view.taskSeriesBins.set(key, computed);
        return computed;
      });
      series = { bucket, points };
    }
    return { head, counts: { value: value.counts, previous: before?.counts ?? null },
      accepted: { value: value.accepted, previous: before?.accepted ?? null },
      judgments: { value: value.judgments, previous: before?.judgments ?? null },
      waitingForUser: { value: value.waitingForUser, previous: before?.waitingForUser ?? null },
      waitAges: { value: value.waitAges, previous: before?.waitAges ?? null }, ever,
      ...(series && { series, grass: this.finishedDays(head) }),
      unfinished: this.unfinished(),
      breakdown: input.by ? this.taskBreakdown(head, input.by, current.filter(item => isFinished(item.unit)), input) : null };
  }

  private finishedDays(head: AnalysisHead) {
    let counts = this.view!.finishedByDay;
    if (!counts) {
      counts = new Map<string, number>();
      for (const { day, unit } of this.datedUnits) if (isFinished(unit)) counts.set(day, (counts.get(day) ?? 0) + 1);
      this.view!.finishedByDay = counts;
    }
    // The calendar shows at least its last four weeks, from Monday.
    const start = analysisChartStart(head), weeksBack = addDays(head.today, -27);
    const from = monday(start < weeksBack ? start : weeksBack), finished: number[] = [];
    for (let day = from; day <= head.today; day = addDays(day, 1)) finished.push(counts.get(day) ?? 0);
    return { from, finished };
  }

  async usage(input: AnalysisUsageInput, slices: Slices): Promise<AnalysisUsageView> {
    const head = this.head(input), view = this.view!, chart = usageChart(head, input.bucket, input.view);
    const filtered = hasAnalysisUsageFilters(input);
    let daily: DailyUsage | undefined;
    if (filtered) {
      if (chart.trend) {
        const comparison = head.period && { from: head.previous?.from ?? head.period.from, to: head.period.to };
        daily = await DailyUsage.of(this.launchesIn(chart.history ?? comparison, input), this.facts.first, slices);
      }
    } else {
      if (chart.trend) view.daily ??= DailyUsage.fromByDay(view.byDay, this.facts.first, slices);
      daily = await view.daily;
    }
    const count = (range: AnalysisDays | null) => daily?.count(range, this.now) ?? this.useCounts([...this.launchesIn(range, input)]);
    const value = count(head.period);
    const ever = chart.history && head.firstDay !== null ? input.period === 'all' ? value : count(chart.history) : null;
    const series = chart.trend && { bucket: chart.trend.bucket, points: daily ? chart.trend.points
      .map(point => ({ ...point, counts: daily.count(point, this.now) })) : [] };
    return { head, counts: { value, previous: head.previous && count(head.previous) }, ever, ...(series && { series }),
      breakdown: input.by ? await this.usageBy(input.by, head, input, chart, slices) : null };
  }

  /** A breakdown alone (`--view breakdown`): the same one its command gives with `--by`. */
  tasksBreakdown(input: AnalysisTasksInput): AnalysisTasksBreakdownView {
    const head = this.head(input);
    return { head, breakdown: this.taskBreakdown(head, input.by!, within(this.datedUnits, head.period).filter(item => isFinished(item.unit)), input) };
  }
  async usageBreakdown(input: AnalysisUsageInput, slices: Slices): Promise<AnalysisUsageBreakdownView> {
    const head = this.head(input);
    return { head, breakdown: await this.usageBy(input.by!, head, input, usageChart(head, input.bucket, input.view), slices) };
  }

  async usageHistoryBreakdown(input: AnalysisUsageInput, slices: Slices): Promise<AnalysisUsageHistoryBreakdownView> {
    const head = this.head(input), by = input.by!, chart = usageChart(head, input.bucket, 'history-breakdown');
    const filters = { model: input.model ?? null, effort: input.effort ?? null, effortMissing: input.effortMissing ?? false };
    if (isAnalysisTallyBy(by)) {
      const { rows: _rows, ...rest } = this.countedBreakdown(by, head, input, chart, false);
      return { head, breakdown: { ...rest, filters } };
    }
    const trends = chart.trend && isAnalysisAxisBy(by)
      ? await this.axisSeries(by, head, input, chart.trend, slices)
      : { groups: null, series: null };
    return { head, breakdown: { by, since: null, filters, counted: null, ...trends } };
  }

  async usageChoices(input: AnalysisUsageInput, slices: Slices): Promise<AnalysisUsageChoicesView> {
    const head = this.head(input), by = analysisAxisBy.parse(input.by);
    const totals = new Map<string | null, number>();
    for (const [day, launches] of this.view!.byDay) {
      if (!inDays(day, head.period)) continue;
      for (const identity of await this.axisCounts(day, launches, slices)) {
        const value = by === 'model' ? identity.name : identity.effort;
        totals.set(value, (totals.get(value) ?? 0) + identity.count);
      }
      if (slices.due) await slices.pause();
    }
    const choices = [...totals].filter(([, launches]) => launches > 0).map(([value, launches]) => ({
      ...usageGroup(by, value), launches,
    })).sort((a, b) => b.launches - a.launches || compareKey(a, b));
    const page = pageOf(choices, ['usage-choices', head.project, head.timeZone, head.period, by, choices.map(choice => choice.key)],
      input.cursor, input.limit ?? 100);
    return { head, by, choices: page.rows, total: page.total, cursor: page.cursor };
  }

  private async usageBy(by: AnalysisUsageBy, head: AnalysisHead, input: AnalysisUsageInput, chart: UsageChart, slices: Slices) {
    const filters = { model: input.model ?? null, effort: input.effort ?? null, effortMissing: input.effortMissing ?? false };
    // Cursor follow-up pages only carry remaining breakdown rows; do not recompute or resend chart series/groups.
    const pageChart: UsageChart = input.cursor ? { history: chart.history, trend: null } : chart;
    const breakdown: Omit<AnalysisUsageBreakdownView['breakdown'], 'total' | 'cursor'> =
      isAnalysisTallyBy(by) ? { ...this.countedBreakdown(by, head, input, pageChart), filters } : await (async () => {
        const rows = hasAnalysisUsageFilters(input) ? this.usageGroups(this.launchesIn(head.period, input), by)
          : (await this.dimensionDays(by, slices)).map(({ daily, ...dimension }) => ({ ...dimension, counts: daily.count(head.period, this.now), calls: null }))
            .filter(row => row.counts.launches > 0).sort((a, b) => b.counts.launches - a.counts.launches || compareKey(a, b));
        const trends = pageChart.trend && isAnalysisAxisBy(by)
          ? await this.axisSeries(by, head, input, pageChart.trend, slices)
          : { groups: null, series: null };
        return { by, since: null, filters, counted: null, ...trends, rows };
      })();
    return this.pageUsageBreakdown(head, input, breakdown);
  }

  private pageUsageBreakdown(head: AnalysisHead, input: AnalysisUsageInput,
    breakdown: Omit<AnalysisUsageBreakdownView['breakdown'], 'total' | 'cursor'>): AnalysisUsageBreakdownView['breakdown'] {
    const page = pageOf(breakdown.rows, ['usage-breakdown', head.project, head.timeZone, head.period, breakdown.by,
      input.model ?? null, input.effort ?? null, input.effortMissing === true, breakdown.rows.map(row => row.key)],
      input.cursor, input.limit ?? 20);
    return { ...breakdown, ...page };
  }

  private countedBreakdown(by: AnalysisTallyBy, head: AnalysisHead, filters: AnalysisUsageFilters, { trend }: UsageChart, includeRows = true) {
    if (!this.hasTallied()) return { by, since: null, counted: null, groups: null, series: null, rows: [] };
    const filtered = hasAnalysisUsageFilters(filters);
    const since = this.tallyDay;
    const prevRange = head.previous && head.previous.from >= since ? head.previous : null;
    const currentTotals = { launches: 0, calls: 0 };
    const prevTotals = prevRange ? { launches: 0, calls: 0 } : null;
    const periodCalls = new Map<string, number>();
    const rowGroups = includeRows ? new Map<string, { key: string; label: string; items: DatedLaunch[]; calls: number }>() : null;
    // Each bin's count by name, every name a group of the chart's whole days, the most counted first.
    const groups = new Map<string, { key: string; label: string; total: number }>();
    type TrendBin = { from: string; to: string; complete: boolean; calls: number; launches: number; byName: Map<string, number> };
    const trendBins = trend ? new Map<string, TrendBin>() : null;
    const binned = trend?.points.map(point => {
      if (point.to < since) return null;
      const bin: TrendBin = { ...point, calls: 0, launches: 0, byName: new Map() };
      trendBins!.set(bucketStart(point.from, trend.bucket), bin);
      return bin;
    });
    for (const [day, items] of this.view!.byDay) {
      const inPeriod = inDays(day, head.period);
      const inPrev = inDays(day, prevRange);
      const candidate = trend && trendBins!.get(bucketStart(day, trend.bucket));
      const trendBin = candidate && inDays(day, candidate) ? candidate : null;
      if (!inPeriod && !inPrev && !trendBin) continue;
      for (const item of items) {
        const tally = this.tallyOf(item.run);
        if (!tally) continue;
        if (filtered && !matchesUsage(usageIdentity(item.run, this.models), filters)) continue;
        if (inPeriod || trendBin) {
          const entries = tallyGroups(tally, by);
          let runCalls = 0;
          for (const entry of entries) runCalls += entry.calls;
          if (inPrev && runCalls > 0) { prevTotals!.launches++; prevTotals!.calls += runCalls; }
          if (inPeriod) {
            if (runCalls > 0) { currentTotals.launches++; currentTotals.calls += runCalls; }
            for (const { key, label, calls } of entries) {
              periodCalls.set(key, (periodCalls.get(key) ?? 0) + calls);
              if (rowGroups) {
                const found = rowGroups.get(key);
                if (found) { found.items.push(item); found.calls += calls; }
                else rowGroups.set(key, { key, label, items: [item], calls });
              }
            }
          }
          if (trendBin) {
            if (runCalls > 0) { trendBin.launches++; trendBin.calls += runCalls; }
            for (const { key, label, calls } of entries) {
              if (!calls) continue;
              trendBin.byName.set(key, (trendBin.byName.get(key) ?? 0) + calls);
              const known = groups.get(key);
              if (known) known.total += calls; else groups.set(key, { key, label, total: calls });
            }
          }
        } else {
          const prevCalls = tallyCalls(tally, by);
          if (prevCalls > 0) { prevTotals!.launches++; prevTotals!.calls += prevCalls; }
        }
      }
    }
    const order = [...groups.values()]
      .map(group => ({ ...group, period: periodCalls.get(group.key) ?? 0 }))
      .sort((a, b) => b.total - a.total || compareKey(a, b));
    const at = new Map(order.map((group, index) => [group.key, index]));
    const rows = rowGroups ? [...rowGroups.values()].map(({ items, calls, ...dimension }) => ({
      ...dimension, counts: this.useCounts(items), calls,
    })).sort((a, b) => b.calls - a.calls || compareKey(a, b)) : [];
    return { by, since, counted: { value: currentTotals, previous: prevTotals },
      groups: trend ? order : null,
      series: binned?.map(bin => bin && { from: bin.from, to: bin.to, complete: bin.complete, calls: bin.calls, launches: bin.launches,
        counts: [...bin.byName].map(([key, value]) => [at.get(key)!, value] as [number, number]).sort((a, b) => a[0] - b[0]) }) ?? null,
      rows };
  }

  private useCounts(items: readonly DatedLaunch[]) { return usageCounts(items, this.facts.first, this.now); }

  private usageGroups(items: Iterable<DatedLaunch>, by: UsageCountBy) {
    return [...group(items, item => this.usageKeys(item, by)).values()].map(({ items, ...dimension }) => ({
      ...dimension, counts: this.useCounts(items), calls: null,
    })).sort((a, b) => b.counts.launches - a.counts.launches || compareKey(a, b));
  }

  /** Each unit with launches in the days (and the row, when given) and its value: launches are gathered by unit once. */
  private async usageEntries(input: AnalysisListInput, head: AnalysisHead, costOf: CostOf, slices: Slices): Promise<Entry[]> {
    const by = input.by, byUnit = new Map<string, DatedLaunch[]>(), tallied = isAnalysisTallyBy(by);
    for (const item of this.launchesIn(head.period, input)) {
      if (slices.due) await slices.pause();
      if (tallied && !this.tallied(item)) continue;
      if (by && !this.usageKeys(item, by).some(({ key }) => input.key === undefined || key === input.key)) continue;
      const found = byUnit.get(item.root);
      if (found) found.push(item);
      else byUnit.set(item.root, [item]);
    }
    const entries: Entry[] = [];
    for (const [root, items] of byUnit) {
      const item = this.usageEntry(this.facts.units.get(root)!, items, input, costOf);
      // A cost that is not known is still one: its task stays, last.
      if (!input.value || (item.value === null ? input.value === 'cost' : item.value > 0)) entries.push(item);
      if (slices.due) await slices.pause();
    }
    return entries;
  }

  private usageEntry(unit: Unit, items: readonly DatedLaunch[], input: AnalysisListInput, costOf: CostOf): Entry {
    const runs = items.map(({ run }) => run), counted = (value: number | null) => ({ ...entry(unit, value), runs });
    if (!input.value) return counted(null);
    if (input.value === 'cost') return counted(costOf({ unit, runs }));
    if (input.value === 'calls') return counted(runs.reduce((sum, run) => sum + this.calls(run, input.by, input.key), 0));
    if (input.value === 'outputSpeed') return counted(outputSpeed(runs, this.now));
    const counts = this.useCounts(items);
    const values: Record<string, number> = {
      launches: counts.launches, runMs: counts.runMs, newConversations: counts.newConversations,
      ...counts.tokens, tokens: analysisTokenTotal(counts.tokens),
      wasted: counts.wasted.stopped + counts.wasted.stalled,
      wastedStopped: counts.wasted.stopped, wastedStalled: counts.wasted.stalled,
    };
    return counted(values[input.value] ?? null);
  }

  private async taskEntries(input: AnalysisListInput, head: AnalysisHead, slices: Slices): Promise<Entry[]> {
    const deliverablePrCounts = input.value === 'deliverablePrs' ? this.deliverablePrCounts() : null;
    // The unfinished are those of the read, whatever the period, as `unfinished` counts them.
    const candidates = input.set === 'unfinished' ? this.openUnits : within(this.datedUnits, head.period).map(item => item.unit);
    const units = candidates.filter(unit => (input.set === 'unfinished' || input.set === 'finished' && isFinished(unit) ||
      input.set === 'accepted' && unit.outcome.acceptedAt || unit.outcome.outcome === input.set)
      && this.matchesTaskListGroup(unit, input));
    if (!input.value) return units.map(unit => entry(unit, null));
    const usesClock = input.value === 'you' || input.value === 'ai' || input.value === 'other';
    const includesZero = input.value === 'lead' || input.value === 'submits';
    const rows = [];
    for (const unit of units) {
      const time = !usesClock ? undefined : input.set === 'unfinished' ? this.openClocks().get(unit)!.time : finishedClock(unit)?.time;
      const clock = time ?? emptyClock();
      const values: Record<string, number | null> = { lead: unit.outcome.leadMs, submits: unit.outcome.submits,
        questions: unit.questions, deliverablePrs: deliverablePrCounts?.get(unit) ?? 0,
        you: analysisUserWaitMs(clock), ai: clock.ai, other: clock.other };
      const value = values[input.value] ?? null;
      if (value !== null && (value > 0 || includesZero)) rows.push(entry(unit, value));
      if (slices.due) await slices.pause();
    }
    return rows;
  }

  private async judgmentEntries(input: AnalysisListInput, range: AnalysisDays, slices: Slices): Promise<Entry[]> {
    const counts = new Map<Unit, number>();
    for (const { day, kind, unit } of this.datedJudgments) {
      if (slices.due) await slices.pause();
      if (inDays(day, range) && (!input.value || kind === input.value))
        counts.set(unit, (counts.get(unit) ?? 0) + 1);
    }
    return [...counts].filter(([unit]) => this.matchesTaskListGroup(unit, input))
      .map(([unit, count]) => entry(unit, count));
  }

  private async waitingEntries(input: AnalysisListInput, end: string, slices: Slices): Promise<Entry[]> {
    const at = this.snapshotTime(end), rows: Entry[] = [];
    for (const unit of this.view!.allUnits) {
      const wait = waitAt(unitWaits(unit), at);
      if (wait && this.matchesTaskListGroup(unit, input)) {
        const age = at - wait.since;
        if (!input.value || input.value === wait.kind || input.value === waitAge(age)) rows.push(entry(unit, age));
      }
      if (slices.due) await slices.pause();
    }
    return rows;
  }

  private async orderedEntries(input: AnalysisListInput, head: AnalysisHead, costOf: CostOf, slices: Slices): Promise<Entry[]> {
    const read = input.set === 'used' ? this.usageEntries(input, head, costOf, slices)
      : input.set === 'judged' ? this.judgmentEntries(input, head.period, slices)
      : input.set === 'waitingForUser' ? this.waitingEntries(input, head.period.to, slices)
      : this.taskEntries(input, head, slices);
    const entries = await read;
    if (slices.due) await slices.pause();
    return orderTasks(entries, input.order, costOf, slices);
  }

  async list(root: string, input: AnalysisListInput, slices: Slices): Promise<AnalysisUnitList> {
    const head = this.head(input), { costOf } = await this.taskReading(root);
    // Plain task counts depend only on the date selection and this scope's facts. Reuse the order across pages.
    // Waiting lists depend on the current time, which can change a task's elapsed wait without any change to its facts.
    // Prices can change without the facts too.
    const lists = input.order !== 'cost' && input.set !== 'used' && input.set !== 'waitingForUser' && !input.value && !input.by ? this.view?.taskLists : undefined;
    const key = JSON.stringify([head.period, input.set, input.order ?? 'value']);
    let entries = lists?.get(key);
    if (!entries) {
      entries = await this.orderedEntries(input, head, costOf, slices);
      lists?.set(key, entries);
    }
    const page = pageOf(searchTasks(entries, input.text), [head.project, head.timeZone, head.period, input.set, input.by, input.key, input.value,
      input.model, input.effort, input.effortMissing === true, input.order, input.text], input.cursor, input.limit ?? 100);
    return { head, ...page, rows: page.rows.map(each => ({ ...row(each.unit, each.value), cost: costOf(each) })) };
  }

  /** The user's actions on every task, as the counts read them (presence.ts). */
  activity() { return this.facts.activity(); }

  task(asked: string): AnalysisUnitValues {
    const root = this.facts.rootOf.get(asked), unit = root && this.facts.units.get(root);
    if (!unit || !this.allows(unit.node.project!)) throw new Problem(PROBLEM_CODE.notFound, 'Task does not exist in the analysis scope', undefined,
      { reason: { kind: 'task_outside_selected_project' } });
    const ended = unit.outcome.finishedAt ?? unit.outcome.doneAt;
    const from = Date.parse(unit.outcome.requestedAt), to = ended ? Date.parse(ended) : this.now;
    const { time, band } = finishedClock(unit) ?? clocks(unit.log, unit.ownQuestions, unit.childQuestions, unit.launches, from, to, this.now);
    // Use the same Run attribution as the period view, over this Task's lifetime (its own launches; no day is read).
    const slot = slotOf(unit.node.id), items = unit.launches.map(run => ({ root: unit.node.id, slot, run, day: '', waste: unit.wasteByTask.get(run.task) }));
    const models = [...group(items, ({ run }) => [this.modelKey(run)]).values()]
      .map(({ key, label, model, items }) => {
        const { launches, runMs, tokens } = this.useCounts(items);
        return { key, label, model, launches, runMs, output: tokens.output };
      }).sort((a, b) => b.launches - a.launches || compareKey(a, b));
    const toolCounts = new Map<string, number>(), skillSet = new Set<string>();
    let talliedRuns = 0, tallyEligible = 0;
    for (const { run } of items) {
      if (run.tallyEligible) tallyEligible++;
      const tally = this.tallyOf(run);
      if (!tally) continue;
      talliedRuns++;
      for (const { name, calls } of tallyGroups(tally, 'tool')) toolCounts.set(name, (toolCounts.get(name) ?? 0) + calls);
      for (const { key } of tallyGroups(tally, 'skill')) skillSet.add(key);
    }
    const clues = new CluesSum();
    clues.add(unit, waitsOf(this.facts, unit, this.now));
    return { head: this.head({}), unit: { ...row(unit, null), requestedAt: unit.outcome.requestedAt, asked },
      ...clues.clues(),
      band, time, marks: unitMarks(unit.log, from, to), submits: unit.outcome.submits,
      rounds: roundsOf(unit, this.now).map(round => ({ from: iso(round.from), to: iso(round.to), ms: round.to - round.from, tokens: round.tokens })),
      questions: unit.questions, ...unit.outcome.instructions, answers: unit.answers, workers: unit.workers, children: unit.children,
      usage: this.useCounts(items), models, deliverablePrs: [...unit.deliverablePrs].sort(),
      skills: [...skillSet].sort(),
      tools: [...toolCounts].map(([name, calls]) => ({ name, calls })).sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name, 'en')),
      tallied: { runs: talliedRuns, of: tallyEligible, since: this.tallyDay } };
  }
}
/** A unit in a list before the list is written out. */
type Entry = ListedTask & { unit: Unit };
const entry = (unit: Unit, value: number | null): Entry => ({ id: unit.node.id, title: unit.node.title, value, unit });

/** The earliest instant of a scope's record (its first day), for a read that dates nothing else: kept per facts. */
const firsts = new WeakMap<AnalysisFacts, Map<string, number>>();
function firstOf(facts: AnalysisFacts, scope: string, allows: (project: string) => boolean) {
  let kept = firsts.get(facts);
  if (!kept) firsts.set(facts, kept = new Map());
  let first = kept.get(scope);
  if (first === undefined) {
    first = Infinity;
    for (const unit of facts.units.values()) {
      if (!allows(unit.node.project!)) continue;
      if (unit.node.requested) first = Math.min(first, Date.parse(unit.outcome.requestedAt));
      for (const run of unit.launches) first = Math.min(first, run.started);
    }
    kept.set(scope, first);
  }
  return first;
}

export class AnalysisReader {
  private readonly facts: AnalysisStore;
  private readonly turnReader = new AnalysisTurnReader();
  private readonly tallies = new Map<string, Tally>();
  private modelSnapshot?: ReadonlyMap<string, string>;
  private readonly timeZone = serverZone();
  private started = false;
  constructor(private readonly root: string, private readonly tallySince: number, journal?: ChangeLog) {
    this.facts = new AnalysisStore(root, tallySince, journal);
  }
  close() { this.facts.close(); }
  rebuild() {
    this.started = true;
    return this.facts.rebuild();
  }

  updateTallies(batch: Iterable<readonly [id: string, tally: Tally | null]>) {
    for (const [id, tally] of batch) {
      if ((this.tallies.get(id)?.model ?? null) !== (tally?.model ?? null)) this.modelSnapshot = undefined;
      if (tally) this.tallies.set(id, tally);
      else this.tallies.delete(id);
    }
  }

  models() {
    if (!this.modelSnapshot) {
      const names = new Map<string, string>();
      for (const [id, { model }] of this.tallies) if (model !== null) names.set(id, model);
      this.modelSnapshot = names;
    }
    return this.modelSnapshot;
  }

  /**
   * One read: the caller's scope and the facts at one read point (shared on one read-only connection in AnalysisStore.read)
   * and what it counts over them alone (`needs`: nothing more for one task's values, or the scope's units and launches).
   * Reported model names are also fixed before gathering the answer, even if a tally arrives while counting yields.
   */
  private async scoped<T>(input: { project?: string; timeZone?: string }, caller: Caller, needs: 'facts' | 'scope',
    apply: (view: ScopedAnalysis, slices: Slices) => T | Promise<T>, slices = new Slices(),
    narrow: (readScope: string | null) => string | null = readScope => readScope): Promise<T> {
    this.started = true;
    const { facts, extra: { readScope, project } } = await this.facts.read(db => {
      const readScope = narrow(authorize(db, caller, { name: 'task.list' }, { task: null, quote: null }).readScope);
      return { readScope, project: analysisProject(input.project, readScope) };
    });
    const zone = input.timeZone ?? this.timeZone;
    const allows = matchingProject(id => facts.nodes.get(id), project, readScope), date = calendar(zone), scope = JSON.stringify([project, readScope]);
    const view = needs === 'facts' ? null : await this.view(facts, zone, scope, allows, date, slices);
    const analysis = new ScopedAnalysis(facts, view, view?.first ?? firstOf(facts, scope, allows), project, allows, zone,
      Date.now(), this.tallySince, this.tallies, this.models(), date);
    return await apply(analysis, slices);
  }

  /** A scope's units and launches for these facts: kept per zone and scope, made again only when the facts change. */
  private async view(facts: AnalysisFacts, zone: string, scope: string, allows: (project: string) => boolean,
    date: (time: number) => string, slices: Slices) {
    let entry = kept.zones.get(zone);
    if (!entry) kept.zones.set(zone, entry = { units: new WeakMap(), scopes: new Kept(SCOPES_KEPT) });
    if (entry.facts !== facts) { entry.facts = facts; entry.days = zoneDays(facts, entry.units, date, slices); entry.scopes.clear(); }
    let found = entry.scopes.get(scope);
    if (!found || found.facts !== facts) {
      const days = entry.days!;
      found = { facts, view: days.then(zone => scopeView(zone, allows, slices)) };
      if (entry.facts === facts) entry.scopes.set(scope, found);
    }
    try { return await found.view; }
    catch (error) { kept.zones.delete(zone); throw error; }
  }
  /**
   * Reads ahead what the first analysis read would wait for: the facts, and the days of the face it opens on (every
   * project, the last 7 days by day). Serve calls it once, in a quiet moment after it starts (warmAnalysisWhenIdle).
   */
  async warm() {
    // An explicit request already starts the facts or replaces their file.
    if (this.started) return;
    const person = { kind: 'human' } as const;
    await this.tasks({ period: '7d', bucket: 'day' }, person);
    await this.usage({ period: '7d', bucket: 'day', view: 'history' }, person);
  }
  tasks(input: AnalysisTasksInput, caller: Caller,
    readWork?: (allows: (project: string) => boolean, slices: Slices) => Promise<AnalysisWork[]>): Promise<AnalysisTasksView> {
    return this.scoped(input, caller, 'scope', async (view, slices) => ({
      ...await view.tasks(input, slices), activeWork: await readWork?.(view.allows, slices) ?? [],
    }));
  }
  usage(input: AnalysisUsageInput, caller: Caller) {
    return this.scoped(input, caller, 'scope', (view, slices) => view.usage(input, slices));
  }
  tasksCore(input: AnalysisTasksInput, caller: Caller, readWork: Parameters<AnalysisReader['tasks']>[2]) {
    return this.scoped(input, caller, 'scope', async (view, slices) => ({
      ...await view.core(input, slices), activeWork: await readWork?.(view.allows, slices) ?? [],
    }));
  }
  tasksRework(input: AnalysisTasksInput, caller: Caller) {
    return this.scoped(input, caller, 'scope', (view, slices) => view.rework(input, slices));
  }
  // The check and deliverable scans contain synchronous SQLite reads. Leave room for other requests between batches.
  private detailSlices() { return new Slices(SLICE_MS - 5); }

  private async withDb<T>(read: (db: DatabaseSync) => Promise<T>) {
    const store = new ControlStore(this.root, { busyTimeoutMs: 10_000 }, true);
    try { return await store.readAsync(() => read(store.connection)); }
    finally { store.close(); }
  }

  tasksProcess(input: AnalysisTasksInput, caller: Caller) {
    return this.scoped(input, caller, 'scope', (view, slices) => view.process(input, slices), this.detailSlices());
  }
  tasksWaiting(input: AnalysisTasksInput, caller: Caller) {
    return this.scoped(input, caller, 'scope', (view, slices) => view.waiting(input, slices));
  }
  tasksCost(input: AnalysisTasksInput, caller: Caller) {
    return this.scoped(input, caller, 'scope', (view, slices) => this.withDb(db => view.acceptedCost(db, this.root, input, slices)), this.detailSlices());
  }
  usageCost(input: AnalysisUsageInput, caller: Caller) {
    return this.scoped(input, caller, 'scope', (view, slices) => this.withDb(db => view.modelCost(db, this.root, input, slices)), this.detailSlices());
  }
  tasksCheck(frame: PublishedFrame, input: AnalysisTasksInput, caller: Caller, readScope: string | null) {
    return this.scoped(input, caller, 'scope', async (view, slices) => {
      const { head, items, models } = await this.withDb(db => view.selectedCheck(db, input, slices));
      return this.turnReader.withIndex(frame, { project: input.project }, readScope, index =>
        checkDetail(head, input, items, index, models, this.tallies, slices));
    }, this.detailSlices());
  }
  usageOperations(input: AnalysisUsageInput, caller: Caller) {
    return this.scoped(input, caller, 'scope', (view, slices) => view.operations(input, slices), this.detailSlices());
  }
  usageDimensions(input: AnalysisUsageInput, caller: Caller) {
    return this.scoped(input, caller, 'scope', (view, slices) => this.withDb(db => view.dimensions(db, input, slices)), this.detailSlices());
  }
  async drilldownTurns(
    frame: PublishedFrame,
    input: AnalysisListInput,
    caller: Caller,
    readScope: string | null,
    resolveHistoryTurn?: (task: string, origin: string, at: string) => Promise<string | undefined>,
  ) {
    const reading = await this.scoped(input, caller, 'facts', view => view.taskReading(this.root));
    return this.turnReader.drillActivity(frame, input, readScope, this.timeZone, reading, resolveHistoryTurn);
  }

  drilldown(input: AnalysisListInput, caller: Caller) {
    return this.scoped(input, caller, 'scope', (view, slices) => this.withDb(async db => {
      const reading = await view.taskReading(this.root);
      switch (input.source) {
        case 'runFailures': return view.drilldownFailures(db, input, reading, slices);
        case 'launches': return view.drilldownLaunches(db, input, reading, slices);
        case 'checkNg': case 'multipleSendBacks': case 'multipleRevisions': return view.drilldownAccepted(db, input, reading, slices);
        default: return view.drilldownTaskMetrics(db, input, reading, slices);
      }
    }), this.detailSlices());
  }
  tasksBreakdown(input: AnalysisTasksInput, caller: Caller) { return this.scoped(input, caller, 'scope', async view => view.tasksBreakdown(input)); }
  usageBreakdown(input: AnalysisUsageInput, caller: Caller) {
    return this.scoped(input, caller, 'scope', (view, slices) => view.usageBreakdown(input, slices));
  }
  usageHistoryBreakdown(input: AnalysisUsageInput, caller: Caller) {
    return this.scoped(input, caller, 'scope', (view, slices) => view.usageHistoryBreakdown(input, slices));
  }
  usageChoices(input: AnalysisUsageInput, caller: Caller) {
    return this.scoped(input, caller, 'scope', (view, slices) => view.usageChoices(input, slices));
  }
  list(input: AnalysisListInput, caller: Caller) { return this.scoped(input, caller, 'scope', (view, slices) => view.list(this.root, input, slices)); }
  task(input: AnalysisTaskInput, caller: Caller) { return this.scoped(input, caller, 'facts', view => view.task(input.task)); }
  turns(frame: PublishedFrame, input: AnalysisTurnsInput, readScope: string | null) {
    return this.turnReader.read(frame, input, readScope, this.timeZone, this.models(), this.tallies);
  }
  /** The user's actions on every task, read from the same facts as the counts, for a reader that splits waits as they do. */
  activity(caller: Caller) { return this.scoped({}, caller, 'facts', view => view.activity()); }
  changeResults(input: AnalysisChangeResultsInput, caller: Caller) {
    let narrowed: string | null = null;
    return this.scoped(input, caller, 'scope', (view, slices) => this.withDb(db => readChangeResults(db, this.root, caller, input, {
      head: view.head(input), project: view.project, scope: narrowed === null ? 'subtree' : 'self', now: view.now,
      allows: view.allows, date: view.date, ...view.counted(),
    }, slices)), this.detailSlices(), readScope => narrowed = countedProject(input, readScope));
  }
  compare(input: AnalysisCompareInput, caller: Caller) {
    return this.scoped(input, caller, 'scope', (view, slices) => this.withDb(db => view.compare(db, this.root, caller, input, slices)), this.detailSlices());
  }
  conditionChanges(input: AnalysisConditionChangesInput, caller: Caller) {
    return this.scoped(input, caller, 'scope', (view, slices) => readConditionChanges(this.root, view.head(input), view.datedLaunches, input, slices));
  }
}

const WARM_CHECK_MS = 1000, WARM_BUSY = 0.5, WARM_CHECKS = 30;
/**
 * Calls `warm` once serve has a quiet second (its event loop busy under half of it and `quiet()` true), checking each
 * second; after 30 checks it warms anyway. The work gives the loop back every slice as any read does.
 * Returns a stop for serve's close.
 */
export function warmAnalysisWhenIdle(reader: Pick<AnalysisReader, 'warm'>, quiet: () => boolean) {
  let timer: ReturnType<typeof setTimeout> | undefined, checks = 0;
  const check = (since = performance.eventLoopUtilization()) => {
    timer = setTimeout(() => {
      timer = undefined;
      const busy = performance.eventLoopUtilization(since).utilization;
      if (++checks < WARM_CHECKS && (busy > WARM_BUSY || !quiet())) return check();
      void reader.warm().catch(error => console.error('Analysis could not read ahead', error));
    }, WARM_CHECK_MS);
  };
  check();
  return () => { if (timer) clearTimeout(timer); };
}
