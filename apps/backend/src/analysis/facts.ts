import type { DatabaseSync } from 'node:sqlite';
import { ControlStore, type ChangeKey, type ChangeLog } from '@alpacawork/db';
import { speaksForUser, type TaskBaseState } from '@alpacawork/raw';
import type { RunRecord } from '@alpacawork/contract/run';
import type { AnalysisUsageCounts } from '@alpacawork/contract/analysis';
import { taskLogsOf } from '../control/task-history.js';
import { Slices } from './slices.js';
import { clocks, conversationKey, EMPTY_TASK_HISTORY, hasCorrectionBeforeAcceptance, laterInstructionsFrom, requestedAtOf, reviewRounds, summarizeTaskLog, taskEnd, type AnalysisLogEntry,
  type LaterHistory, type Round, firstLaunch, launchOf, modelRun, prLinks, taskOutcome, type TaskHistorySummary,
  userWaits, type UserWait, type Judgment, type Launch, type ModelRun, type Outcome, type RunEvidence, type UserQuestion } from './rules.js';
import { tallyEligible } from './tally-scope.js';
import type { Activity } from './presence.js';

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
export type FactLaunch = Launch & LaunchRecord & { tallyEligible: boolean; failure: FailureRecord | null };
export type Waste = keyof AnalysisUsageCounts['wasted'];
export type AnalysisFacts = {
  nodes: ReadonlyMap<string, TaskNode>; units: ReadonlyMap<string, Unit>; rootOf: ReadonlyMap<string, string>;
  usageRootOf: ReadonlyMap<string, string>; first: ReadonlySet<string>;
  /** The user's actions on every task and their messages to the coordinator, in time order (made on first use). */
  activity: () => readonly Activity[];
};

const nodeRows = `SELECT t.id AS internal,t.external_id AS id,t.title,
    p.external_id AS parent,pr.external_id AS project,t.kind,t.lifecycle,t.user_requested AS requested,t.base_state AS state,t.hold,t.created_at AS created
  FROM tasks t LEFT JOIN tasks p ON p.id=t.parent_id LEFT JOIN tasks pr ON pr.id=t.project_task_id`;
/**
 * Every Task row, or only those named (by ID): a Task's row names only itself, so a change reads only its own. Read row
 * by row, giving the loop back as it goes.
 */
async function readNodes(db: DatabaseSync, slices: Slices, ids?: ReadonlySet<string>) {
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
const runFromRow = (row: Record<string, unknown>) => {
  const record = JSON.parse(String(row.record)) as RunRecord;
  const run: RunEvidence = { id: record.id, task: record.task, role: record.role, agent: record.agent, state: record.state,
    created_at: record.created_at, started_at: record.started_at, ended_at: record.ended_at, session: record.session,
    launch: { adapter: record.launch.adapter, values: record.launch.values }, pids: { agent: record.pids.agent },
    usage: record.usage && { run: record.usage.run, includesEarlier: record.usage.includesEarlier } };
  const launch = launchOf(run);
  const { id, state, requestId, resumes, supersededBy, reason, session, availability } = record;
  const failure = state === 'failed' ? { id, state, reason, session, launch: record.launch, resumes, availability } : null;
  return { run, launch: launch && { ...launch, state, requestId, resumes, supersededBy, failure, tallyEligible: row.tally_eligible === 1 } };
};
/** Whether a Run was made before another (by its creation, then its number): a unit's first owner Run is the earliest. */
const madeBefore = (run: RunEvidence, other: RunEvidence) => {
  const time = Date.parse(run.created_at) - Date.parse(other.created_at);
  return time < 0 || time === 0 && Number(run.id.slice(1)) < Number(other.id.slice(1));
};

function runRows(db: DatabaseSync, tallySince: number, ids?: Set<string>) {
  const prefix = `SELECT record, (${tallyEligible}) AS tally_eligible FROM runs WHERE task_id IS NOT NULL`;
  if (!ids) return db.prepare(prefix).iterate(tallySince);
  if (!ids.size) return [];
  return db.prepare(prefix + ' AND id IN (SELECT value FROM json_each(?))')
    .iterate(tallySince, JSON.stringify([...ids].map(id => Number(id.slice(1)))));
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
function ancestry(nodes: ReadonlyMap<string, TaskNode>) {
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
async function deliverablePrLinks(db: DatabaseSync, nodes: readonly TaskNode[], slices: Slices, full = false) {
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

export function unitFacts(node: TaskNode, ids: readonly string[], histories: ReadonlyMap<string, TaskHistorySummary>,
  deliverablePrsByTask: ReadonlyMap<string, ReadonlySet<string>>,
  firstOwner: RunEvidence | null, launches: readonly FactLaunch[],
  wasteByTask: ReadonlyMap<string, Waste>, memberIds: readonly string[]): Unit {
  const own = histories.get(node.id) ?? EMPTY_TASK_HISTORY;
  const ownQuestions = own.questions, childQuestions: UserQuestion[] = [], judgments: Judgment[] = [];
  const deliverablePrs = new Set<string>();
  const laterHistories: LaterHistory[] = [];
  for (const id of ids) {
    const history = histories.get(id) ?? EMPTY_TASK_HISTORY;
    if (id !== node.id) childQuestions.push(...history.questions);
    for (const judgment of history.judgments) judgments.push(judgment);
    laterHistories.push(history.later);
    for (const link of deliverablePrsByTask.get(id) ?? []) deliverablePrs.add(link);
  }
  const instructions = laterInstructionsFrom(own.later, laterHistories);
  const requestedAt = requestedAtOf(own.timeline, node.created), { acceptedAt } = taskEnd(own.timeline, node.state);
  const correctedAtAcceptance = acceptedAt !== null && hasCorrectionBeforeAcceptance(laterHistories,
    Date.parse(requestedAt), Date.parse(acceptedAt), own.later.initial?.id);
  const outcome = taskOutcome(own.timeline, node.state, node.created, [...ownQuestions, ...childQuestions], correctedAtAcceptance);
  // A unit done without acceptance stops at its done time as a finished one does at its end.
  const ended = outcome.finishedAt ?? outcome.doneAt;
  const from = Date.parse(outcome.requestedAt), to = ended ? Date.parse(ended) : null;
  const questions = [...ownQuestions, ...childQuestions].filter(question => question.from >= from && (to === null || question.from <= to));
  const workers = new Set(memberIds);
  // The placement row remembers its final role. Its history retains member assignments before a promotion.
  for (const placementId of own.memberPlacements) workers.add(placementId);
  return { node, taskIds: ids, outcome, log: own.timeline, ownQuestions, childQuestions, judgments, questions: questions.length, asked: questions,
    answers: questions.filter(question => question.answered).length, workers: workers.size, children: ids.length - 1,
    deliverablePrs, firstOwner: firstOwner && modelRun(firstOwner), launches, wasteByTask, instructions };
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

/**
 * The user's messages to the coordinator (all of them, or those named), each with the Tasks that show it (none
 * when none does): one action per Task, at the time the message was sent, by message. Cancellations recorded
 * before admission have no message to count.
 */
function coordinatorMessages(db: DatabaseSync, ids?: readonly string[]) {
  const sql = `SELECT q.id, q.submitted_at AS at, t.external_id AS task FROM requests q
      JOIN coordinator_conversations c ON c.id=q.conversation_id
      LEFT JOIN task_dialogues d ON d.request_id=q.id AND q.delivery_state <> 'aborted' LEFT JOIN tasks t ON t.id=d.task_uuid
    WHERE q.coordinator_turn_no IS NOT NULL AND q.body <> ''`;
  const rows = ids ? db.prepare(sql + ' AND q.id IN (SELECT value FROM json_each(?))').all(JSON.stringify(ids)) : db.prepare(sql).all();
  const messages = new Map<string, Activity[]>();
  for (const row of rows) {
    const id = String(row.id), actions = messages.get(id) ?? [];
    actions.push({ at: Date.parse(String(row.at)), task: row.task === null ? null : String(row.task) });
    messages.set(id, actions);
  }
  return messages;
}

/** Every action in time order, made once when a read first needs it. */
function activityOf(acts: ReadonlyMap<string, readonly number[]>, messages: ReadonlyMap<string, readonly Activity[]>) {
  let made: Activity[] | undefined;
  return () => made ??= [...[...messages.values()].flat(), ...[...acts].flatMap(([task, times]) => times.map(at => ({ at, task })))]
    .sort((a, b) => a.at - b.at);
}
const sameTimes = (a: readonly number[] | undefined, b: readonly number[]) => a?.length === b.length && a.every((time, at) => time === b[at]);

/**
 * Task histories are read from the table this many Tasks at a time (not through the kept history, which reads every
 * Task's at once), so a full read gives the loop back between them.
 */
const HISTORY_SLICE = 500;

export const isAnalysisFactChange = ({ kind }: ChangeKey) =>
  kind === 'task' || kind === 'decision' || kind === 'run' || kind === 'placement' ||
  kind === 'deliverable' || kind === 'request' || kind === 'dialogue';

/**
 * A single serve owns this reader. Its journal cursor only advances after a full committed read. A read after changes
 * reads again only what they name (the Tasks, Runs and placements changed) and counts again only the units
 * whose Tasks or Runs those are; the rest is kept as it was counted.
 */
export class FactsCache {
  private data?: AnalysisFacts;
  private tree?: ReturnType<typeof ancestry>;
  private histories = new Map<string, TaskHistorySummary>();
  private deliverablePrs = new Map<string, ReadonlySet<string>>();
  private runsByTask = new Map<string, Map<string, FactLaunch>>();
  private firstOwners = new Map<string, RunEvidence>();
  /** Launches grouped by provider and session ID. */
  private sessions = new Map<string, Set<FactLaunch>>();
  /** IDs of the Runs that began their conversations, shared with published facts. */
  private first = new Set<string>();
  /** Each Task's times of the user's actions (their own or the coordinator's for them), and the coordinator's messages. */
  private acts = new Map<string, number[]>();
  private messages = new Map<string, Activity[]>();
  /** The user's actions as last made; kept while neither their actions nor their messages change. */
  private activity?: () => readonly Activity[];
  private workspace: unknown;
  private readonly release?: () => void;
  constructor(private readonly root: string, private readonly tallySince: number, private readonly journal?: ChangeLog) {
    this.release = journal?.register('analysis');
  }

  close() { this.release?.(); }

  /**
   * The facts as of one read point, which this read takes itself: the journal's position is read and the read point
   * taken right after it, with no pause between them, so every change the position counts is in what is read (a change
   * committed after the position and before the read point is read twice, never missed). The work gives the event loop
   * back every slice and holds that read point across the pauses (ControlStore.readAsync); reads are taken one at a time
   * (the caller's queue). What is returned is never changed afterwards, so a read still counting over older facts counts
   * them as they were.
   */
  async read(slices: Slices): Promise<AnalysisFacts>;
  async read<T>(slices: Slices, before: (db: DatabaseSync) => T): Promise<{ facts: AnalysisFacts; extra: T }>;
  async read<T>(slices: Slices, before?: (db: DatabaseSync) => T): Promise<AnalysisFacts | { facts: AnalysisFacts; extra: T }> {
    const store = new ControlStore(this.root, { busyTimeoutMs: 10_000 }, true);
    try {
      return await store.readAsync(async () => {
        if (!before) return this.readAt(store.connection, slices);
        const extra = before(store.connection);
        const facts = await this.readAt(store.connection, slices);
        return { facts, extra };
      });
    }
    finally { store.close(); }
  }

  private async readAt(db: DatabaseSync, slices: Slices): Promise<AnalysisFacts> {
    const change = this.journal?.read('analysis');
    // The transaction's first statement: the read point is taken here.
    const identity = db.prepare('SELECT id FROM workspace_identity WHERE singleton=1').get()?.id;
    const full = !this.data || this.workspace !== identity || !change || change.kind === 'overflow';
    try {
      const keys = full || change.kind !== 'changes' ? [] : change.batches.flatMap(batch => batch.keys.filter(isAnalysisFactChange));
      const next = full || keys.length ? await this.refresh(db, full, keys, slices) : this.data!;
      if (change) this.journal!.acknowledge('analysis', change.through);
      this.workspace = identity;
      return this.data = next;
    } catch (error) {
      // The next read rebuilds if any slice was already read when an input failed.
      this.data = undefined;
      throw error;
    }
  }

  private keepRun({ run, launch }: ReturnType<typeof runFromRow>, changedSessions?: Set<string>) {
    let own = this.runsByTask.get(run.task);
    if (!own) this.runsByTask.set(run.task, own = new Map());
    const previous = own.get(run.id);
    if (launch) own.set(run.id, launch);
    else own.delete(run.id);
    const first = this.firstOwners.get(run.task);
    if (run.role === 'owner' && (!first || first.id === run.id || madeBefore(run, first))) this.firstOwners.set(run.task, run);
    const before = previous && conversationKey(previous), after = launch && conversationKey(launch);
    if (previous && before) this.sessions.get(before)!.delete(previous);
    if (launch && after) {
      let group = this.sessions.get(after);
      if (!group) this.sessions.set(after, group = new Set());
      group.add(launch);
    }
    if (!changedSessions || (!before && !after) || (before === after && previous?.started === launch?.started)) return;

    // Copy once before changing the set shared with earlier reads. Remove departing IDs before
    // electing any new firsts: a Run can move straight from one conversation to another.
    if (this.first === this.data?.first) this.first = new Set(this.first);
    this.first.delete(run.id);
    if (before) changedSessions.add(before);
    if (after) changedSessions.add(after);
  }

  private async settleFirst(keys: Iterable<string>, slices: Slices) {
    for (const key of keys) {
      const group = this.sessions.get(key)!;
      const first = firstLaunch(group);
      if (!first) this.sessions.delete(key);
      else {
        for (const launch of group) if (launch !== first) this.first.delete(launch.id);
        this.first.add(first.id);
      }
      if (slices.due) await slices.pause();
    }
  }

  private async refresh(db: DatabaseSync, full: boolean, keys: readonly ChangeKey[], slices: Slices): Promise<AnalysisFacts> {
    const changedTasks = new Set(keys.filter(key => key.kind === 'task').map(key => key.id));
    const decisions = keys.filter(key => key.kind === 'decision').map(key => key.id);
    if (decisions.length) for (const row of db.prepare('SELECT DISTINCT task_id FROM result_decisions WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(decisions)))
      changedTasks.add(String(row.task_id));
    const runIds = new Set(keys.filter(key => key.kind === 'run').map(key => key.id));
    const placementIds = keys.filter(key => key.kind === 'placement').map(key => key.id);
    const deliverableIds = keys.filter(key => key.kind === 'deliverable').map(key => Number(key.id)).filter(Number.isFinite);
    const messaged = keys.some(key => key.kind === 'request' || key.kind === 'dialogue');
    const previous = this.data, taskIds = new Set(changedTasks);
    if (full) {
      for (const kept of [this.histories, this.deliverablePrs, this.runsByTask, this.firstOwners, this.sessions, this.acts]) kept.clear();
      this.first = new Set();
    }
    let nodes = previous?.nodes ?? new Map<string, TaskNode>();
    if (full) nodes = new Map((await readNodes(db, slices)).map(node => [node.id, node]));
    else if (changedTasks.size) {
      const next = new Map(nodes);
      for (const node of await readNodes(db, slices, changedTasks)) next.set(node.id, node);
      nodes = next;
    }
    const tasks = full ? [...nodes.values()].filter(node => node.kind === 'task') : [];
    const historyNodes = full ? tasks : [...changedTasks].flatMap(id => nodes.get(id)?.kind === 'task' ? [nodes.get(id)!] : []);
    let acted = false;
    for (let at = 0; at < historyNodes.length; at += HISTORY_SLICE) {
      const part = historyNodes.slice(at, at + HISTORY_SLICE);
      const current = taskLogsOf(db, part.map(node => node.internal));
      for (const node of part) {
        const log = current.get(node.internal) ?? [];
        this.histories.set(node.id, summarizeTaskLog(log));
        const times = log.flatMap(entry => speaksForUser(entry.actor) ? [Date.parse(entry.at)] : []);
        if (!sameTimes(this.acts.get(node.id), times)) { this.acts.set(node.id, times); acted = true; }
      }
      if (slices.due) await slices.pause();
    }
    if (full) { this.messages = coordinatorMessages(db); acted = true; }
    else if (messaged) {
      // A request key names the request; a dialogue key names the Task and the request it links.
      const ids = [...new Set(keys.flatMap(key => key.kind === 'request' ? [key.id]
        : key.kind === 'dialogue' ? [(JSON.parse(key.id) as [string, string])[1]] : []))];
      const read = coordinatorMessages(db, ids);
      for (const id of ids) {
        const before = this.messages.get(id), after = read.get(id);
        // A write that changes only how a message was delivered leaves its actions as they were.
        if (JSON.stringify(before ?? null) === JSON.stringify(after ?? null)) continue;
        if (after) this.messages.set(id, after); else this.messages.delete(id);
        acted = true;
      }
    }
    if (acted || !this.activity) this.activity = activityOf(new Map(this.acts), new Map(this.messages));
    if (full || deliverableIds.length) {
      const deliverableTaskIds = full ? undefined : new Set(
        db.prepare('SELECT DISTINCT task_id FROM deliverables WHERE id IN (SELECT value FROM json_each(?))')
          .all(JSON.stringify(deliverableIds)).map(row => String(row.task_id)),
      );
      const targets = full ? tasks : [...nodes.values()].filter(node => node.kind === 'task' && deliverableTaskIds!.has(node.internal));
      for (const [id, links] of await deliverablePrLinks(db, targets, slices, full)) {
        this.deliverablePrs.set(id, links); taskIds.add(id);
      }
    }
    if (slices.due) await slices.pause();
    const sessionKeys = full ? undefined : new Set<string>();
    for (const row of runRows(db, this.tallySince, full ? undefined : runIds)) {
      const item = runFromRow(row);
      this.keepRun(item, sessionKeys);
      if (!full) taskIds.add(item.run.task);
      if (slices.due) await slices.pause();
    }
    await this.settleFirst(sessionKeys ?? this.sessions.keys(), slices);
    if (slices.due) await slices.pause();
    const moved = full || changedTasks.size > 0;
    const tree = this.tree = moved ? ancestry(nodes) : this.tree!;
    const { rootOf, usageRootOf, members, usageMembers } = tree;
    if (slices.due) await slices.pause();
    const dirty = new Set(full ? [...members.keys()] : []);
    if (placementIds.length)
      for (const row of db.prepare('SELECT DISTINCT task_id FROM placements WHERE id IN (SELECT value FROM json_each(?))')
        .all(JSON.stringify(placementIds))) taskIds.add(String(row.task_id));
    if (!full) {
      const scopes = [[previous!.rootOf, rootOf], [previous!.usageRootOf, usageRootOf]] as const;
      for (const [previousRoots, nextRoots] of scopes) {
        for (const id of taskIds) {
          const before = previousRoots.get(id), after = nextRoots.get(id);
          if (before) dirty.add(before);
          if (after) dirty.add(after);
        }
        // A move or deletion can affect every Task underneath the changed row.
        if (moved) for (const [id, root] of previousRoots) {
          const next = nextRoots.get(id);
          if (root !== next) { dirty.add(root); if (next) dirty.add(next); }
        }
      }
    }
    if (slices.due) await slices.pause();
    const units = full ? new Map<string, Unit>() : new Map(previous!.units);
    const workers = new Map<string, string[]>();
    if (dirty.size) {
      const placementRows = full
        ? db.prepare('SELECT task_id,id FROM placements WHERE responsible=0').all()
        : db.prepare('SELECT task_id,id FROM placements WHERE responsible=0 AND task_id IN (SELECT value FROM json_each(?))').all(JSON.stringify([...dirty]));
      for (const row of placementRows) {
        const id = String(row.task_id);
        if (full && !dirty.has(id)) continue;
        const group = workers.get(id) ?? [];
        group.push(String(row.id)); workers.set(id, group);
      }
    }
    if (slices.due) await slices.pause();
    for (const id of dirty) {
      const node = nodes.get(id), group = members.get(id);
      if (!node || !group) { units.delete(id); continue; }
      const launches: FactLaunch[] = [], wasteByTask = new Map<string, Waste>();
      for (const task of usageMembers.get(id) ?? []) {
        const runs = this.runsByTask.get(task);
        if (!runs?.size) continue;
        const waste = taskWaste(task, nodes);
        if (waste) wasteByTask.set(task, waste);
        for (const launch of runs.values()) launches.push(launch);
      }
      units.set(id, unitFacts(node, group, this.histories, this.deliverablePrs, this.firstOwners.get(id) ?? null,
        launches, wasteByTask, workers.get(id) ?? []));
      if (slices.due) await slices.pause();
    }
    return { nodes, units, rootOf, usageRootOf, first: this.first, activity: this.activity! };
  }
}
