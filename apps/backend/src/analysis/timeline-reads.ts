/**
 * analysis trace | findings | at | changes: one load of a task's records (its whole subtree) at one read point, then the
 * answer counted from that load alone (timeline.ts, findings.ts). The caller has authorized reading the task.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, type Stats } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { requestHeading } from '@alpacawork/contract';
import { ControlStore } from '@alpacawork/db';
import { readValuesAt } from '../control/task-values-store.js';
import { RUN_FILES, runFolder, type RunRecord } from '@alpacawork/contract/run';
import { analysisStepsMissingSchema, type AnalysisEvidence } from '@alpacawork/contract/analysis';
import type { AnalysisAtInput, AnalysisAtView, AnalysisChangesInput, AnalysisChangesView, AnalysisHead, AnalysisFindingsInput, AnalysisFindingsView, AnalysisTraceInput,
  AnalysisTraceScope, AnalysisTraceView } from '@alpacawork/contract/analysis';
import type { TaskLog } from '@alpacawork/raw/task-log-schema';
import { needsCause, type TaskBaseState } from '@alpacawork/raw';
import { taskLogs } from '../control/task-history.js';
import { decisionAt, decisionsOf } from '../control/result-decisions.js';
import { answerNotices, answerReceipts, resultAnswers } from '../control/recorded-verdicts.js';
import { RunStore } from '@alpacawork/runs';
import { readConditions } from '../runs/conditions.js';
import { runStepIndexOf } from '../runs/run-steps.js';
import { testObservations, type TestObservation } from '../runs/step-evidence.js';
import { serverZone } from './calendar.js';
import type { Activity } from './presence.js';
import { Kept, type Slices } from './slices.js';
import { inDays } from './calendar.js';
import { scopeChangeEvents, type ChangeRun } from './changes.js';
import type { FactLaunch } from './facts.js';
import { allRules, findFindings, STEP_RULES, thresholdsOf } from './findings.js';
import { breakdown, iso, isOpen, lanes, marks, sceneUrl, segments, situationAt, spans, timedSteps, waited, wholePeriod,
  type Interval, type TraceRecords, type TraceRequest, type TraceRun, type TraceStep, type TraceTask, type TraceValueChange } from './timeline.js';

import { directionChanged } from '../control/action-reasons.js';
import { readFieldCatalog, readValueChanges } from '../control/task-values-store.js';

import { deliverableRefs, fileReference, joinDeliverables } from './deliverables.js';
import { readRunSummaryFacts, readSummaryStepIndex, summaryObservations } from './run-summary-read.js';
import { excerpt } from '../receiver/history-turn-words.js';
import { readTallyScope } from './tally-scope.js';
import { eventsOf } from '../control/checklist-events.js';
import { reviewItems, runUsageOf } from './check-reads.js';
import { recordedWorkSpan, workSplit } from './work-split.js';
import type { ChecklistEvent, ReviewItem } from './work-split.js';

const FIRST_LINE = 200;
const firstLine = (text: string) => {
  const { words } = requestHeading(text);
  return words.length > FIRST_LINE ? excerpt(words, FIRST_LINE - 1).words + '…' : words;
};

type TaskRow = { internal: string; id: string; parent: string | null; title: string; project: string; created: string; state: TaskBaseState };
const taskRows = `SELECT t.id AS internal,t.external_id AS id,p.external_id AS parent,t.title,pr.external_id AS project,t.created_at AS created,t.base_state AS state
  FROM tasks t LEFT JOIN tasks p ON p.id=t.parent_id JOIN tasks pr ON pr.id=t.project_task_id`;

/** The task and every task under it (the user acting on any of them acts on this task), the root first. */
function familyOf(db: DatabaseSync, task: string): TaskRow[] {
  const root = db.prepare(`${taskRows} WHERE t.external_id=? AND t.kind='task' AND t.lifecycle<>'deleted'`).get(task) as TaskRow | undefined;
  if (!root) throw new Problem(PROBLEM_CODE.notFound, 'Task does not exist', { task });
  const below = db.prepare(`WITH RECURSIVE under(id) AS (SELECT id FROM tasks WHERE parent_id=?
      UNION SELECT t.id FROM tasks t JOIN under u ON t.parent_id=u.id WHERE t.kind='task')
    ${taskRows} WHERE t.id IN (SELECT id FROM under) AND t.kind='task' AND t.lifecycle<>'deleted' ORDER BY t.number`).all(root.internal) as TaskRow[];
  return [root, ...below];
}

function requestsOf(db: DatabaseSync, tasks: readonly string[]): Map<string, TraceRequest> {
  const rows = db.prepare(`SELECT q.id,q.task_id AS task,q.purpose,q.author,q.submitted_at AS at,q.body,q.answers_question AS answers,
      p.task_id AS author_task,COALESCE(rt.boundary_run_id,json_extract(l.entry,'$.runId')) AS result_run
    FROM requests q LEFT JOIN placements p ON p.id=json_extract(q.author,'$.placementId')
    LEFT JOIN returns rt ON rt.request_id=q.id
    LEFT JOIN task_log l ON l.id=rt.cause_log_id
    WHERE q.task_id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(tasks));
  return new Map(rows.map(row => {
    const author = JSON.parse(String(row.author)) as { kind: string };
    const by = author.kind !== 'placement' ? 'user' : row.author_task === row.task ? 'owner' : 'parent';
    const purpose = row.purpose === 'review_send_back' ? 'send-back' : row.purpose === 'return_continuation' ? 'return' : 'instruction';
    return [String(row.id), { id: String(row.id), task: String(row.task), at: Date.parse(String(row.at)), by, purpose,
      authorTask: row.author_task === null ? null : String(row.author_task),
      resultRun: row.result_run === null ? null : String(row.result_run),
      firstLine: firstLine(String(row.body)), answers: row.answers === null ? null : String(row.answers) }];
  }));
}

/** The commands a Run's manager stopped at the time limit, from the Run's protocol events. */
function stoppedCommands(folder: string): TraceRun['stopped'] {
  const result: { at: number; seconds: number; signal: string }[] = [];
  let attempts: string[];
  try { attempts = readdirSync(join(folder, 'protocol')); } catch { return result; }
  for (const attempt of attempts) {
    const events = join(folder, 'protocol', attempt, 'events');
    let names: string[];
    try { names = readdirSync(events); } catch { continue; }
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const text = readFileSync(join(events, name), 'utf8');
      if (!text.includes('"command_stopped"')) continue;
      const event = JSON.parse(text) as { type: string; occurredAt: string; payload: { seconds: number; signal: string } };
      if (event.type === 'command_stopped') result.push({ at: Date.parse(event.occurredAt), seconds: event.payload.seconds, signal: event.payload.signal });
    }
  }
  return result.sort((a, b) => a.at - b.at);
}

type TraceStepRead = { steps: TraceStep[] | null; stepRecords?: TraceStep[]; missing: TraceRun['stepsMissing']; tests: TestObservation[] };
type TraceEvidence = TraceStepRead & { summary: ReturnType<typeof readRunSummaryFacts>['summary'] };
const endedSteps = new Kept<string, { version: string; value: TraceEvidence }>(2048);
const fileVersion = (stat: Stats | undefined) => stat ? `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}` : '';

/** A Run's step and summary files can settle independently of its database record. */
export function traceFiles(root: string, id: string) {
  const folder = runFolder(root, id);
  const stat = (file: string) => statSync(join(folder, file), { throwIfNoEntry: false });
  const journal = stat(RUN_FILES.steps), hasTimes = journal !== undefined || existsSync(join(folder, RUN_FILES.conditions));
  return { folder, hasTimes, version: [hasTimes, fileVersion(journal), fileVersion(stat(RUN_FILES.stdout)),
    fileVersion(stat(RUN_FILES.tally))].join('\0') };
}

async function traceSteps(root: string, run: RunRecord, canReadStepEvidence: boolean, usageEvidence: boolean, hasTimes: boolean): Promise<TraceStepRead> {
  if (run.started_at === null || run.state === 'joined') return { steps: [], missing: null, tests: [] };
  if (!hasTimes && !canReadStepEvidence && !usageEvidence) return { steps: null, missing: 'missing-step-times', tests: [] };

  const index = hasTimes ? await runStepIndexOf(root, run) : await readSummaryStepIndex(root, run);
  if (!index) return { steps: null, missing: 'provider-unsupported', tests: [] };
  const tests = canReadStepEvidence ? testObservations(summaryObservations(index)) : [];
  const steps: TraceStep[] = [];
  for (const { entry: step, evidence } of index.observations()) {
    steps.push({ n: step.n, id: step.id, tool: step.tool, kind: step.kind, line: step.text,
      fingerprint: step.fingerprint && `${step.fingerprint.line}\0${step.fingerprint.bodyDigest ?? ''}`,
      from: step.startedAt === null ? null : Date.parse(step.startedAt), to: step.endedAt === null ? null : Date.parse(step.endedAt),
      state: step.state, source: step.startSource, inside: step.parentId, subagentSteps: step.subagentSteps,
      output: step.output?.whole ? step.output.digest : null, outputChars: step.output?.chars ?? evidence?.chars ?? 0, more: step.more });
  }
  const missing = hasTimes && timedSteps(steps) ? null : 'missing-step-times';
  return { steps: missing === null ? steps : null, stepRecords: steps, missing, tests };
}

/** Both analyses use the same recorded step times. The journal and tally can settle after the Run ends. */
async function traceEvidence(root: string, run: RunRecord, tallySince: number | null, hasCallSteps: boolean,
  files: ReturnType<typeof traceFiles> | undefined): Promise<TraceEvidence> {
  const { folder, hasTimes, version: disk } = files ?? traceFiles(root, run.id);
  const keep = files === undefined && run.ended_at !== null;
  const version = keep ? JSON.stringify([run.state, run.launch.adapter, run.cwd, run.started_at, run.ended_at, run.pids.agent,
    tallySince, hasCallSteps, disk]) : '';
  const cached = keep ? endedSteps.get(folder) : undefined;
  if (cached?.version === version) return cached.value;
  const { summary, canReadStepEvidence } = readRunSummaryFacts(root, run, tallySince);
  const value = { ...await traceSteps(root, run, canReadStepEvidence, hasCallSteps, hasTimes), summary };
  if (keep) endedSteps.set(folder, { version, value });
  return value;
}

export async function traceRun(root: string, record: RunRecord, tallySince: number | null, now: number, usage: TraceRun['usage'],
  files?: ReturnType<typeof traceFiles>): Promise<TraceRun> {
  const values = record.launch.values as Record<string, unknown>, text = (key: string) => typeof values[key] === 'string' ? values[key] as string : null;
  const time = (value: string | null) => value === null ? null : Date.parse(value);
  const hasCallSteps = usage?.evidence?.observations.some(row => row.scope === 'run' && row.final && row.stepIds.length > 0) ?? false;
  const { steps, stepRecords, missing, tests, summary } = await traceEvidence(root, record, tallySince, hasCallSteps, files);
  const folder = files ? { conditions: null, stopped: [] } : folderFacts(root, record, runFolder(root, record.id));
  return { id: record.id, task: record.task, placement: record.placementId, role: record.role === 'owner' ? 'owner' : 'member',
    agent: record.agent, model: text('model'), effort: text('effort'), state: record.state, reason: record.reason,
    request: record.requestId, supersededBy: record.supersededBy ?? null,
    created: Date.parse(record.created_at), started: time(record.started_at), ended: time(record.ended_at),
    compactions: (record.compactions ?? []).map(({ at, windowTokens: _window, ...kept }) => ({ ...kept, at: Date.parse(at) })),
    summary: { ...summary, tests },
    steps, stepRecords, workSpan: recordedWorkSpan(record, now), stepsMissing: missing, usage, ...folder };
}
/**
 * What an ended Run's folder says of how it was launched and which commands were stopped, read once: the Run's manager
 * writes both before the Run gets `ended_at` (as endedSteps assumes). About 2,000 Runs (a large task family) at a few
 * KB each; a larger family reads its folders again.
 */
const endedFolders = new Kept<string, Pick<TraceRun, 'conditions' | 'stopped'>>(2048);
function folderFacts(root: string, record: RunRecord, folder: string): Pick<TraceRun, 'conditions' | 'stopped'> {
  const key = `${root}\0${record.id}`, keep = record.ended_at !== null;
  const cached = keep ? endedFolders.get(key) : undefined;
  if (cached) return cached;
  const facts = { conditions: readConditions(folder), stopped: stoppedCommands(folder) };
  if (keep) endedFolders.set(key, facts);
  return facts;
}

/**
 * The version of the records read: what the task's history, its Runs and their steps hold now. Two reads of one version
 * with the same inputs give the same answer; a page cursor holds to one version.
 */
function versionOf(tasks: readonly TraceTask[], runs: readonly TraceRun[], answerRuns: ReadonlyMap<string, string>) {
  const hash = createHash('sha256');
  for (const task of tasks) hash.update(`${task.id}:${task.log.length}:${task.log.at(-1)?.id ?? ''}\n`);
  for (const task of tasks) for (const fact of decisionsOf(task.log)) hash.update(fact.id);
  if (answerRuns.size) hash.update(JSON.stringify([...answerRuns]));
  for (const run of runs) {
    hash.update(`${run.id}:${run.state}:${run.ended ?? ''}:${run.stepsMissing ?? ''}:${run.compactions.length}:${run.stopped.length}:${run.conditions ? 1 : 0}\n`);
    hash.update(JSON.stringify(run.summary));
    // Every step's times and state: one step ending while another runs is a new version too.
    for (const step of run.steps ?? []) hash.update(`${step.n}:${step.from ?? ''}:${step.to ?? ''}:${step.state}\n`);
  }
  return hash.digest('base64url').slice(0, 12);
}

function runsAfterAnswers(root: string, db: DatabaseSync, logs: Iterable<readonly TaskLog[]>, runs: readonly RunRecord[]) {
  const answers = [...logs].flatMap(log => [...resultAnswers(log).values()].filter(({ entry }) => needsCause(decisionAt(entry)?.taken.code)));
  if (!answers.length) return new Map<string, string>();
  const store = new RunStore(root, { busyTimeoutMs: 10_000 }, true, db);
  try {
    const notices = answerNotices(answers, ids => store.getReturns(ids));
    const receipts = answerReceipts(runs, id => notices.get(id));
    return new Map(answers.flatMap(answer => {
      const run = receipts.received(answer);
      return run ? [[answer.entry.id, run.id] as const] : [];
    }));
  } finally { store.close(); }
}

/**
 * Every record of the task and every task under it, at one read point of the control database: the breakdown, the
 * waits and the findings read them all; `scope` only chooses what a trace or an instant lists.
 */
export async function readTimelineRecords(root: string, task: string, scope: AnalysisTraceScope, activity: readonly Activity[] = [],
  now = Date.now()): Promise<TraceRecords> {
  const store = new ControlStore(root, { busyTimeoutMs: 10_000 }, true);
  let family: TaskRow[], logs: Map<string, TaskLog[]>, runs: RunRecord[], requests: Map<string, TraceRequest>, valueChanges: Map<string, TraceValueChange>,
    refs: ReturnType<typeof deliverableRefs>, answerRuns: Map<string, string>, checklists: Map<string, ChecklistEvent[]>,
    reviews: Map<string, ReviewItem[]>, usage: Map<string, NonNullable<TraceRun['usage']>>;
  try {
    ({ family, logs, runs, requests, valueChanges, refs, answerRuns, checklists, reviews, usage } = store.read(db => {
      const family = familyOf(db, task), ids = family.map(row => row.id);
      const valueChanges = new Map<string, TraceValueChange>(), catalog = readFieldCatalog(db);
      for (const change of readValueChanges(db, { tasks: family.map(row => row.internal) })) {
        const update = valueChanges.get(change.changeLog) ?? { fields: [], direction: false };
        update.fields.push(change.id);
        const definition = catalog.get(change.id);
        update.direction ||= definition !== undefined && directionChanged(definition, change.before, change.after);
        valueChanges.set(change.changeLog, update);
      }
      const internal = family.map(row => row.internal), logs = taskLogs(db, root, internal);
      const runs = db.prepare('SELECT record FROM runs WHERE task_id IN (SELECT value FROM json_each(?)) ORDER BY id')
        .all(JSON.stringify(ids)).map(row => JSON.parse(String(row.record)) as RunRecord);
      const runStore = new RunStore(root, { busyTimeoutMs: 10_000 }, true, db);
      let usage: Map<string, NonNullable<TraceRun['usage']>>;
      try { usage = new Map(runs.map(record => [record.id, runUsageOf(runStore, record)])); } finally { runStore.close(); }
      return { family, valueChanges, refs: deliverableRefs(db, internal), logs, requests: requestsOf(db, ids), runs,
        answerRuns: runsAfterAnswers(root, db, logs.values(), runs), usage, reviews: reviewItems(db, runs),
        checklists: new Map(family.map(row => [row.id, eventsOf(db, row.internal)])) };
    }));
  } finally { store.close(); }
  const tasks: TraceTask[] = family.map(row => ({ id: row.id, parent: row.parent, title: row.title, created: Date.parse(row.created),
    log: logs.get(row.internal) ?? [] }));
  const traced: TraceRun[] = [];
  const since = readTallyScope(root);
  for (const record of runs) traced.push(await traceRun(root, record, since, now, usage.get(record.id)));
  const deliverables = joinDeliverables(root, refs.filter(ref => scope === 'subtree' || ref.task === task), tasks, traced);
  const deliveredFiles = new Map<string, Set<string>>();
  for (const item of deliverables) {
    if (item.match !== 'file') continue;
    const path = fileReference(root, item.task, item.ref);
    if (!path) continue;
    for (const run of item.runs) {
      const files = deliveredFiles.get(run) ?? new Set<string>();
      files.add(path);
      deliveredFiles.set(run, files);
    }
  }
  return { root: task, project: family[0]!.project, scope, tasks, runs: traced, requests, valueChanges, answerRuns, checklists, reviews,
    deliverables, deliveredFiles, rootState: family[0]!.state,
    activity, version: versionOf(tasks, traced, answerRuns), now };
}

/** The period read: as asked, else the task's whole period; resolved first, then checked. */
function windowOf(records: TraceRecords, input: { from?: string; to?: string }): Interval {
  const whole = wholePeriod(records);
  const window = { from: input.from ? Date.parse(input.from) : whole.from, to: input.to ? Date.parse(input.to) : whole.to };
  if (window.from >= window.to) throw new Problem(PROBLEM_CODE.invalidInput,
    `The period must end after it starts: it runs from ${iso(window.from)} to ${iso(window.to)}`);
  return window;
}
const headOf = (records: TraceRecords, timeZone: string | undefined) => ({ task: records.root, project: records.project,
  scope: records.scope, timeZone: timeZone ?? serverZone(), generatedAt: iso(records.now), version: records.version });

/** A page cursor: which reading (`selector`), of which version of the records, from where. */
function readCursor(cursor: string | undefined, selector: string, version: string, total: number, name: string) {
  if (!cursor) return 0;
  const match = /^([\w-]{12})\.([\w-]{12})\.(\d+)$/.exec(cursor);
  if (!match || match[1] !== selector || Number(match[3]) > total) throw new Problem(PROBLEM_CODE.invalidInput, `Use a cursor from the same ${name}`);
  if (match[2] !== version) throw new Problem(PROBLEM_CODE.invalidInput, `The records changed since that page: read ${name} again from its start`);
  return Number(match[3]);
}

const PAGE = 200;
/** `activity`: the user's actions on every task (AnalysisFacts.activity), which split the waits as the counts split them. */
export async function readTrace(root: string, input: AnalysisTraceInput, activity: readonly Activity[]): Promise<AnalysisTraceView> {
  const scope = input.scope ?? 'self', records = await readTimelineRecords(root, input.task, scope, activity), window = windowOf(records, input);
  const kinds = input.kinds && new Set<string>(input.kinds), only = input.lanes && new Set(input.lanes);
  const listed = (item: { kind: string; lane: string }) => (!kinds || kinds.has(item.kind)) && (!only || only.has(item.lane));
  // A span is listed when it overlaps the period; an instant (a mark) when it falls in it, either end included.
  const allSpans = spans(records).filter(span => listed(span) && Date.parse(span.from) < window.to &&
    (span.to === null || Date.parse(span.to) > window.from || Date.parse(span.from) === window.from));
  const allMarks = marks(records).filter(mark => listed(mark) && Date.parse(mark.at) >= window.from && Date.parse(mark.at) <= window.to);
  const items = [...allSpans.map(span => ({ at: span.from, id: span.id, span })), ...allMarks.map(mark => ({ at: mark.at, id: mark.id, mark }))]
    .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  // The period as asked, not as resolved: an open task's period ends now, and the next page is read later.
  const selector = createHash('sha256').update(JSON.stringify([input.task, scope, input.from ?? null, input.to ?? null, input.kinds ?? null,
    input.lanes ?? null])).digest('base64url').slice(0, 12);
  const offset = readCursor(input.cursor, selector, records.version, items.length, 'analysis trace');
  const end = offset + (input.limit ?? PAGE), page = items.slice(offset, end);
  const { time, waits, settled } = waited(records, window);
  const runs = records.runs.filter(run => run.started !== null && run.state !== 'joined');
  const lanesListed = lanes(records).filter(lane => !only || only.has(lane.id));
  return {
    head: { ...headOf(records, input.timeZone), from: iso(window.from), to: iso(window.to),
      settled: (!isOpen(records) || window.to < records.now) && settled },
    coverage: {
      steps: { known: runs.filter(run => run.steps !== null).map(run => run.id),
        unknown: analysisStepsMissingSchema.options.flatMap(reason => {
          const missing = runs.filter(run => run.stepsMissing === reason).map(run => run.id);
          return missing.length ? [{ reason, runs: missing }] : [];
        }) },
      conditions: { known: runs.filter(run => run.conditions).map(run => run.id), unknown: runs.filter(run => !run.conditions).map(run => run.id) },
      values: { recordedFrom: null },
      summaries: {
        known: runs.filter(run => run.summary.state === 'complete').map(run => run.id),
        partial: runs.filter(run => run.summary.state === 'partial').map(run => run.id),
        unknown: runs.filter(run => run.summary.state === 'pending' || run.summary.state === 'unsupported').map(run => run.id),
      },
    },
    lanes: lanesListed, deliverables: [...records.deliverables],
    spans: page.flatMap(item => 'span' in item ? [item.span] : []), marks: page.flatMap(item => 'mark' in item ? [item.mark] : []),
    breakdown: breakdown(records, window, segments(records, window)), work: workSplit(records, window), time, waits,
    total: items.length, cursor: end < items.length ? `${selector}.${records.version}.${end}` : null,
    url: sceneUrl(records.root, scope, input.from ? { at: input.from } : {}),
  };
}

const FINDINGS = 20;
/** What a finding's first record says, in one line: the step's command, the question's title, or the record's first line. */
function evidenceLine(records: TraceRecords, evidence: AnalysisEvidence): string | null {
  if ('run' in evidence) return records.runs.find(run => run.id === evidence.run)?.steps?.find(step => step.n === evidence.step)?.line ?? null;
  if ('question' in evidence) return records.tasks.find(task => task.id === evidence.task)?.log
    .find(entry => entry.id === evidence.question)?.title ?? null;
  return evidence.firstLine;
}
export async function readFindings(root: string, input: AnalysisFindingsInput): Promise<AnalysisFindingsView> {
  const scope = input.scope ?? 'self', records = await readTimelineRecords(root, input.task, scope), window = windowOf(records, {});
  const thresholds = thresholdsOf(input.threshold), chosen = input.rules ?? allRules;
  const stepless = !records.runs.some(run => run.steps !== null && run.started !== null && run.state !== 'joined');
  const found = findFindings(records, window, chosen, thresholds);
  const findings = found.slice(0, input.limit ?? FINDINGS).map(item => {
    const id = `${item.rule}:${item.anchor}`;
    return { id, rule: item.rule, at: iso(item.at), durationMs: item.durationMs, lane: item.lane, count: item.count,
      threshold: thresholds[item.rule], source: item.source, evidence: item.evidence, ...(item.taken && { taken: item.taken }), line: evidenceLine(records, item.evidence[0]!),
      url: sceneUrl(records.root, scope, { at: item.at, finding: id }) };
  });
  return {
    head: { ...headOf(records, input.timeZone), from: iso(window.from), to: iso(window.to) },
    rules: { set: 'experimental', used: chosen.map(rule => ({ rule, threshold: thresholds[rule] })),
      skipped: stepless ? chosen.filter(rule => STEP_RULES.has(rule)).map(rule => ({ rule, reason: 'no-step-times' as const })) : [] },
    findings, total: found.length, url: sceneUrl(records.root, scope),
  };
}

export async function readAt(root: string, input: AnalysisAtInput): Promise<AnalysisAtView> {
  const scope = input.scope ?? 'self', at = Date.parse(input.at);
  const records = await readTimelineRecords(root, input.task, scope);
  // Which part of the wall time the instant is in, as the trace's breakdown gives it (none outside the task's period).
  const found = segments(records, wholePeriod(records)).find(each => each.from <= at && at < each.to)?.key ?? null;
  const part = found === 'answer-user' || found === 'answer-task' ? 'waiting-answer' as const : found;
  // The task's values as they were then, from the versions each write keeps of what it replaced.
  const store = new ControlStore(root, { busyTimeoutMs: 10_000 }, true);
  let then: ReturnType<typeof readValuesAt>;
  try { then = store.read(db => readValuesAt(db, input.task, iso(at))); }
  finally { store.close(); }
  return { head: { ...headOf(records, input.timeZone), at: iso(at) }, part, ...situationAt(records, at),
    values: then.values, valuesReason: then.reason ?? null, url: sceneUrl(records.root, scope, { at }) };
}

/** Ended Runs that kept no conditions (from before they were kept): they never will, so their folders are not read again. */
const noConditions = new Set<string>();
type DatedRun = ChangeRun & { day: string };
type ChangesMade = { runs: DatedRun[]; events: ReturnType<typeof scopeChangeEvents<DatedRun>> };
/**
 * Each launch as the changes read it, kept while the facts keep the same launch (a Run's launch is made again when its
 * record changes) and it falls on the same day. A Run's conditions are written once, before its agent starts, so only a
 * Run still running without them is read again.
 */
const dated = new WeakMap<FactLaunch, DatedRun>();
/**
 * The change events of one scope's launches, made once per reading of the facts (the launches given are kept with
 * those facts, `ScopedAnalysis.datedLaunches`): later pages and other periods of the same facts read them again. A
 * new reading whose launches are all the ones the last reading of the scope made the events from (the facts moved
 * elsewhere: a task's history, a value) takes those events as they are. The events come from the launches alone, so
 * the scope they are kept under only decides how often they are found again, never which events are given.
 */
const made = new WeakMap<object, Promise<ChangesMade>>();
const lastMade = new Kept<string, ChangesMade>(8);
async function makeChanges(root: string, scope: string, launches: readonly { day: string; run: FactLaunch }[], slices: Slices): Promise<ChangesMade> {
  const runs: DatedRun[] = [];
  for (const { day, run } of launches) {
    let each = dated.get(run);
    if (each?.day !== day || !each.conditions && run.live) {
      const key = `${root}\0${run.id}`;
      const conditions = noConditions.has(key) ? null : readConditions(runFolder(root, run.id));
      if (!conditions && !run.live) noConditions.add(key);
      dated.set(run, each = { id: run.id, task: run.task, agent: run.agent, model: run.model, effort: run.effort, started: run.started, conditions, day });
    }
    runs.push(each);
    if (slices.due) await slices.pause();
  }
  const last = lastMade.get(scope);
  const result = last && last.runs.length === runs.length && last.runs.every((run, at) => run === runs[at]) ? last
    : { runs, events: scopeChangeEvents(runs) };
  lastMade.set(scope, result);
  return result;
}

const CHANGES = 100;
/**
 * analysis changes: each Run of the scope that ran under a condition its agent had not run under before (a version, a
 * skill, an instruction file; these need the Runs' condition records), dated on the period's days. Every earlier Run
 * of the scope is read too, so the first Run of the period compares with the last before it.
 */
export async function readChanges(root: string, head: AnalysisHead, launches: readonly { day: string; run: FactLaunch }[],
  input: AnalysisChangesInput, slices: Slices): Promise<AnalysisChangesView> {
  let making = made.get(launches);
  if (!making) {
    made.set(launches, making = makeChanges(root, JSON.stringify([root, head.project, head.timeZone]), launches, slices));
    making.catch(() => made.delete(launches));
  }
  const { runs, events: all } = await making;
  const inPeriod = (day: string) => inDays(day, head.period), events = all.filter(({ run }) => inPeriod(run.day));
  const selector = createHash('sha256').update(JSON.stringify([head.project, head.timeZone, head.period])).digest('base64url').slice(0, 12);
  let offset = 0;
  if (input.cursor) {
    const match = /^([\w-]{12})\.(\d+)$/.exec(input.cursor);
    if (!match || match[1] !== selector || Number(match[2]) > events.length) throw new Problem(PROBLEM_CODE.invalidInput, 'Use a cursor from the same analysis changes');
    offset = Number(match[2]);
  }
  const end = offset + (input.limit ?? CHANGES), period = runs.filter(run => inPeriod(run.day));
  return {
    head, runs: { launched: period.length, recorded: period.filter(run => run.conditions).length },
    changes: events.slice(offset, end).map(({ run, changes }) => ({ id: `change:${run.id}`, at: iso(run.started!), run: run.id,
      task: run.task, agent: run.agent, changes })),
    total: events.length, cursor: end < events.length ? `${selector}.${end}` : null,
  };
}
