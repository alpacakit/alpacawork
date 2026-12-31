import { launchModelAndEffort } from '@alpacawork/contract/agent-adapters';
import { questionApplicable, questionSnapshot } from '../control/question-rules.js';

import { answerPicks, type DeliverableOverviewTurn, type FiguresVersions, type ReadRunRecord, reviewClosure, PARENT_VISIBLE_EVENTS, compareHistoryEvents, currentReview, eventOf, historyCount, historyCursor, renderContext, type TaskValues } from '@alpacawork/contract';
import type { DeliverableTurnInput } from '../entries.js';
import { HISTORY_WINDOW_MAX, HISTORY_WINDOW_SIZE, historyWindowRequestSchema, viewReportLog, CONVERSATION_LIST_LIMIT, type HistoryWindowRequest, type TaskHistoryWindowDTO, type TaskProjectedViewDTO, type ControlIndexDTO, type ControlRunDTO, type ControlTreeDTO, type HistoryCrewDTO, type LiveTurnStartDTO, type LiveWorkingTurnDTO, type PlacementDTO, type TaskHistoryDTO, type TaskPageRowDTO, type TaskRowDTO, type TaskViewDTO } from '@alpacawork/contract/control';
import { carrierOf, isRunEnded, isRunMoving, compactionCut, recordedConversationChanges, runIdOf } from '@alpacawork/contract/run';
import { runErrorCause } from '../runs/error-cause.js';
import { PROBLEM_CODE, Problem } from '@alpacawork/core';
import { closureOf, openQuestions, questionsOf, type TaskActor } from '@alpacawork/raw';
import { isDeepStrictEqual } from 'node:util';
import { errorRunReason, historyRunKind, historyRunReason } from './row-facts.js';
import { controlTaskView } from '../control/task-dto.js';
import { PROJECT_VALUES } from '../control/task-values-store.js';
import { historyBundle, type HistoryBundle } from './workspace-records.js';
import { runPresentationParts } from './projection-contract.js';
import type { PublishedFrame, RecordsReader, TaskBundle } from './projection-contract.js';
import { observeRecords, readsUnchanged, type ObservedRead, type ReadLog } from './observed-reads.js';
import { replyOf, taskViewRun } from './screen-derive.js';
import { viewedRow } from './index-rows.js';
import { nameConversationReports, recordedRequests, recordedRun } from './projected-records.js';
import { historyTurnBoundaries } from './history-turn-boundaries.js';
import { turnCauseSteps, turnRunChangeSteps, type TurnCauses } from './history-turn-causes.js';
import { advanceTurnRuns, turnRecordSteps, type HistoryTurnRecords } from './history-turn-records.js';
import { rememberRequestRun, requestRecipient } from './history-request-run.js';
import { runStatsVersionSteps } from './history-run-stats.js';
import { isLiveTurnJobRun, isWorkingTurnJobRun, liveTurnWork, readTurnWork, turnInputs, turnSummary } from './history-turn-work.js';
import { finishRecords, finishRecordsAsync, type RecordWork } from './record-work.js';
import type { RunTallyCache } from './history-turn-tallies.js';
import { requestHeading, TURN_INDEX_PAGE_SIZE, TURNS_READ_MAX, type TaskTurnIndex, type TaskTurns, type TurnHead, type TurnWork } from '@alpacawork/contract';
import { checklistVersion } from '../control/checklist-events.js';

/** Keep each head and its live executions. */
export function currentPlacementRunIds(placements: readonly PlacementDTO[], runs: readonly ControlRunDTO[]): Set<string | null> {
  const ids = new Set(placements.map(placement => placement.headRunId));
  const placementIds = new Set(placements.map(placement => placement.id));
  const latestMoving = new Map<string, ControlRunDTO>();
  const running = new Set<string>();
  for (const run of runs) {
    if (!placementIds.has(run.placementId) || !isRunMoving(run.state)) continue;
    if (run.state === 'running') { ids.add(run.id); running.add(run.id); }
    const prior = latestMoving.get(run.placementId);
    if (!prior || run.createdAt.localeCompare(prior.createdAt) > 0) latestMoving.set(run.placementId, run);
  }
  for (const run of latestMoving.values()) { ids.add(run.id); running.add(run.id); }
  if (running.size) for (const run of runs) if (run.supersededBy && running.has(run.supersededBy)) ids.add(run.id);
  return ids;
}

export type HomeRowDTO = ControlIndexDTO['home'][number];

export type ChildCounts = ControlIndexDTO['counts']['children'][string];

export type HistoryEvent = TaskHistoryDTO['events'][number];

/** Event sources captured for one Task and its referenced ends. */
type HistoryPlacement = Pick<PlacementDTO, 'id' | 'taskId' | 'profileKey' | 'responsible' | 'startedAt' | 'endedAt'>;
type HistoryTask = ReturnType<typeof controlTaskView>;
type HistoryTree = Pick<ControlTreeDTO, 'runs' | 'requests' | 'dialogues' | 'historyFacts'> & {
  tasks: readonly HistoryTask[];
  placements: readonly HistoryPlacement[];
};

function prepareHistory(tree: HistoryTree, questions: ReadonlyMap<string, TaskViewDTO['userQuestions']>) {
  const placements = new Map(tree.placements.map(placement => [placement.id, placement]));
  const allRuns = new Map(tree.runs.map(run => [run.id, run]));
  const firstByRequest = new Map<string, ControlRunDTO>();
  const logs = new Map(tree.tasks.flatMap(task => task.log.map(entry => [entry.id, { taskId: task.id, entry }] as const)));
  const runsByTask = new Map<string, Map<string, ControlRunDTO>>();
  for (const run of tree.runs) {
    if (run.requestId) rememberRequestRun(firstByRequest, run.requestId, run);
    const group = runsByTask.get(run.taskId) ?? new Map();
    group.set(run.id, run); runsByTask.set(run.taskId, group);
  }
  const requestsByTask = new Map<string, ControlTreeDTO['requests']>();
  for (const request of tree.requests) {
    const group = requestsByTask.get(request.taskId) ?? [];
    group.push(request); requestsByTask.set(request.taskId, group);
  }
  const dialoguesByTask = new Map<string, ControlTreeDTO['dialogues']>();
  for (const dialogue of tree.dialogues) {
    const group = dialoguesByTask.get(dialogue.taskId) ?? [];
    group.push(dialogue); dialoguesByTask.set(dialogue.taskId, group);
  }
  const userQuestions = new Set([...questions.values()].flatMap(branch => branch?.map(question => question.id) ?? []));
  const actualRun = (run: ControlRunDTO): ControlRunDTO =>
    carrierOf(run, key => allRuns.get(key)) ?? run;
  const consumers = new Map<string, Map<string, Set<string>>>();
  /**
   * An answer names its most recent recorded recipient as soon as it was received. Other records name the Run
   * that consumed them.
   */
  const receivedBy = new Map<string, ControlRunDTO>();
  const causesByRun = new Map<string, Map<string, NonNullable<HistoryEvent['causes']>[number]>>();
  for (const delivery of tree.historyFacts.deliveries) {
    const receiving = firstByRequest.get(delivery.requestId);
    if (!receiving) continue;
    const run = actualRun(receiving).id;
    if (delivery.outcome === 'answer' ? delivery.received : delivery.consumed && !receivedBy.has(delivery.logId)) {
      receivedBy.set(delivery.logId, actualRun(receiving));
    }
    const task = consumers.get(delivery.toTaskId) ?? new Map<string, Set<string>>();
    const group = task.get(delivery.logId) ?? new Set<string>();
    group.add(run); task.set(delivery.logId, group); consumers.set(delivery.toTaskId, task);
    const log = logs.get(delivery.logId);
    if (!log) continue;
    const causes = causesByRun.get(run) ?? new Map();
    causes.set(delivery.logId, { taskId: log.taskId, id: delivery.logId, kind: delivery.outcome, title: log.entry.title ?? '', at: log.entry.at });
    causesByRun.set(run, causes);
  }
  /** A Request's recipient as it was when the Request created its Run, else its placement's role. */
  const requestRole = (request: ControlTreeDTO['requests'][number]) => request.recipientRole === 'owner' ? 'owner'
    : request.recipientRole === 'worker' ? 'member' : tree.historyFacts.placementRoles[request.placementId];
  const firstRun = (request: ControlTreeDTO['requests'][number]) =>
    firstByRequest.get(request.id) ?? (request.runId ? allRuns.get(request.runId) : undefined);
  return { tree, placements, allRuns, runsByTask, requestsByTask, dialoguesByTask, userQuestions, actualRun, consumers, receivedBy, causesByRun,
    requestRole, firstRun };
}

/**
 * A Task's records as its history's events, one each and none made up: its log entries that are events (eventOf; a
 * question says whether it is still open), its Requests (not a wake carrying returns: what it carries are their own
 * records' events), its Runs in trouble or whose accepted scope was invalidated, and its dialogues with the coordinator.
 * A failure is one row: a Run in trouble is its own, and the Task's entry into error that no Run in trouble explains (no report, a person's stop) is that
 * entry's, with the reason. A child's are only those its parent sees.
 */
function* recordEventSteps(context: ReturnType<typeof prepareHistory>, task: HistoryTask, fromChild: boolean,
  viewId = fromChild ? task.parentId ?? task.id : task.id, withRequests = false, viewWords: ReadonlySet<string> = new Set()): RecordWork<HistoryEvent[]> {
  const { tree, placements, allRuns, actualRun, receivedBy, causesByRun } = context;
  const choices = (run: ControlRunDTO | undefined) => run ? { modelId: run.modelId, effort: run.effort } : {};
  const roleOf = (run: ControlRunDTO) => tree.historyFacts.runRoles[run.id] ?? tree.historyFacts.placementRoles[run.placementId] ?? 'owner';
  const profileOf = (placement: HistoryPlacement, run: ControlRunDTO | undefined) => run?.agent ?? placement.profileKey;
  /** The Coordinator Run that took a screen message, as a record's Coordinator end. */
  const coordinatorOf = (message: string | null | undefined) => {
    const run = message ? tree.historyFacts.coordinatorRuns[message] : undefined;
    return run ? { coordinator: { profileKey: run.agent, modelId: run.modelId, effort: run.effort } } : {};
  };
  // A question is answered by the record that keeps its answer, a stop or a withdrawal that carried it out among them.
  const questionStates = new Map(questionsOf(task.log).map(q => [q.asked.id, q.closing?.answerParts ? 'answered' as const : closureOf(q)?.kind ?? null]));
  const open = new Set(openQuestions(task.log).map(asked => asked.id));
  const runs = context.runsByTask.get(task.id) ?? new Map<string, ControlRunDTO>();
  const consumers = context.consumers.get(viewId);
  const authorOf = (actor: TaskActor | null, runId?: string): NonNullable<HistoryEvent['author']> => {
    if (actor?.kind === 'human' || actor?.kind === 'main') return { kind: actor.kind };
    if (actor?.kind === 'automation') return actor;
    const placement = actor?.kind === 'placement' ? placements.get(actor.placementId) : undefined;
    if (!placement) return { kind: 'unknown' };
    const run = runId ? allRuns.get(runId) : undefined;
    const own = run?.placementId === placement.id ? run : undefined;
    const agent = { profileKey: profileOf(placement, own), ...choices(own) };
    if (placement.taskId !== task.id) return { kind: 'parent', taskId: placement.taskId, ...agent };
    const role = (runId && tree.historyFacts.runRoles[runId]) || tree.historyFacts.placementRoles[placement.id];
    return role ? { kind: role, ...agent } : { kind: 'unknown' };
  };
  const events: HistoryEvent[] = [];
  const picked = (picks: HistoryEvent['picks']) => picks ? { picks } : {};
  const event = (id: string, kind: HistoryEvent['kind'], at: string, title: string, summary: string,
    state: HistoryEvent['state'] = null, actor: TaskActor | null = null, runId?: string): HistoryEvent => {
    const consumedBy = [...consumers?.get(id) ?? []];
    const received = receivedBy.get(id);
    const writing = runId ? allRuns.get(runId) : undefined;
    // Include deliveries fed through joined Runs as well as the Run's initial request.
    const causes = fromChild && writing ? [...causesByRun.get(actualRun(writing).id)?.values() ?? []]
      .sort((a, b) => a.at.localeCompare(b.at)) : [];
    return { id, kind, taskId: task.id, fromChild, at, ...(kind === 'question' ? { open: open.has(id), ...(questionStates.get(id) ? { closure: questionStates.get(id)! } : {}), userQuestion: context.userQuestions.has(id) } : {}), state,
      by: actor === null || actor.kind === 'placement' ? null : actor.kind, ...(actor ? { author: authorOf(actor, runId) } : {}), title, summary,
      ...(actor && actor.kind !== 'placement' && 'message' in actor && actor.message ? { message: actor.message } : {}),
      ...(actor?.kind === 'main' ? { quote: actor.quote, ...coordinatorOf(actor.message) } : {}),
      ...(received ? { recipient: { role: roleOf(received), profileKey: received.agent, ...choices(received),
        ...(kind === 'answer' && !fromChild ? { runId: received.id } : {}) } }
        : kind === 'answer' ? { recipient: null } : {}),
      ...(runId ? { runId } : {}), ...(fromChild && consumedBy.length ? { consumedBy } : {}), ...(fromChild && causes.length ? { causes } : {}) };
  };
  const asked = new Map(task.log.flatMap(entry => entry.kind === 'asked' ? [[entry.id, entry] as const] : []));
  for (const entry of task.log) {
    yield;
    const dependencies = entry.kind === 'dependencies_changed' ? entry.dependencies : undefined;
    const kind = dependencies ? 'changed' : eventOf(entry);
    if (kind === 'error') {
      const run = entry.runId === undefined ? undefined : runs.get(entry.runId);
      if (!historyRunKind(run)) events.push(event(entry.id, kind, entry.at, errorRunReason(run), '', entry.toState, entry.actor, entry.runId));
    } else if (kind) events.push({ ...event(entry.id, kind, entry.at, entry.title ?? '', entry.description ?? '', entry.toState,
      entry.actor, entry.kind === 'review_approved' ? undefined : entry.runId),
      ...(dependencies ? { dependencies } : {}),
      ...(kind === 'review' ? reviewClosure(task.log, entry.id) : {}),
      ...(entry.kind === 'asked' ? { askedTo: entry.askedTo ?? 'user' } : {}),
      ...(entry.kind === 'answered' || entry.answerParts ? { answers: entry.questionId } : {}),
      ...(entry.kind === 'answered' ? { ...(tree.historyFacts.answerTexts[entry.id] !== undefined ? { answerText: tree.historyFacts.answerTexts[entry.id] } : {}),
        ...picked(answerPicks(entry, entry.questionId ? asked.get(entry.questionId) : undefined)) } : {}) });
  }
  const references = new Map(task.log.filter(entry => entry.kind === 'request_accepted' || entry.kind === 'review_sent_back')
    .map(entry => [entry.id, entry]));
  for (const request of context.requestsByTask.get(task.id) ?? []) {
    yield;
    // Wakes appear with their returns. Usage-limit continuations get their own labeled history row.
    if (request.purpose === 'return_continuation') continue;
    const record = references.get(request.id);
    const recipient = placements.get(request.placementId);
    const accepted = context.firstRun(request);
    // The request row shows the original recipient. The handoff row shows the replacement.
    const receiving = requestRecipient(accepted, id => allRuns.get(id));
    const role = context.requestRole(request);
    events.push({ ...event(request.id, 'request', request.submittedAt, requestHeading(request.body).words, request.body, null,
      request.author),
      author: authorOf(request.author, accepted?.caller?.run),
      ...(record?.answers ? { answers: record.answers } : {}), ...(request.purpose === 'resume_continuation' ? { autoResumed: true } : {}),
      ...(recipient && role ? { recipient: { role, profileKey: profileOf(recipient, receiving), ...choices(receiving) } } : {}), ...(record?.title ? { note: { title: record.title, description: record.description } } : {}) });
  }
  /** A Run's row is written by its Task's responsible or member, by what it ran with. */
  const ranHere = (run: ControlRunDTO) => {
    const placement = placements.get(run.placementId);
    return placement?.taskId === task.id ? { author: { kind: roleOf(run), profileKey: profileOf(placement, run), ...choices(run) } } : {};
  };
  for (const run of runs.values()) {
    yield;
    // Reading why accepted work ended is independent of whether it is a business error needing intervention.
    const kind = historyRunKind(run);
    // The Run that stopped is the row's writer.
    const successor = run.supersededBy ? allRuns.get(run.supersededBy) : undefined;
    if (kind) events.push({ ...event(run.id, kind, run.endedAt ?? run.startedAt ?? run.createdAt, historyRunReason(run), ''),
      ...(kind === 'error' && run.errorCause ? { cause: run.errorCause.cause } : {}),
      ...(successor ? { carriedOn: true, recipient: { role: roleOf(successor), profileKey: successor.agent, ...choices(successor) } } : {}),
      ...ranHere(run) });
  }
  for (const dialogue of context.dialoguesByTask.get(task.id) ?? []) {
    yield;
    events.push({ ...event(dialogue.messageId, 'dialogue', dialogue.at, dialogue.words, dialogue.answer ?? ''), author: { kind: 'human' }, ...coordinatorOf(dialogue.messageId),
      ...(dialogue.answerFiles ? { answerFiles: dialogue.answerFiles } : {}) });
  }
  // What was asked of a child is told by its parent's turn (its work), not by the child's record.
  // A project has no turns whose work says what was asked of the Tasks under it, so its History shows those requests;
  // a Task's instructions to its own members are its work, read in its own History. What the Coordinator passed on to a
  // child of words you said on the viewing Task is shown with those words, as what was passed on to the viewing Task is.
  const passesOnViewWords = (item: HistoryEvent) => item.kind === 'request' && !!item.message && viewWords.has(item.message);
  if (!fromChild) return events;
  const repliedTo = new Set(events.flatMap(item => item.answers && (item.kind === 'answer' || item.kind === 'request') ? [item.answers] : []));
  return events.filter(item => passesOnViewWords(item) || withRequests && item.kind === 'request' && item.recipient?.role !== 'member' ||
    PARENT_VISIBLE_EVENTS.has(item.kind) && item.kind !== 'review' &&
    (item.kind !== 'question' || item.askedTo !== 'user' || repliedTo.has(item.id)));
}

/** These questions of a Task, oldest first, each with what it asks as its record fixed it. */
function questionViews(task: HistoryTask, selected: ReturnType<typeof questionsOf>, tasks: ReturnType<typeof questionSnapshot>): NonNullable<TaskViewDTO['questions']> {
  return selected.map(question => {
    const asked = question.asked;
    return { id: asked.id, taskId: task.id, destination: asked.askedTo === null ? { kind: 'user' } : { kind: 'task', taskId: asked.askedTo }, applicable: questionApplicable(task.id, asked, tasks),
      title: asked.title ?? '', summary: asked.description ?? '', askedAt: asked.at, state: closureOf(question)?.kind ?? 'open',
      ...(question.closing ? { closedAt: question.closing.at } : {}), decide: asked.decide,
      ...(question.closing?.answerParts ? { answer: question.closing.answerParts.items } : {}) };
  });
}

/**
 * Who stood at each named Task over a History page's time: its placements, and their Runs from the last one
 * begun before the page's oldest event to the first one begun after its newest, so every end of a row on the page can
 * say its agent without the reader holding finished Tasks.
 */
const crewRuns = new WeakMap<TaskBundle['runs'], ReadonlyMap<string, readonly HistoryCrewDTO['runs'][number][]>>();
function historyCrewIndex(bundle: Pick<HistoryBundle, 'placements' | 'runs'>) {
  let index = crewRuns.get(bundle.runs);
  if (!index) {
    const byPlacement = new Map<string, HistoryCrewDTO['runs']>();
    for (const run of bundle.runs) {
      let list = byPlacement.get(run.placementId);
      if (!list) { list = []; byPlacement.set(run.placementId, list); }
      list.push({ id: run.id, placementId: run.placementId, agent: run.agent, ...launchModelAndEffort(run.launch), at: run.started_at ?? run.created_at });
    }
    for (const list of byPlacement.values()) list.sort((a, b) => a.at.localeCompare(b.at));
    index = byPlacement;
    crewRuns.set(bundle.runs, index);
  }
  return {
    placements: bundle.placements.map(placement => ({ id: placement.id, profileKey: placement.profileKey,
      responsible: placement.active && placement.responsible, startedAt: placement.startedAt, endedAt: placement.endedAt })),
    runs: index,
  };
}
function historyCrew(index: ReturnType<typeof historyCrewIndex>, oldest: string, newest: string): HistoryCrewDTO {
  const crew: HistoryCrewDTO = { placements: index.placements, runs: [] };
  for (const placement of index.placements) {
    const runs = index.runs.get(placement.id);
    if (!runs?.length) continue;
    const bound = (at: string, include: boolean) => {
      let low = 0, high = runs.length;
      while (low < high) {
        const mid = (low + high) >>> 1, time = runs[mid]!.at;
        if (time < at || include && time === at) low = mid + 1;
        else high = mid;
      }
      return low;
    };
    crew.runs.push(...runs.slice(Math.max(0, bound(oldest, false) - 1), bound(newest, true) + 1));
  }
  return crew;
}

export function pageRow(state: { children: Readonly<Record<string, ChildCounts>> }, row: TaskRowDTO, moved: ReadonlyMap<string, number>): TaskPageRowDTO {
  const { stateLog, ball, question, createdByMessage, ...rest } = row;
  const mark = (entry: typeof stateLog[number] | undefined) => {
    if (!entry) return null;
    return entry;
  };
  const children = state.children[row.id];
  const stateMark = mark([...stateLog].reverse().find(entry => entry.toState !== null));
  const latestReport = mark([...stateLog].reverse().find(entry => entry.kind === 'reported'));
  return { ...rest, ...(ball ? { ball } : {}), ...(question ? { question } : {}),
    movedAt: moved.get(row.id) ?? 0,
    stateMark, latestReport: latestReport?.id === stateMark?.id ? null : latestReport,
    childCounts: { live: children?.live ?? 0, finished: children?.finished ?? 0 } };
}

// Reads from one immutable published frame.

function requireBundle<T>(records: RecordsReader, id: string, read: (records: RecordsReader, id: string) => T | undefined) {
  const bundle = read(records, id);
  if (!bundle) throw new Problem(PROBLEM_CODE.notFound, 'Task does not exist', { task: id }, { reason: { kind: 'task_does_not_exist' } });
  return bundle;
}

/** How a Task's conversations went: all its changes counted, and the latest CONVERSATION_LIST_LIMIT listed by time. */
function conversationsOf(log: readonly { id: string; title?: string | null }[], runs: readonly ReadRunRecord[]): TaskProjectedViewDTO['conversations'] {
  const changes = nameConversationReports(recordedConversationChanges(runs), id => log.find(entry => entry.id === id)?.title);
  const cuts = changes.map(compactionCut).filter((cut): cut is number => cut !== null);
  return { anew: changes.filter(change => change.change === 'new').length, compacted: changes.filter(change => change.change === 'compacted').length,
    cutTokens: cuts.length ? cuts.reduce((total, cut) => total + cut, 0) : null,
    changes: changes.slice(-CONVERSATION_LIST_LIMIT).map(({ run: _run, ...change }) => change) };
}

const historyLog = new Set(['taskLog'] as const);
const historyPlacements = new Set(['placements'] as const);
const historyReturns = new Set(['returns'] as const);
const historyDialogues = new Set(['dialogues'] as const);
const historyChecklist = new Set(['checklist', 'checklistStarts', 'runs'] as const);
const historyCrewParts = new Set(['placements', 'runs'] as const);

const viewParts = new Set([...runPresentationParts, 'task', 'resultStates', 'deliverableCount', 'requestedByUser'] as const);

/** The small question tree this Task reads: itself, its ancestors, and fixed destinations. */
function* questionNodeSteps(records: RecordsReader, id: string, selected: ReturnType<typeof questionsOf>) {
  const ids = new Set([id, ...records.ancestors(id), ...selected.flatMap(({ asked }) => asked.askedTo ? [asked.askedTo] : [])]);
  const tasks: TaskBundle['task'][] = [];
  for (const key of ids) {
    yield;
    const bundle = records.recordParts(key, historyLog);
    if (bundle) tasks.push(bundle.task);
  }
  return questionSnapshot(tasks);
}

/** The opened row reads no descendant aggregate. Its ancestor names do not require their list rows. */
export function* projectedViewSteps(frame: PublishedFrame, id: string): RecordWork<TaskProjectedViewDTO> {
  const records = frame.records;
  const bundle = requireBundle(records, id, (records, id) => records.recordParts(id, viewParts));
  const derived = frame.derived(id);
  const row = frame.projectedSummary(id)?.row;
  if (!derived || !row) throw new Error(`Published Task has no derived row: ${id}`);
  const task = controlTaskView(bundle.task);
  const selected = questionsOf(task.log);
  const ownQuestions = selected.length ? questionViews(task, selected, yield* questionNodeSteps(records, id, selected)) : [];
  const decisionsAvailable = records.environment().errors.length === 0;
  const mark = task.kind === 'task' && task.lifecycle === 'active'
    ? currentReview(task, bundle.runs.some(run => !isRunEnded(run.state))) : null;
  const placements = [...derived.placements];
  const ids = currentPlacementRunIds(placements, derived.runs);
  const schema = task.kind === 'project' ? PROJECT_VALUES
    : records.schemaOf(records.projectOf(id));
  const reports = viewReportLog(task.log, new Set(placements.filter(item => item.responsible).map(item => item.id)));
  return { generation: frame.generation, sourcePv: frame.pv,
    deliverableCount: bundle.deliverableCount,
    task: { ...task, log: reports },
    row: viewedRow(row, reports),
    ancestors: [...records.ancestors(id)].reverse().flatMap(key => {
      const ancestor = records.summary(key);
      return ancestor ? [{ id: ancestor.id, title: ancestor.title, parentId: ancestor.parentId,
        kind: ancestor.kind, lifecycle: ancestor.lifecycle }] : [];
    }),
    placements, runs: derived.runs.filter(run => ids.has(run.id)).map(taskViewRun),
    requestHeads: recordedRequests(records, id, bundle.requests).map(({ body, ...request }) => ({ ...request,
      headline: requestHeading(body).words, bodyBytes: Buffer.byteLength(body, 'utf8') })),
    values: { values: task.values, fields: [...schema.fields], from: schema.from,
      context: renderContext(schema.fields, task.values as TaskValues, records.catalog()) },
    reply: replyOf(bundle),
    questions: ownQuestions,
    userQuestions: decisionsAvailable ? ownQuestions.filter(question => question.state === 'open' && question.destination.kind === 'user' && question.applicable)
      .map(question => ({ ...question, destination: { kind: 'user' as const }, taskTitle: task.title })) : null,
    userReviews: decisionsAvailable ? mark ? [{ id: mark.id, taskId: id, taskTitle: task.title,
      title: mark.title ?? task.title, summary: mark.description ?? null, submittedAt: mark.at }] : [] : null,
    requestedByUser: bundle.requestedByUser,
    conversations: conversationsOf(task.log, bundle.runs) };
}

/**
 * Only the records named by an event source: its author/receiving ends and cause records, never every Task of a project.
 */
function* recordedHistorySteps(records: RecordsReader, id: string): RecordWork<ReturnType<typeof prepareHistory>> {
  const own = requireBundle(records, id, historyBundle);
  const task = controlTaskView(own.task);
  const runs = new Map<string, ControlRunDTO>();
  const placements = new Map<string, HistoryPlacement>();
  const runRoles: HistoryTree['historyFacts']['runRoles'] = {};
  const placementRoles: HistoryTree['historyFacts']['placementRoles'] = {};
  const addPlacement = (key: string) => {
    if (placements.has(key)) return;
    const owner = records.placementOwner(key);
    const bundle = owner ? records.recordParts(owner, historyPlacements) : undefined;
    const placement = bundle?.placements.find(item => item.id === key);
    if (!placement) return;
    placementRoles[key] = placement.responsible ? 'owner' : 'member';
    placements.set(key, placement);
  };
  function* addRun(key: string): RecordWork<void> {
    if (runs.has(key)) return;
    const raw = records.run(key);
    if (!raw) return;
    // The folder facts its owner's records captured say a failure's cause; History never rereads the folder.
    const owner = records.runOwner(key), errorCause = runErrorCause(raw.availability, owner ? records.runErrorCause(owner, key) : undefined);
    runs.set(key, { ...recordedRun(raw), ...errorCause ? { errorCause } : {} });
    runRoles[key] = raw.role === 'owner' ? 'owner' : 'member';
    addPlacement(raw.placementId);
    yield;
    if (raw.into) yield* addRun(raw.into);
    if (raw.supersededBy) yield* addRun(raw.supersededBy);
    if (raw.caller) yield* addRun(raw.caller.run);
  }
  const requests = new Map(recordedRequests(records, id, own.requests).map(request => [request.id, request]));
  for (const run of own.runs) yield* addRun(run.id);
  for (const placement of own.placements) { addPlacement(placement.id); yield; }
  for (const request of own.requests) {
    yield;
    addPlacement(request.placementId);
    const run = request.runId ?? records.runByRequest(request.id);
    if (run) yield* addRun(run);
  }
  const deliveries: HistoryTree['historyFacts']['deliveries'] = [];
  const causes = new Map<string, Set<string>>();
  for (const owner of new Set([id, ...records.returnsByCauseTask(id, true)])) {
    for (const row of records.recordParts(owner, historyReturns)?.returns ?? []) {
      yield;
      if (row.causeLogId === null || owner !== id && records.logOwner(row.causeLogId) !== id) continue;
      const source = records.logOwner(row.causeLogId);
      if (source && source !== id) {
        const logs = causes.get(source) ?? new Set<string>();
        logs.add(row.causeLogId); causes.set(source, logs);
      }
      for (const delivery of row.deliveries) {
        deliveries.push({ logId: row.causeLogId, toTaskId: row.toTaskId, requestId: delivery.wakeRequestId,
          outcome: row.outcome, received: delivery.receivedAt !== null, consumed: delivery.consumedAt !== null });
        const run = records.runByRequest(delivery.wakeRequestId);
        if (run) yield* addRun(run);
      }
    }
  }
  // prepareHistory indexes receiving Runs by their original Request, including those that joined another Run.
  const coordinatorRuns: HistoryTree['historyFacts']['coordinatorRuns'] = {};
  const rememberMessage = (message: string | null | undefined) => {
    const run = message ? records.coordinatorRun(message) : undefined;
    if (message && run) coordinatorRuns[message] = run;
  };
  for (const actor of [...own.task.meta.log.map(log => log.actor), ...own.requests.map(request => request.author)]) {
    yield;
    if (actor.kind === 'placement') addPlacement(actor.placementId);
    else if (actor.kind === 'main') rememberMessage(actor.message);
  }
  for (const dialogue of own.dialogues) rememberMessage(dialogue.messageId);
  const tasks = [task];
  for (const [key, logs] of causes) {
    yield;
    const bundle = records.recordParts(key, historyLog);
    if (bundle) tasks.push({ ...controlTaskView(bundle.task), log: bundle.task.meta.log.filter(log => logs.has(log.id)) });
  }
  const tree: HistoryTree = {
    tasks,
    placements: [...placements.values()], runs: [...runs.values()], requests: [...requests.values()],
    dialogues: [...own.dialogues],
    historyFacts: { answerTexts: { ...own.answerTexts }, placementRoles, runRoles, deliveries, coordinatorRuns },
  };
  const selected = questionsOf(own.task.meta.log);
  const applicable = !selected.length || records.environment().errors.length ? []
    : questionViews(task, selected, yield* questionNodeSteps(records, id, selected))
    .filter(question => question.state === 'open' && question.destination.kind === 'user' && question.applicable)
    .map(question => ({ ...question, destination: { kind: 'user' as const }, taskTitle: own.task.meta.title }));
  return prepareHistory(tree, new Map([[id, applicable]]));
}

function* recordedEventSteps(records: RecordsReader, id: string, fromChild = false, viewId = id, withRequests = false,
  viewWords: ReadonlySet<string> | undefined = fromChild ? wordsSaidOn(records, viewId) : undefined): RecordWork<HistoryEvent[]> {
  const context = yield* recordedHistorySteps(records, id);
  const events = yield* recordEventSteps(context, context.tree.tasks.find(task => task.id === id)!, fromChild, viewId, withRequests, viewWords);
  return events.sort(compareHistoryEvents);
}

/** The words said on a Task, which a child's request may pass on. */
const wordsSaidOn = (records: RecordsReader, id: string): ReadonlySet<string> => new Set(records.recordParts(id, historyDialogues)?.dialogues.map(dialogue => dialogue.messageId));

/** Slice by cursor position, including an absent/deleted boundary; timestamps alone cannot describe a History window. */
export function historyWindow(events: readonly HistoryEvent[], input: HistoryWindowRequest, told: (event: HistoryEvent) => boolean = () => false): Pick<TaskHistoryWindowDTO, 'events' | 'oldestKey' | 'hasOlder'> {
  const request = historyWindowRequestSchema.parse(input);
  // A read ends at the events it was asked for; what the work tells between them comes with them, within the limit.
  const through = (start: number, count: number) => Math.min(historyCount(events, count, start, at => told(events[at]!)), start + Math.max(count, HISTORY_WINDOW_MAX / 4));
  // The list is newest first, in code-unit cursor order (the same comparison as compareHistoryEvents).
  const boundary = (key: string, skipEqual = true) => {
    let low = 0, high = events.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      const cursor = historyCursor(events[middle]!);
      if (cursor > key || skipEqual && cursor === key) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const start = request.mode === 'older' ? boundary(request.before) : request.at ? boundary(request.at, false) : 0;
  let end: number;
  switch (request.mode) {
    case 'latest': end = through(start, HISTORY_WINDOW_SIZE); break;
    case 'older': end = through(start, request.limit); break;
    case 'since': end = Math.min(boundary(request.since), through(start, request.keep)); break;
    case 'protect':
      if (request.protect < request.since) throw new Problem(PROBLEM_CODE.invalidInput, 'Protected event is outside the held window', undefined,
        { reason: { kind: 'request_parameters_invalid' } });
      // The protected position widens the window as far as it, never narrows it: the window `since` would read (the
      // newest HISTORY_WINDOW_SIZE of what is held) stays, so rows below the protected one are not cut and read back.
      end = Math.max(boundary(request.protect), Math.min(boundary(request.since), through(start, HISTORY_WINDOW_SIZE)));
      if (end - start > HISTORY_WINDOW_MAX) throw new Problem(PROBLEM_CODE.conflict, 'History window is too large',
        { limit: HISTORY_WINDOW_MAX }, { reason: { kind: 'history_window_too_large', limit: HISTORY_WINDOW_MAX } });
      break;
  }
  const page = events.slice(start, end), oldestKey = page.length ? historyCursor(page.at(-1)!) : null;
  return { events: page, oldestKey, hasOlder: Math.max(start, end) < events.length };
}

type EventPart = { events: HistoryEvent[]; reads: readonly ObservedRead[]; checkedPv: PublishedFrame['pv'] };
type TurnDisplay = {
  summaries: Map<string, NonNullable<ReturnType<typeof turnSummary>>>;
  figures?: FiguresVersions;
  activeLive?: { key: string; head: TurnHead } | null;
  live?: LiveWorkingTurnDTO | null;
};
type ResidentTurns = {
  events: readonly HistoryEvent[];
  pv: number;
  /** The home list's answer for the Task as these were read (homeWork). */
  goesOn: boolean;
  causes: TurnCauses;
  boundaries: ReturnType<typeof historyTurnBoundaries>;
  records: Omit<HistoryTurnRecords, 'records'>;
  display: TurnDisplay;
  /** What these were read from, where that includes records of finished Tasks: those can change without a new `pv`. */
  released?: { log: ReadLog; checkedPv: number };
};
type TurnOrder = ResidentTurns & { records: HistoryTurnRecords };
type HistoryOrder = { parts: Map<string, EventPart>; events: HistoryEvent[]; turns?: ResidentTurns; releasedTurns?: ReleasedTurns; checkedPv?: number; /** The words said on the Task, as its children's parts were read with. */ words?: string; wordsVersion?: object; wordIds?: ReadonlySet<string>;
  checklist?: { version: object | undefined; answer: ReturnType<typeof checklistVersion> };
  crew?: Map<string, { version: object | undefined; answer: ReturnType<typeof historyCrewIndex> | undefined }>;
  liveStart?: { pv: number; answer: LiveTurnStartDTO | undefined };
};
const historyNames = (events: readonly HistoryEvent[], told: (event: HistoryEvent) => boolean) =>
  new Set(events.filter(event => !told(event)).flatMap(event => [event.taskId, ...(event.author?.kind === 'parent' ? [event.author.taskId] : []),
    ...(event.dependencies ? [...event.dependencies.after, ...event.dependencies.previous] : []),
    ...(event.askedTo && event.askedTo !== 'user' ? [event.askedTo] : []), ...(event.causes ?? []).map(cause => cause.taskId)]));


type WindowTurns = {
  parts: TurnOrder['boundaries']['parts'];
  heads: ReadonlyMap<string, TurnHead>;
  figures: FiguresVersions;
  live: LiveWorkingTurnDTO | null;
};
type ReleasedTurns = WindowTurns & { events: readonly HistoryEvent[]; pv: number; goesOn: boolean; reads: readonly ObservedRead[]; checkedPv: number };

const isProject = (frame: { records: Pick<RecordsReader, 'summary'> }, id: string) => frame.records.summary(id)?.kind === 'project';

const RELEASED_TASKS_MAX = 4;

/** Per-generation event orders. Requests slice the held order; only a changed source is removed and merged back. */
export class ProjectedHistory {
  private generation: string | undefined;
  private publication = 0;
  private readonly orders = new Map<string, HistoryOrder>();
  private readonly workAnswers = new Map<string, Promise<TurnWork>>();
  /** The Tasks last read whose turns are held with finished Tasks' records in them, oldest first. */
  private readonly releasedTasks = new Set<string>();

  published(frame: PublishedFrame): void {
    this.publication = frame.pv;
    for (const order of this.orders.values()) {
      const records = order.turns?.records;
      if (!records || order.turns?.released) continue;
      const parent = records.parent?.task.id;
      if (parent && frame.records.frozenVersion(parent) || [...records.bundles.keys()].some(id => frame.records.frozenVersion(id)))
        order.turns = undefined;
    }
  }

  /** Nothing held for one generation answers for another. */
  private follow(frame: PublishedFrame): void {
    if (this.generation === frame.generation) return;
    this.orders.clear();
    this.workAnswers.clear();
    this.releasedTasks.clear();
    this.generation = frame.generation;
  }

  /** Whether turns held for a Task still answer at this read point. `read` is what they were read from when released records took part. */
  private turnsHold(frame: PublishedFrame, id: string, events: readonly HistoryEvent[], held: Pick<TurnOrder, 'events' | 'pv' | 'goesOn'>,
    read?: { reads: readonly ObservedRead[]; checkedPv: number }): boolean {
    return held.events === events && held.pv === (frame.requiredPv.history[id] ?? 0) && held.goesOn === frame.aggregate.homeWork(id) &&
      (!read || read.checkedPv === frame.pv || readsUnchanged(frame.records, read.reads));
  }

  events(frame: PublishedFrame, id: string): readonly HistoryEvent[] {
    return finishRecords(this.eventSteps(frame, id)).events;
  }
  private *eventSteps(frame: PublishedFrame, id: string): RecordWork<HistoryOrder> {
    this.follow(frame);
    requireBundle(frame.records, id, (records, id) => records.summary(id));
    const held = this.orders.get(id);
    const order: HistoryOrder = held && (held.checkedPv ?? 0) <= frame.pv ? held : { parts: new Map(), events: [] };
    if (order.checkedPv === frame.pv) return order;
    const keys = new Map([[id, false], ...frame.records.children(id).map(child => [child, true] as const)]);
    const removed = new Set<HistoryEvent>(), changed: EventPart[] = [];
    // A child's part reads the Task's words as an input, not as a read it depends on: words said here change only which of
    // its requests pass them on, so only new words read the children again, not every record written here.
    const wordsVersion = frame.records.recordVersion(id);
    const words = order.wordIds && wordsVersion === order.wordsVersion ? order.wordIds : wordsSaidOn(frame.records, id);
    const wordsKey = [...words].join('\n'), newWords = order.words !== undefined && order.words !== wordsKey;
    // Read every source into a copy: a read that fails leaves the held order as it was, so a retry reads the same changes.
    const parts = new Map(order.parts);
    for (const [key, part] of parts) if (!keys.has(key) || newWords && keys.get(key)) {
      for (const event of part.events) removed.add(event);
      parts.delete(key);
    }
    for (const [key, child] of keys) {
      let part = parts.get(key);
      if (!part || part.checkedPv !== frame.pv && !readsUnchanged(frame.records, part.reads)) {
        const { reader, reads } = observeRecords(frame.records);
        const events = yield* recordedEventSteps(reader, key, child, id, child && isProject(frame, id), child ? words : undefined);
        let added = events;
        if (part?.events.length) {
          const previous = new Map(part.events.map(event => [historyCursor(event), event]));
          added = [];
          for (const [i, event] of events.entries()) {
            const cursor = historyCursor(event), same = previous.get(cursor);
            if (same && isDeepStrictEqual(same, event)) { previous.delete(cursor); events[i] = same; }
            else added.push(event);
          }
          for (const event of previous.values()) removed.add(event);
        }
        part = { events, reads, checkedPv: frame.pv };
        parts.set(key, part);
        if (added.length) changed.push({ ...part, events: added });
      } else if (part.checkedPv !== frame.pv) parts.set(key, part = { ...part, checkedPv: frame.pv });
      yield;
    }
    let events = order.events;
    if (removed.size || changed.length) {
      const kept = order.events.filter(event => !removed.has(event));
      // Startup combines all sources once; a child's change merges only that child's already sorted events.
      const added = changed.length === 1 ? changed[0]!.events : changed.flatMap(part => part.events).sort(compareHistoryEvents);
      const merged: HistoryEvent[] = [];
      let left = 0, right = 0;
      while (left < kept.length || right < added.length) {
        if (right >= added.length || left < kept.length && compareHistoryEvents(kept[left]!, added[right]!) <= 0)
          merged.push(kept[left++]!);
        else merged.push(added[right++]!);
      }
      events = merged;
    }
    // Only a finished source order can enter the cache. A slow older read cannot replace a newer one.
    const current = this.orders.get(id);
    if (current?.checkedPv === frame.pv && this.generation === frame.generation) return current;
    const next = { ...order, parts, events, checkedPv: frame.pv, words: wordsKey, wordsVersion, wordIds: words };
    if (this.generation === frame.generation && (current?.checkedPv ?? 0) < frame.pv) {
      this.orders.delete(id);
      this.orders.set(id, next);
      if (this.orders.size > 64) this.orders.delete(this.orders.keys().next().value!);
    }
    return next;
  }

  /** Only a few Tasks on screen keep finished Tasks' records in memory; an open Task reads its turns many times in a row. */
  private keepReleased(id: string): void {
    this.releasedTasks.delete(id);
    this.releasedTasks.add(id);
    if (this.releasedTasks.size <= RELEASED_TASKS_MAX) return;
    const oldest = this.releasedTasks.values().next().value!, order = this.orders.get(oldest);
    this.releasedTasks.delete(oldest);
    if (order?.turns?.released) order.turns = undefined;
  }

  private *turnSteps(frame: PublishedFrame, id: string, order?: HistoryOrder, observation = observeRecords(frame.records)): RecordWork<TurnOrder> {
    order ??= yield* this.eventSteps(frame, id);
    const { events } = order;
    const pv = frame.requiredPv.history[id] ?? 0;
    const held = order.turns && frame.pv >= this.publication ? order.turns : undefined;
    const reader = observation.reader;
    // Whether work goes on is the home list's answer, for the Task and for each child: turns go on only while it does.
    const goesOn = frame.aggregate.homeWork(id), taskGoesOn = (task: string) => frame.aggregate.homeWork(task);
    const released = held?.released;
    if (held && this.turnsHold(frame, id, events, held, released && { reads: released.log.reads, checkedPv: released.checkedPv })) {
      if (released) {
        released.checkedPv = frame.pv;
        observation.join(released.log);
        this.keepReleased(id);
      }
      return { ...held, records: { ...held.records, records: reader } };
    }
    // Released records are read again rather than advanced.
    const prior = released ? undefined : held;
    const ran = prior && (yield* turnRunChangeSteps(prior.records.bundles, reader, id));
    const causes = ran ? prior.causes : yield* turnCauseSteps(reader, id);
    const boundaries = ran && prior.events === events ? prior.boundaries : historyTurnBoundaries(events, causes);
    const previous = ran && { ...prior.records, records: reader };
    const changed = previous && frame.pv >= this.publication && !observation.released &&
      advanceTurnRuns(previous, reader, id, boundaries.boundaries, ran, taskGoesOn);
    let value: TurnOrder;
    if (prior && changed && previous) {
      for (const [key, input] of prior.display.summaries) if (changed.turns.has(key) ||
        [...input.dependencies].some(job => changed.jobs.has(job)) ||
        [...input.readiness].some(([run, ready]) => ready !== (reader.tallyReady?.(run) ?? false))) prior.display.summaries.delete(key);
      value = { ...prior, events, pv, goesOn, boundaries, records: previous, display: { summaries: prior.display.summaries } };
    } else {
      const current = ran ? yield* turnCauseSteps(reader, id) : causes;
      const records = yield* turnRecordSteps(reader, id, boundaries, current, taskGoesOn);
      value = { events, pv, goesOn, causes: current, boundaries, records, display: { summaries: new Map() } };
    }
    if (frame.pv >= this.publication) {
      const { records: _reader, ...records } = value.records;
      order.turns = { ...value, records, released: observation.released ? { log: observation.log, checkedPv: frame.pv } : undefined };
      if (observation.released) this.keepReleased(id);
    }
    return value;
  }

  async turnRecords(frame: PublishedFrame, id: string) {
    return (await finishRecordsAsync(this.turnSteps(frame, id))).records;
  }

  /**
   * The active turn's identity and head for a working Task, derived from `historyTurnBoundaries` and shared by both
   * `liveTurnStart` (SSE index) and `liveTurn` (History's `pages[0].live`).
   */
  private activeLiveTurn(order: TurnOrder, id: string): { key: string; head: TurnHead } | null {
    if (order.display.activeLive !== undefined) return order.display.activeLive;
    const pick = (holds: (key: string) => boolean) => {
      for (let i = order.boundaries.boundaries.length - 1; i >= 0; i--) {
        const key = order.boundaries.boundaries[i]!.key;
        if (!holds(key)) continue;
        const summary = this.turn(order, id, key);
        if (!summary?.head.live) continue;
        return { key, head: summary.head };
      }
      return null;
    };
    const withRun = (match: typeof isLiveTurnJobRun) => (key: string) =>
      !!order.records.turns.get(key)?.jobs.some(job => job.run && match(order.records, job.run));
    // A turn whose work is going on (a Run at work, or work that goes on with none as it changes hands), then one
    // whose Run waits: the card stays in its turn while one Run hands over to the next.
    const atWork = withRun(isWorkingTurnJobRun);
    const found = pick(key => atWork(key) || order.records.coming.has(key)) ?? pick(withRun(isLiveTurnJobRun));
    order.display.activeLive = found;
    return found;
  }

  /**
   * The active turn's key and start time for a working Task, cached per History version so stdout-only activity
   * updates return without recomputing History or turn work.
   */
  *liveTurnStartSteps(frame: PublishedFrame, id: string): RecordWork<LiveTurnStartDTO | undefined> {
    this.follow(frame);
    if (isProject(frame, id)) return undefined;
    const pv = frame.requiredPv.history[id] ?? 0;
    const cached = this.orders.get(id)?.liveStart;
    if (cached?.pv === pv) return cached.answer;
    const history = yield* this.eventSteps(frame, id);
    const active = history.events.length ? this.activeLiveTurn(yield* this.turnSteps(frame, id, history), id) : null;
    const answer = active ? { key: active.key, from: active.head.from } : undefined;
    history.liveStart = { pv, answer };
    return answer;
  }

  /**
   * The active turn of a working Task for the live working card, cached per History version so stdout-only activity
   * updates return without recomputing History or turn work.
   */
  private liveTurn(order: TurnOrder, id: string): LiveWorkingTurnDTO | null {
    if (order.display.live !== undefined) return order.display.live;
    const active = this.activeLiveTurn(order, id);
    if (!active) { order.display.live = null; return null; }
    const work = liveTurnWork(order.records, id, active.key, active.head.version);
    const found = work ? { key: active.key, head: active.head, work } : null;
    order.display.live = found;
    return found;
  }

  private turn(order: TurnOrder, id: string, key: string) {
    const held = order.display.summaries.get(key);
    if (held) return held;
    const input = turnSummary(order.records, id, key, this.generation!);
    if (input) order.display.summaries.set(key, input);
    return input;
  }

  async work(frame: PublishedFrame, id: string, keys: readonly string[], cache: RunTallyCache): Promise<TaskTurns> {
    if (isProject(frame, id)) return { turns: {} };
    const order = await finishRecordsAsync(this.turnSteps(frame, id));
    const turns: TaskTurns['turns'] = Object.create(null), records = order.records.records;
    const answers = [...new Set(keys)].flatMap(turn => {
      const summary = this.turn(order, id, turn);
      if (!summary) return [];
      const key = JSON.stringify([id, turn, summary.head.version]);
      let answer = this.workAnswers.get(key);
      if (!answer) {
        const input = turnInputs(order.records, id, turn, summary.head.version)!;
        answer = readTurnWork(input, cache, records);
        const held = answer;
        void answer.catch(() => { if (this.workAnswers.get(key) === held) this.workAnswers.delete(key); });
      }
      this.workAnswers.delete(key);
      this.workAnswers.set(key, answer);
      if (this.workAnswers.size > TURNS_READ_MAX * 2) this.workAnswers.delete(this.workAnswers.keys().next().value!);
      return [answer.then(work => { turns[turn] = work; })];
    });
    await Promise.all(answers);
    return { turns };
  }

  async turnIndex(frame: PublishedFrame, id: string, before?: number, include?: string): Promise<TaskTurnIndex> {
    if (isProject(frame, id)) return { turns: {}, nextBefore: null };
    const order = await finishRecordsAsync(this.turnSteps(frame, id));
    const { boundaries } = order.boundaries;
    const end = Math.min(boundaries.length, before === undefined ? boundaries.length : before - 1);
    let start = Math.max(0, end - TURN_INDEX_PAGE_SIZE);
    if (include) {
      const target = boundaries.findIndex(boundary => boundary.key === include);
      if (target >= 0 && target < start) start = target;
    }
    const turns = Object.fromEntries(boundaries.slice(start, end).reverse().map(({ key }) => [key, this.turn(order, id, key)!.head]));
    return { turns, nextBefore: start > 0 ? start + 1 : null };
  }

  /** Resolve an analysis turn origin (request, answer log, or message ID) to the History turn key that owns it. */
  async historyTurnOf(frame: PublishedFrame, id: string, origin: string, at: string): Promise<string | undefined> {
    if (!frame.records.summary(id) || isProject(frame, id)) return undefined;
    const order = await finishRecordsAsync(this.turnSteps(frame, id));
    const { boundaries, parts, turnOf, atTime } = order.boundaries;
    if (boundaries.some(boundary => boundary.key === origin)) return origin;
    for (const [event, part] of parts) {
      if (event.id === origin || event.message === origin) return part.key;
    }
    return turnOf(origin, undefined, at)?.turn.key ?? atTime(at);
  }

  private *windowTurns(frame: PublishedFrame, id: string, history: HistoryOrder, request: HistoryWindowRequest): RecordWork<{
    window: ReturnType<typeof historyWindow>;
    part: (event: HistoryEvent) => ReturnType<WindowTurns['parts']['get']>;
    head: (key: string) => TurnHead | undefined;
    live: LiveWorkingTurnDTO | null;
    figures: FiguresVersions;
  }> {
    const held = history.releasedTurns, pv = frame.requiredPv.history[id] ?? 0;
    const valid = held && this.turnsHold(frame, id, history.events, held, held) ? held : undefined;
    const slice = (parts: WindowTurns['parts']) => historyWindow(history.events, request, event => parts.get(event)?.part === 'told');
    const keysOf = (window: ReturnType<typeof historyWindow>, parts: WindowTurns['parts']) =>
      new Set(window.events.flatMap(event => { const key = parts.get(event)?.key; return key ? [key] : []; }));
    if (valid) {
      const window = slice(valid.parts);
      if ([...keysOf(window, valid.parts)].every(key => valid.heads.has(key))) {
        valid.checkedPv = frame.pv;
        return { window, part: event => valid.parts.get(event), head: key => valid.heads.get(key), live: valid.live, figures: valid.figures };
      }
    }
    const observation = observeRecords(frame.records, valid?.reads);
    const order = yield* this.turnSteps(frame, id, history, observation);
    const figures = order.display.figures ??= yield* runStatsVersionSteps(observation.reader, id, frame.generation);
    const live = this.liveTurn(order, id);
    const parts = order.boundaries.parts, window = slice(parts);
    if (!observation.released) return { window, part: event => parts.get(event), head: key => this.turn(order, id, key)?.head, live, figures };
    // An unopened window assembles its heads in that read. Keep the display fields for each window already read.
    const heads = new Map(valid?.heads);
    for (const key of keysOf(window, parts)) {
      if (heads.has(key)) continue;
      const turn = this.turn(order, id, key);
      if (turn) heads.set(key, turn.head);
      yield;
    }
    // Turns read from live records alone do not say what the display fields added to them were read from.
    if (!history.turns?.released && frame.pv >= this.publication) history.turns = undefined;
    // Another window at this read point may have finished while this one was assembling its heads.
    const concurrent = history.releasedTurns;
    if (concurrent !== held && concurrent?.checkedPv === frame.pv) {
      for (const [key, head] of concurrent.heads) if (!heads.has(key)) heads.set(key, head);
      for (const read of concurrent.reads) observation.remember(read.method, read.args, read.value);
    }
    history.releasedTurns = { events: history.events, pv, goesOn: order.goesOn, reads: [...observation.reads], checkedPv: frame.pv, parts, heads, live, figures };
    return { window, part: event => parts.get(event), head: key => heads.get(key), live, figures };
  }

  /** Start with the writer's History turn; its report closes that slot for new versions. */
  async versionTurns(frame: PublishedFrame, id: string, versions: readonly DeliverableTurnInput[]): Promise<ReadonlyMap<number, DeliverableOverviewTurn>> {
    const result = new Map<number, DeliverableOverviewTurn>();
    if (!versions.some(version => version.run_id !== null) || isProject(frame, id)) return result;
    const order = await finishRecordsAsync(this.turnSteps(frame, id));
    const boundaries = order.boundaries.boundaries;
    const heads = new Map<number, DeliverableOverviewTurn>();
    for (const { key, created_at: at, run_id } of versions) {
      if (run_id === null) continue;
      const run = runIdOf(run_id);
      if (!order.causes.runs.has(run)) continue;
      const source = order.boundaries.turnOf(undefined, run, at)?.turn;
      if (!source) continue;
      const index = source.result && Date.parse(at) > Date.parse(source.result.at) ? source.order + 1 : source.order;
      let head = heads.get(index);
      if (!head) {
        const boundary = boundaries[index];
        if (boundary) {
          const { number, from, live, waiting, result, ask } = this.turn(order, id, boundary.key)!.head;
          head = { number, from, live, headings: [waiting?.heading, result?.heading, ask].filter(heading => heading !== undefined) };
        } else head = { number: null };
        heads.set(index, head);
      }
      result.set(key, head);
    }
    return result;
  }

  read(frame: PublishedFrame, id: string, request: HistoryWindowRequest = { mode: 'latest' }): TaskHistoryWindowDTO {
    return finishRecords(this.readSteps(frame, id, request));
  }
  readAsync(frame: PublishedFrame, id: string, request: HistoryWindowRequest): Promise<TaskHistoryWindowDTO> {
    return finishRecordsAsync(this.readSteps(frame, id, request));
  }
  private *readSteps(frame: PublishedFrame, id: string, request: HistoryWindowRequest): RecordWork<TaskHistoryWindowDTO> {
    // A project's History is its records, one by one, without turns.
    const history = yield* this.eventSteps(frame, id), all = history.events;
    const order = all.length && !isProject(frame, id) ? yield* this.windowTurns(frame, id, history, request) : undefined;
    const window = order?.window ?? historyWindow(all, request);
    const turns: NonNullable<TaskHistoryWindowDTO['turns']> = Object.create(null);
    const record = frame.records.recordVersion(id);
    if (!isProject(frame, id) && (!history.checklist || history.checklist.version !== record)) {
      const bundle = frame.records.recordParts(id, historyChecklist);
      history.checklist = { version: record, answer: checklistVersion(bundle?.checklist ?? [], bundle?.runs ?? [], bundle?.checklistStarts) };
    }
    const version = history.checklist?.answer, live = order?.live ?? null;
    const checklist = version === undefined ? {} : { checklist: version };
    if (!window.events.length) return { generation: frame.generation, sourcePv: frame.pv, ...window, turns, live, ...checklist };
    const events = window.events.map((event): HistoryEvent => {
      if (!order) return event;
      const part = order.part(event);
      if (!part) return event;
      if (!Object.hasOwn(turns, part.key)) turns[part.key] = order.head(part.key)!;
      // What a job says is read with its turn: here it is only a place a link can name.
      return part.part === 'told' ? { id: event.id, kind: event.kind, taskId: event.taskId, fromChild: event.fromChild, at: event.at, state: event.state, by: null, title: '', summary: '',
        ...(event.open === undefined ? {} : { open: event.open }), ...(event.runId === undefined ? {} : { runId: event.runId }), turn: part } : { ...event, turn: part };
    });
    const crew = new Map(history.crew);
    const names = historyNames(events, event => event.turn?.part === 'told');
    for (const key of names) {
      const version = frame.records.recordVersion(key);
      if (crew.has(key) && version === crew.get(key)!.version) continue;
      const bundle = frame.records.recordParts(key, historyCrewParts);
      crew.set(key, { version, answer: bundle?.placements.length ? historyCrewIndex(bundle) : undefined });
      yield;
    }
    history.crew = new Map([...history.crew ?? [], ...crew]);
    const oldest = window.events.at(-1)!.at, newest = window.events[0]!.at;
    const tasks: TaskHistoryWindowDTO['tasks'] = {};
    for (const key of names) {
      const task = frame.records.summary(key);
      if (!task) continue;
      const index = crew.get(key)?.answer;
      tasks[key] = { title: task.title, parentId: task.parentId, ...(index ? { crew: historyCrew(index, oldest, newest) } : {}) };
    }
    return { generation: frame.generation, sourcePv: frame.pv, ...window, events, turns, live, ...order ? { figures: order.figures } : {}, ...checklist,
      tasks };
  }
}
