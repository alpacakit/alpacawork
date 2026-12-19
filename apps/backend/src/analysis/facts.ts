import type { DatabaseSync } from 'node:sqlite';
import type { TaskBaseState } from '@alpacawork/raw';
import type { RunRecord } from '@alpacawork/contract/run';
import type { AnalysisFailureCause, AnalysisUsageCounts } from '@alpacawork/contract/analysis';
import type { Slices } from './slices.js';
import { clocks, EMPTY_TASK_HISTORY, laterInstructionsFrom, reviewRounds, summarizeTaskLog, type AnalysisLogEntry,
  type LaterHistory, type Round, launchOf, modelRun, prLinks, taskOutcomeFromHistories, type TaskHistorySummary,
  userWaits, type UserWait, type Judgment, type Launch, type ModelRun, type Outcome, type RunEvidence, type UserQuestion } from './rules.js';
import { tallyEligible } from './tally-scope.js';
import type { Activity } from './presence.js';
import type { ProcessFacts } from './process-facts.js';
import { runNumbers } from './store-inputs.js';

export type TaskNode = {
  internal: string; id: string; title: string; parent: string | null; project: string | null;
  kind: 'task' | 'project'; lifecycle: string; requested: boolean; state: TaskBaseState; hold: boolean; created: string;
};
export type Unit = {
  node: TaskNode; taskIds: readonly string[]; outcome: Outcome; log: readonly AnalysisLogEntry[]; ownQuestions: readonly UserQuestion[];
  childQuestions: UserQuestion[]; questions: number;
  judgments: Judgment[];
  /** The user's questions of the subtree asked while the unit was open (`questions` counts them). */
  asked: UserQuestion[]; answers: number; workers: number; children: number;
  deliverablePrs: Set<string>;
  firstOwner: ModelRun | null; launches: readonly FactLaunch[]; wasteByTask: ReadonlyMap<string, Waste>;
  /**
   * The user's instructions to the unit or any Task under it, after the request itself (answers and send-backs are not
   * instructions), and decisions recorded by the user or an agent.
   */
  instructions: ReturnType<typeof laterInstructionsFrom>;
};
type LaunchRecord = Pick<RunRecord, 'state' | 'requestId' | 'resumes' | 'supersededBy'>;
export type FailureRecord = Pick<RunRecord, 'id' | 'state' | 'reason' | 'session' | 'launch' | 'resumes' | 'availability'>;
export type FactLaunch = Launch & LaunchRecord & { tallyEligible: boolean; failure: AnalysisFailureCause | null };
export type Waste = keyof AnalysisUsageCounts['wasted'];
export type AnalysisFacts = {
  nodes: ReadonlyMap<string, TaskNode>; units: ReadonlyMap<string, Unit>; rootOf: ReadonlyMap<string, string>;
  usageRootOf: ReadonlyMap<string, string>; first: ReadonlySet<string>;
  /** The user's actions on every task and their messages to the coordinator, in time order (made on first use). */
  activity: () => readonly Activity[];
  process: ReadonlyMap<string, ProcessFacts>;
};

const nodeRows = `SELECT t.id AS internal,t.external_id AS id,t.title,
    p.external_id AS parent,pr.external_id AS project,t.kind,t.lifecycle,t.user_requested AS requested,t.base_state AS state,t.hold,t.created_at AS created
  FROM tasks t LEFT JOIN tasks p ON p.id=t.parent_id LEFT JOIN tasks pr ON pr.id=t.project_task_id`;
/**
 * Every Task row, or only those named (by ID): a Task's row names only itself, so a change reads only its own. Read row
 * by row, giving the loop back as it goes.
 */
export async function readNodes(db: DatabaseSync, slices: Slices, ids?: ReadonlySet<string>) {
  const nodes: TaskNode[] = [];
  for (const row of ids ? db.prepare(nodeRows + ' WHERE t.external_id IN (SELECT value FROM json_each(?))').iterate(JSON.stringify([...ids]))
    : db.prepare(nodeRows).iterate()) {
    nodes.push({ ...row, requested: row.requested === 1, hold: row.hold === 1 } as TaskNode);
    if (slices.due) await slices.pause();
  }
  return nodes;
}

/** Current state of the Run's task and its ancestors within the usage unit. A stop anywhere takes priority. */
export function taskWaste(task: string, nodes: ReadonlyMap<string, Pick<TaskNode, 'kind' | 'state' | 'hold' | 'parent'>>): Waste | null {
  let waste: Waste | null = null;
  for (let node = nodes.get(task); node?.kind === 'task'; node = nodes.get(node.parent ?? '')) {
    if (node.state === 'stopped') return 'stopped';
    if (node.hold || node.state === 'waiting') waste = 'stalled';
  }
  return waste;
}

/** Keep the launch choices and counting facts without retaining the Run's command, environment, or other metadata. */
export const runFromRow = (row: Record<string, unknown>) => {
  const record = JSON.parse(String(row.record)) as RunRecord;
  const run: RunEvidence = { id: record.id, task: record.task, role: record.role, agent: record.agent, state: record.state,
    created_at: record.created_at, started_at: record.started_at, ended_at: record.ended_at, session: record.session,
    launch: { adapter: record.launch.adapter, values: record.launch.values }, pids: { agent: record.pids.agent },
    usage: record.usage && { run: record.usage.run, includesEarlier: record.usage.includesEarlier } };
  const launch = launchOf(run);
  const { id, state, requestId, resumes, supersededBy, reason, session, availability } = record;
  const failure = state === 'failed' ? { id, state, reason, session, launch: record.launch, resumes, availability } : null;
  return { run, launch: launch && { ...launch, state, requestId, resumes, supersededBy, failure: null, tallyEligible: row.tally_eligible === 1 }, failure };
};
/** Whether a Run was made before another (by its creation, then its number): a unit's first owner Run is the earliest. */
export const madeBefore = (run: Pick<RunEvidence, 'id' | 'created_at'>, other: Pick<RunEvidence, 'id' | 'created_at'>) => {
  const time = Date.parse(run.created_at) - Date.parse(other.created_at);
  return time < 0 || time === 0 && Number(run.id.slice(1)) < Number(other.id.slice(1));
};

export function runRows(db: DatabaseSync, tallySince: number, ids?: Set<string>) {
  const prefix = `SELECT record, (${tallyEligible}) AS tally_eligible FROM runs WHERE task_id IS NOT NULL`;
  if (!ids) return db.prepare(prefix).iterate(tallySince);
  if (!ids.size) return [];
  return db.prepare(prefix + ' AND id IN (SELECT value FROM json_each(?))')
    .iterate(tallySince, runNumbers(ids));
}

/** Analysis units gather their task subtree under the nearest project. */
export function analysisLineage<Node extends { kind: string; lifecycle: string }>(
  node: Node | undefined, parentOf: (node: Node) => Node | undefined,
) {
  if (node?.kind !== 'task') return;
  let top = node, hasDeletedTask = node.lifecycle === 'deleted';
  let parent = parentOf(top);
  while (parent?.kind === 'task') {
    top = parent;
    hasDeletedTask ||= top.lifecycle === 'deleted';
    parent = parentOf(top);
  }
  if (parent?.kind !== 'project' || parent.lifecycle === 'deleted' || top.lifecycle === 'deleted') return;
  return { top, project: parent, hasDeletedTask };
}

/** Which unit each Task counts toward (its top Task under a project), and the Tasks each unit gathers. */
export function ancestry(nodes: ReadonlyMap<string, TaskNode>) {
  const rootOf = new Map<string, string>(), usageRootOf = new Map<string, string>();
  const members = new Map<string, string[]>(), usageMembers = new Map<string, string[]>();
  const join = (groups: Map<string, string[]>, top: string, id: string) => {
    const group = groups.get(top);
    if (group) group.push(id);
    else groups.set(top, [id]);
  };
  for (const node of nodes.values()) {
    const lineage = analysisLineage(node, each => nodes.get(each.parent ?? ''));
    if (!lineage) continue;
    const { top, hasDeletedTask } = lineage;
    // Usage follows the whole subtree. Task history still stops at a deleted Task.
    usageRootOf.set(node.id, top.id);
    join(usageMembers, top.id, node.id);
    if (hasDeletedTask) continue;
    rootOf.set(node.id, top.id);
    join(members, top.id, node.id);
  }
  return { rootOf, usageRootOf, members, usageMembers };
}

const canonicalPrRef = (ref: string) => {
  const [github] = prLinks([ref]);
  return github ?? ref.trim();
};

/** Pull requests linked as `pr` parts on the latest version of each active task deliverable. */
export async function deliverablePrLinks(db: DatabaseSync, nodes: readonly TaskNode[], slices: Slices, full = false) {
  const found = new Map<string, Set<string>>();
  if (nodes.length) {
    const sql = `SELECT d.task_id, p.ref
      FROM deliverables d
      JOIN deliverable_versions v ON v.id = (
        SELECT id FROM deliverable_versions WHERE deliverable_id = d.id ORDER BY number DESC LIMIT 1
      )
      JOIN version_parts vp ON vp.version_id = v.id
      JOIN deliverable_parts p ON p.id = vp.part_id
      WHERE ${full ? '' : 'd.task_id IN (SELECT value FROM json_each(?)) AND '}d.for_item IS NULL AND d.dropped_at IS NULL AND p.kind = 'pr'`;
    const rows = full ? db.prepare(sql).iterate() : db.prepare(sql).iterate(JSON.stringify(nodes.map(node => node.internal)));
    for (const row of rows) {
      const key = String(row.task_id), links = found.get(key) ?? new Set<string>();
      const normalized = canonicalPrRef(String(row.ref));
      if (normalized) links.add(normalized);
      found.set(key, links);
      if (slices.due) await slices.pause();
    }
  }
  return new Map(nodes.map(node => [node.id, found.get(node.internal) ?? new Set<string>()]));
}

type UnitParts = Pick<Unit, 'log' | 'ownQuestions' | 'childQuestions' | 'judgments' | 'deliverablePrs'>;
export type UnitSummary = Pick<Unit, 'outcome' | 'workers' | 'firstOwner' | 'instructions'>;

export function unitParts(id: string, ids: readonly string[], histories: ReadonlyMap<string, TaskHistorySummary>,
  deliverablePrsByTask: ReadonlyMap<string, ReadonlySet<string>>) {
  const own = histories.get(id) ?? EMPTY_TASK_HISTORY;
  const childQuestions: UserQuestion[] = [], judgments: Judgment[] = [], laterHistories: LaterHistory[] = [];
  const deliverablePrs = new Set<string>();
  for (const task of ids) {
    const history = histories.get(task) ?? EMPTY_TASK_HISTORY;
    if (task !== id) for (const question of history.questions) childQuestions.push(question);
    for (const judgment of history.judgments) judgments.push(judgment);
    laterHistories.push(history.later);
    for (const link of deliverablePrsByTask.get(task) ?? []) deliverablePrs.add(link);
  }
  const parts: UnitParts = { log: own.timeline, ownQuestions: own.questions, childQuestions, judgments, deliverablePrs };
  return { parts, own, laterHistories };
}

export function unitSummary(node: TaskNode, history: ReturnType<typeof unitParts>,
  firstOwner: ModelRun | null, memberIds: readonly string[]): UnitSummary {
  const { parts, own, laterHistories } = history;
  const questions = [...parts.ownQuestions, ...parts.childQuestions];
  const instructions = laterInstructionsFrom(own.later, laterHistories);
  const outcome = taskOutcomeFromHistories(own.timeline, node.state, node.created, questions, laterHistories);
  const workers = new Set([...memberIds, ...own.memberPlacements]).size;
  return { outcome, workers, firstOwner, instructions };
}

export function assembleUnitFacts(node: TaskNode, taskIds: readonly string[], parts: UnitParts, summary: UnitSummary,
  launches: readonly FactLaunch[], wasteByTask: ReadonlyMap<string, Waste>): Unit {
  const { outcome } = summary;
  const ended = outcome.finishedAt ?? outcome.doneAt;
  const from = Date.parse(outcome.requestedAt), to = ended ? Date.parse(ended) : null;
  const asked = [...parts.ownQuestions, ...parts.childQuestions].filter(question => question.from >= from && (to === null || question.from <= to));
  return { node, taskIds, launches, wasteByTask, ...parts, ...summary,
    questions: asked.length, asked, answers: asked.filter(question => question.answered).length, children: taskIds.length - 1 };
}

export function unitFacts(node: TaskNode, ids: readonly string[], histories: ReadonlyMap<string, TaskHistorySummary>,
  deliverablePrsByTask: ReadonlyMap<string, ReadonlySet<string>>,
  firstOwner: RunEvidence | null, launches: readonly FactLaunch[],
  wasteByTask: ReadonlyMap<string, Waste>, memberIds: readonly string[]): Unit {
  const history = unitParts(node.id, ids, histories, deliverablePrsByTask);
  const summary = unitSummary(node, history, firstOwner && modelRun(firstOwner), memberIds);
  return assembleUnitFacts(node, ids, history.parts, summary, launches, wasteByTask);
}

// Wait segments depend on history alone, so unchanged unit facts keep them across scopes, zones and reads.
const waitSegments = new WeakMap<Unit, readonly UserWait[]>();
export function unitWaits(unit: Unit) {
  let waits = waitSegments.get(unit);
  if (!waits) {
    waits = userWaits(unit.log, unit.ownQuestions, unit.childQuestions, Date.parse(unit.outcome.requestedAt));
    waitSegments.set(unit, waits);
  }
  return waits;
}

/**
 * Ended-task clocks depend only on these facts (usage reads do not need them): a unit accepted or stopped, or done by
 * its owner without acceptance, runs to that end.
 */
const finishedClocks = new WeakMap<Unit, ReturnType<typeof clocks>>();
export function finishedClock(unit: Unit) {
  const ended = unit.outcome.finishedAt ?? unit.outcome.doneAt;
  if (!ended) return null;
  let clock = finishedClocks.get(unit);
  if (!clock) {
    const to = Date.parse(ended);
    clock = clocks(unit.log, unit.ownQuestions, unit.childQuestions, unit.launches, Date.parse(unit.outcome.requestedAt), to, to);
    finishedClocks.set(unit, clock);
  }
  return clock;
}

/** A unit's review rounds (rules.ts reviewRounds) up to its end, or `now` while it is open; kept once it has ended. */
const endedRounds = new WeakMap<Unit, Round[]>();
export function roundsOf(unit: Unit, now: number): Round[] {
  const kept = endedRounds.get(unit);
  if (kept) return kept;
  const ended = unit.outcome.finishedAt ?? unit.outcome.doneAt;
  const rounds = reviewRounds(unit.log, unit.asked, unit.launches, Date.parse(unit.outcome.requestedAt), ended ? Date.parse(ended) : now);
  if (ended) endedRounds.set(unit, rounds);
  return rounds;
}

const roundTotals = new WeakMap<Unit, ReturnType<typeof summarizeRounds>>();
function summarizeRounds(rounds: readonly Round[]) {
  const first = { ms: 0, tokens: 0 }, later = { ms: 0, tokens: 0 };
  rounds.forEach((round, index) => {
    const sum = index === 0 ? first : later;
    sum.ms += round.to - round.from;
    sum.tokens += round.tokens;
  });
  return { first, later };
}

/** Totals of an ended task's first review round and all following rounds. */
export function summedRoundsOf(unit: Unit) {
  let totals = roundTotals.get(unit);
  if (!totals) {
    totals = summarizeRounds(roundsOf(unit, 0));
    roundTotals.set(unit, totals);
  }
  return totals;
}
