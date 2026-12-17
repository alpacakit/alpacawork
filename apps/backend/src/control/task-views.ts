import { activeDeliverableLines } from './deliverable-summaries.js';
import { checklistSubmission, taskChecklistPreview } from './checklist-events.js';
import { taskOrigin } from '@alpacawork/raw/task-log-schema';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import { TaskTextMatches, readTaskSearch, type SearchTask, type SearchError } from './task-search.js';
import type { TaskGetInclude, TaskSearchPlace } from '@alpacawork/contract/inputs';
import { dependencyStatus } from './dependencies.js';
import { ProjectShelf } from './project-shelf.js';
import { questionSnapshot } from './question-rules.js';
import { decisionAt, decisionsOf, latestResult } from './result-decisions.js';
import { questionView, incomingQuestions, relevantAnswers, answersGiven } from './question-views.js';
import { taskReasons } from './action-reasons.js';
/**
 * The only read views of `task get` and `task list`. The CLI and the start text
 * both use them, so an agent can fetch exactly what it was given, in one shape.
 * A read takes the scope authorize gave its caller (readScope: a Run's project) and compares no membership itself.
 */
import { Problem, PROBLEM_CODE, hasCode, type ProblemReason } from '@alpacawork/core';
import { PROJECT_SUMMARY, questionText, reviewTarget, sumUsage, type ControlRunDTO } from '@alpacawork/contract';
import { taskGetRunOf } from '@alpacawork/contract/control';
import { contextPercent, conversationBoundary } from '@alpacawork/contract/agent-context';
import { readAgentsSettings, type AgentsSettingsResult } from '../agents-settings.js';
import { taskFileRoute } from '@alpacawork/contract/task-file-route';
import type { ReadRunRecord } from '@alpacawork/contract/run';
import { isRunEnded, compareRunIds, hasContinuableSession } from '@alpacawork/contract/run';
import { byTaskNumber } from '@alpacawork/contract/moved';
import { openQuestions, questionsOf, type AskedLog, type TaskKind, type TaskLog,
  type TaskState, type TaskValues } from '@alpacawork/raw';
import { valuesText } from '@alpacawork/contract';
import { schemaFor, type TaskFields } from './task-values-store.js';
import { ControlTaskStore, PROJECT_READ, TaskRepository, TaskTree, controlSnapshotView, readControl, type ControlSnapshot, type TaskListContents } from './task-store.js';
import { projectSummary } from './project-settings.js';
import { controlRuns, projectPlacements, readControlRecords } from './tree.js';
import { taskFiles } from './task-files.js';
import { estimateExamples, databaseEstimateExamples, type EstimateCondition } from './estimate-examples.js';
import { markMessages, requestedByUser, saidAt } from '../coordinator/messages.js';
import { FileWriter } from '../raw/storage.js';
import { ownerHeadsOf } from './wake.js';
import { returnFacts, taskFactsOf } from './return-rules.js';
import { openObligationsOf, type Obligations } from './return-lifecycle.js';
import { contextLimitsFor, conversationBoundaryPolicy, readRunActivityView } from '../agents/context-limits.js';

type ReadError = { code: string; message: string; path: string; reason?: ProblemReason };
type SourceTask = ReturnType<typeof controlSnapshotView>['tasks'][number];
/** What a read takes beside the records: when the utterances it reads of were said, and an answer's fixed text. */
type Words = {
  /** When each utterance a Task's mark quotes was said, by Request ID (messages.saidAt). */
  said: ReadonlyMap<string, string>;
  /** The fixed full text (log_texts) of the answer to the question the read was for, by its log ID. */
  answerTexts: ReadonlyMap<string, string>;
};
const NO_WORDS: Words = { said: new Map(), answerTexts: new Map() };
/** One read of Task records, placements and Run records, with the words asked for; no replies, requests or files. */
export type ControlSource = {
  root: string; tasks: SourceTask[]; tree: TaskTree<ControlSnapshot<TaskValues | undefined>['tasks'][number]>;
  /** The workspace's fields and each project's own schema, at the Tasks' read point. */
  fields: TaskFields;
  placements: ReturnType<typeof projectPlacements>;
  runs: ControlRunDTO[]; runRecords: readonly ReadRunRecord[];
  /** Each placement's latest owner Run at the Runs' read point (wake ownerHeadsOf): the Run a review confirms. */
  heads: ReadonlyMap<string, ReadRunRecord>;
  questions: ReturnType<typeof questionSnapshot>;
  /** Admission's conversation head for each placement, including workers; distinct from the review's owner head. */
  conversationHeads: ReadonlyMap<string, string | null>;
  openObligations: (taskId: string) => Obligations | null;
  reasons: (task: SourceTask) => ReturnType<typeof taskReasons>;
  errors: ReadError[];
  estimates?: (condition: EstimateCondition) => ReturnType<typeof estimateExamples>;
} & Words;

/**
 * When the `messages` were submitted, and the fixed text of the answer that closed `question` (if one did); a read
 * asking neither opens nothing.
 */
/** How full the conversation last was on this model. Wait for a fresh reading on a model switch. */
function lastContext(source: Pick<ControlSource, 'root' | 'runRecords'>, head: ReadRunRecord, settings: AgentsSettingsResult) {
  const seen = new Set<string>();
  for (let run: typeof head | undefined = head; run && !seen.has(run.id);
    run = run.resumes ? source.runRecords.find(each => each.id === run!.resumes) : undefined) {
    if (run.launch.values.model !== head.launch.values.model) break;
    seen.add(run.id);
    const context = readRunActivityView(source.root, run, settings)?.context;
    if (context) return context;
  }
  return null;
}
function readWords(root: string, messages: readonly string[], question?: string): Words {
  if (!messages.length && question === undefined) return NO_WORDS;
  return readControl(root, db => {
    const rows = question === undefined ? [] : db.prepare(`SELECT log_id, text FROM log_texts
      WHERE log_id = (SELECT log_id FROM task_log_question WHERE question_log_id = ?)`).all(question);
    return { said: saidAt(db, messages),
      answerTexts: new Map(rows.map(row => [String(row.log_id), String(row.text)])) };
  });
}

/** Every Task of the workspace with every word its views read but a question's text. */
export async function readControlSource(root: string): Promise<ControlSource> {
  const snapshot = await new ControlTaskStore(root).snapshot();
  return sourceFromSnapshot(root, snapshot, null,
    readWords(root, markMessages(snapshot.tasks.map(task => task.meta.log))));
}

function sourceFromSnapshot(root: string, snapshot: ControlSnapshot<TaskValues | undefined>, scope: string | null,
  words: Words, taskIds?: readonly string[], estimatesScope: string | null = scope): ControlSource {
  const view = controlSnapshotView(snapshot);
  const tree = new TaskTree(snapshot.tasks);
  const read = readControlRecords(root, scope ?? undefined, taskIds), records = read.snapshot?.records ?? [];
  const error = read.error, placed = read.snapshot?.placements ?? [];
  // Keep complete Run reads and runtime projection even for lists: their
  // faults (including malformed state history) have always failed the command.
  const runs = controlRuns(root, records);
  let facts: ReturnType<typeof returnFacts> | undefined;
  const obligationsFacts = () => facts ??= (() => {
    const responsible = new Set(placed.filter(placement => placement.active && placement.responsible).map(placement => placement.taskId));
    return returnFacts(snapshot.tasks.map(task => taskFactsOf(task.meta, responsible.has(task.id))),
      records, read.snapshot?.returns ?? []);
  })();
  const questions = questionSnapshot(snapshot.tasks);
  return { root: view.root, tasks: view.tasks, tree, fields: snapshot.fields, questions,
    placements: projectPlacements(root, placed, view.tasks, error ? null : runs), runs, runRecords: records,
    heads: read.snapshot ? ownerHeadsOf(records, read.snapshot.requests) : new Map(),
    conversationHeads: read.snapshot?.headRunIds ?? new Map(), ...words,
    openObligations: taskId => read.snapshot && !error
      ? openObligationsOf(taskId, read.snapshot.requests, read.snapshot.returns, obligationsFacts(), questions) : null,
    reasons: task => taskReasons(task.log, records.filter(run => run.task === task.id), read.snapshot?.returns),
    estimates: condition => readControl(root, db => databaseEstimateExamples(root, db, condition, estimatesScope ?? undefined)),
    errors: error ? [error] : [] };
}

type TaskViewOptions = { log?: number; runs?: number; include?: readonly TaskGetInclude[];
  /** A question of the Task (its asking log's ID) to include with its full text and state. */
  question?: string };

/** Request-specific reads still format through the same views as launch text, within the caller's `scope`. */
export async function readTaskView(root: string, id: string, options: TaskViewOptions, scope: string | null) {
  // Usage and open obligations add up other Tasks' Runs and Requests. Any other read of one Task shows its own Runs, and
  // of other Tasks' histories only the questions that concern it, so it reads no more than those.
  const includes = new Set(options.include);
  const usage = includes.has('usage');
  const own = !usage && !includes.has('openObligations');
  return readControl(root, db => {
    const repository = new TaskRepository(root, db);
    const project = repository.projectFor(id);
    // authorize supplies a project for a Run; a direct connection derives the Task's own.
    const read = scope ?? project;
    let taskIds: string[] | undefined;
    let histories: string[] | undefined;
    if (own) {
      const related = questionHistories(db, id, read);
      histories = related.histories;
      taskIds = repository.ancestorIds([...related.histories, ...related.destinations]);
    } else if (scope === null && usage && db.prepare('SELECT kind FROM tasks WHERE external_id=?').get(id)?.kind === 'project') {
      taskIds = repository.relatedIds([id]);
    }
    const snapshot = new ControlTaskStore(root).viewSnapshot(
      { task: id },
      own || taskIds === undefined ? read : undefined,
      taskIds,
      histories ?? 'all',
    );
    const task = snapshot.tasks.find(item => item.id === id);
    const words = readWords(root, markMessages(task ? [task.meta.log] : []), options.question);
    const view = taskView(own
      ? sourceFromSnapshot(root, snapshot, read, words, [id], scope)
      : sourceFromSnapshot(root, snapshot, taskIds === undefined ? read : null, words, taskIds, scope), id, options);
    const submissions = new Set([
      ...view.questions.map(question => question.id),
      ...(view.task.log ?? []).filter(entry => entry.kind === 'asked' ||
        entry.stage?.action === 'report_done' || entry.stage?.action === 'submit_review').map(entry => entry.id),
      ...(view.result ? [view.result] : []),
      ...(options.question ? [options.question] : []),
    ]);
    return { ...view, dependencies: dependencyStatus(db, id), deliverables: activeDeliverableLines(db, id),
      checklist: taskChecklistPreview(db, id),
      checklistSubmissions: Object.fromEntries([...submissions].flatMap(log => {
        const snapshot = checklistSubmission(db, log);
        return snapshot ? [[log, snapshot]] : [];
      })),
    };
  });
}
/**
 * The Tasks whose histories (`target ∪ H`) and question destinations (`D`) a non-aggregate read of `id` needs within
 * `project`: `id` itself, those with a question asked of it (incomingQuestions, answersGiven), those below it that
 * asked a strict ancestor of it (relevantAnswers), those whose results it decided (decisionsMade), and the `askedTo`
 * destinations of questions on `target ∪ H` (validQuestionDestination).
 */
function questionHistories(db: DatabaseSync, id: string, project: string): { histories: string[]; destinations: string[] } {
  const rows = db.prepare(`WITH RECURSIVE
    below(id) AS (
      SELECT id FROM tasks WHERE parent_id = (SELECT id FROM tasks WHERE external_id = ?)
      UNION
      SELECT t.id FROM tasks t JOIN below ON t.parent_id = below.id
    ),
    above(id) AS (
      SELECT parent_id FROM tasks WHERE external_id = ? AND parent_id IS NOT NULL
      UNION
      SELECT t.parent_id FROM tasks t JOIN above ON t.id = above.id WHERE t.parent_id IS NOT NULL
    ),
    above_ids(external_id) AS (
      SELECT t.external_id FROM above JOIN tasks t ON t.id = above.id WHERE t.external_id <> ?
    )
    SELECT t.external_id AS task FROM task_log l CROSS JOIN tasks t ON t.id = l.task_id
      WHERE json_extract(l.entry, '$.kind') = 'asked' AND json_extract(l.entry, '$.askedTo') = ? AND (${PROJECT_READ})
    UNION
    SELECT t.external_id AS task FROM below JOIN task_log l ON l.task_id = below.id JOIN tasks t ON t.id = below.id
      WHERE json_extract(l.entry, '$.kind') = 'asked' AND json_extract(l.entry, '$.askedTo') IN (SELECT external_id FROM above_ids)
        AND (${PROJECT_READ})
    UNION
    SELECT t.external_id AS task FROM result_decisions d JOIN tasks t ON t.external_id = d.task_id
      WHERE d.actor_task_id = ? AND (${PROJECT_READ})`).all(id, id, id, id, project, project, id, project);
  const histories = [id, ...new Set(rows.map(row => String(row.task)).filter(task => task !== id))];
  const destinations = db.prepare(`SELECT DISTINCT t.external_id AS destination
    FROM tasks src
    JOIN task_log l ON l.task_id = src.id
    JOIN tasks t ON t.external_id = json_extract(l.entry, '$.askedTo')
    WHERE src.external_id IN (SELECT value FROM json_each(?))
      AND json_extract(l.entry, '$.kind') = 'asked'
      AND json_extract(l.entry, '$.askedTo') IS NOT NULL
      AND (${PROJECT_READ})`).all(JSON.stringify(histories), project)
    .map(row => String(row.destination));
  return { histories, destinations };
}

export async function readTaskListView(root: string, options: TaskListOptions, scope: string | null) {
  const snapshot = await new ControlTaskStore(root).listSnapshot(options.text ? 'search' : 'summary', scope ?? undefined);
  // The default list reads no historical Requests, inputs, returns or Run results.
  // Extra search places are read only after visibility and list filters are applied.
  const view = controlSnapshotView(snapshot);
  const tree = new TaskTree(snapshot.tasks);
  return taskListView({ tasks: view.tasks, tree, errors: [], contents: snapshot.contents }, options, (tasks, found, errors) =>
      // Other projects' rows lead the tree; their additional content is outside a Run's read grant.
      readTaskSearch(root, tasks.filter(task => scope === null || tree.owningProject(task.id) === scope),
        options.in ?? [], found, errors));
}

function taskValues(task: SourceTask): TaskValues {
  if (task.values === undefined) throw new Problem(PROBLEM_CODE.readFailed, 'Task values were not read', undefined, { reason: { kind: 'task_body_was_not_read' } });
  return task.values as TaskValues;
}

/** A Task's files by their server-relative URL (`taskFileRoute`), resolved by the server at the response boundary. */
function folderFiles(source: ControlSource, task: SourceTask) {
  let files: ReturnType<typeof taskFiles> = new Map();
  try {
    const writer = new FileWriter(source.root);
    try { files = taskFiles(writer, [task.path]); }
    finally { writer.close(); }
  } catch (error) { if (!hasCode(error, 'ENOENT')) throw error; }
  return (files.get(task.path) ?? []).map(file => ({ path: taskFileRoute(task.id, file.name),
    size: file.size, at: file.at, ...(file.readable === false ? { readable: false as const } : {}) }));
}

/** The last n items; 0 is none (slice(-0) would be all). */
const latest = <T>(items: readonly T[], n: number) => items.slice(Math.max(0, items.length - n));

/**
 * A question of the Task with its state, its full text (contract questionText of what it fixed when asked) and, once
 * answered, the answer's fixed text (what a delivered answer's short line sends here for); another Task's is not found.
 */
function questionDetail(source: ControlSource, task: SourceTask, questionId: string) {
  const question = questionsOf(task.log).find(item => item.asked.id === questionId);
  if (!question) throw new Problem(PROBLEM_CODE.notFound, 'Question does not exist on this Task', { task: task.id, question: questionId },
    { reason: { kind: 'question_does_not_exist_on_task' } });
  const fixed = (logId: string) => {
    const text = source.answerTexts.get(logId);
    if (text === undefined) throw new Problem(PROBLEM_CODE.readFailed, 'Answer text was not read', undefined, { reason: { kind: 'answer_text_was_not_read' } });
    return text;
  };
  const answer = question.closing?.kind === 'answered' ? fixed(question.closing.id) : null;
  const snapshot = source.questions;
  return { ...questionView(snapshot.get(task.id)!, question, snapshot), ...questionRecords(task.log, question),
    text: questionText(question.asked.decide),
    ...(answer === null ? {} : { answer, answerId: question.closing!.id, answeredAt: question.closing!.at }) };
}

/** The fixed items as asked and the corresponding parts of the answer. */
function questionRecords(log: readonly TaskLog[], { asked, closing }: ReturnType<typeof questionsOf>[number]) {
  const parts = closing?.answerParts;
  return { items: asked.decide.map(({ decide_kind, ...item }, index) => ({
    ...item, kind: typeof decide_kind === 'string' ? decide_kind : null,
    answer: parts?.items.find(part => part.n === index + 1) ?? null,
  })), ...(parts && { answerSource: parts.source, answerHasWords: parts.words }),
    ...(closing?.kind === 'answered' && { decision: decisionAt(closing)?.taken.code ?? null }),
    ...(closing?.kind === 'question_withdrawn' ? { replacedBy: replacing(log, closing.originCauseId) } : {}) };
}
/** The instruction whose arrival withdrew a question (its cause, when that is an instruction of the Task); null otherwise. */
const replacing = (log: readonly TaskLog[], cause: string | undefined): string | null =>
  cause !== undefined && log.some(entry => entry.id === cause && (entry.kind === 'request_accepted' || entry.kind === 'review_sent_back')) ? cause : null;

export function taskView(source: ControlSource, id: string, options: TaskViewOptions = {}) {
  const task = source.tasks.find(item => item.id === id);
  if (!task) throw new Problem(PROBLEM_CODE.notFound, 'Task does not exist', undefined, { reason: { kind: 'task_does_not_exist' } });
  const shelf = new ProjectShelf(source.tree.tasks.filter(item => item.meta.kind === 'project')).of(source.tree.owningProject(id));
  const values = taskValues(task);
  const origin = taskOrigin(task.log);
  const include = new Set(options.include);
  const usage = include.has('usage') ? (() => {
    const now = Date.now();
    const ownRuns = source.runs.filter(run => run.taskId === id);
    const subtreeIds = new Set([id, ...source.tree.descendants(id).map(child => child.id)]);
    return { own: sumUsage(ownRuns, now),
      subtree: sumUsage(source.runs.filter(run => subtreeIds.has(run.taskId)), now) };
  })() : undefined;
  const responsible = source.placements.find(item => item.taskId === id && item.responsible && item.active);
  const wantsEstimates = include.has('estimateExamples');
  const reference = wantsEstimates && responsible && source.runRecords.filter(run =>
    run.task === id && run.placementId === responsible.id).sort(compareRunIds).at(-1);
  const estimateCondition = reference ? { agent: reference.agent, values: reference.launch.values } : null;
  const questionTasks = source.questions;
  const head = responsible ? source.heads.get(responsible.id) ?? null : null;
  const candidates = source.placements.filter(item => item.taskId === task.id && (item.active || include.has('agents')));
  const settings = readAgentsSettings(source.root);
  const policy = conversationBoundaryPolicy(settings);
  const agents = candidates.map(item => {
    const headRunId = source.conversationHeads.get(item.id) ?? null;
    const head = headRunId ? source.runRecords.find(run => run.id === headRunId) : undefined;
    const context = head && (lastContext(source, head, settings) ?? {
      usedTokens: null, compacted: false, observedAt: null, ...contextLimitsFor(source.root, head, { settings }),
    });
    const usedPercent = context ? contextPercent(context) : null;
    const boundary = context ? conversationBoundary(policy, context.windowTokens, context.usedTokens) : null;
    return { ...item, headRunId, context: context ? { ...context, ...(usedPercent === null ? {} : { usedPercent }),
      compactionThresholdTokens: boundary?.tokens ?? null, compactionThresholdReached: boundary?.reached ?? null } : null,
      ...(source.errors.some(error => error.code === PROBLEM_CODE.runsUnavailable) || headRunId && !head
        ? {} : { previousValues: head && hasContinuableSession(head) ? { ...head.launch.values } : null }) };
  });
  const questions = questionsOf(task.log)
    .filter(question => include.has('closedQuestions') || question.closing === null)
    .map(question => ({ ...questionView(questionTasks.get(task.id)!, question, questionTasks), ...questionRecords(task.log, question) }));
  return {
    shelf,
    task: { ...(task.kind === 'project' ? { settings: task.settings } : {}), id: task.id, kind: task.kind, projectId: source.tree.owningProject(task.id), parentId: task.parentId,
      userRequested: task.userRequested, folder: taskFileRoute(task.id), lifecycle: task.lifecycle, title: task.title,
      state: task.state, baseState: task.baseState, hold: task.hold, hash: task.hash,
      ...(task.analysisSubject ? { analysisSubject: task.analysisSubject } : {}),
      // Its values, and the fields of the schema it uses in order with where that comes from (field get reads them).
      ...(Object.keys(values).length ? { values } : {}), ...(include.has('fields') ? { fields: schemaFor(source.tree, source.fields.schemas, task.id) } : {}),
      ...(origin ? { origin } : {}), ...(options.log === undefined ? {} : { log: latest(task.log, options.log) }),
      ...(include.has('files') ? { files: folderFiles(source, task) } : {}) },
    questions,
    incomingQuestions: source.errors.length ? null : incomingQuestions(task.id, questionTasks),
    answersGiven: source.errors.length ? null : answersGiven(task.id, questionTasks),
    decisionsMade: source.errors.length ? null : [...source.questions.values()]
      .flatMap(other => decisionsOf(other.log).filter(decision => decision.actorTask === task.id)),
    relevantAnswers: source.errors.length ? null : relevantAnswers(task.id, questionTasks),
    result: latestResult(task.log)?.id ?? null,
    // The Run a review shows, as the ball and the approval check read it.
    reviewRun: reviewTarget(task, head, source.runRecords.some(run => run.task === task.id && !isRunEnded(run.state))),
    requestedByUser: requestedByUser(task.log, message => source.said.get(message)),
    ...(options.question === undefined ? {} : { question: questionDetail(source, task, options.question) }),
    agents,
    ...(include.has('openObligations') ? { openObligations: source.openObligations(task.id) } : {}),
    ...(include.has('reasons') ? { reasons: source.reasons(task) } : {}),
    ...(usage ? { usage } : {}),
    ...(wantsEstimates ? { estimateExamples: estimateCondition
      ? (source.estimates?.(estimateCondition) ?? estimateExamples(source, estimateCondition)) : null } : {}),
    ...(options.runs === undefined ? {} : { runs: latest(source.runs.filter(item => item.taskId === task.id)
      .sort(compareRunIds), options.runs).map(taskGetRunOf) }),
    errors: source.errors,
  };
}

type TaskListOptions = { under?: string; depth?: number; text?: string;
  in?: readonly TaskSearchPlace[]; limit?: number; cursor?: string;
  state?: readonly (TaskState | 'all')[]; kind?: TaskKind; all?: boolean };

/** Match one field at a time, so a query cannot span two different facts. */
export function matchesTaskText(text: string, fields: readonly string[]): boolean {
  const needle = text.toLocaleLowerCase();
  return fields.some(value => value.toLocaleLowerCase().includes(needle));
}

/** The first line of `source` with `text` in it (matched as matchesTaskText), cut to about 80 characters around it. */
export function lineInText(text: string, source: string): string {
  const needle = text.toLocaleLowerCase();
  const line = source.split('\n').find(each => each.toLocaleLowerCase().includes(needle))?.trim() ?? '';
  const from = Math.max(0, line.toLocaleLowerCase().indexOf(needle) - 30);
  return `${from > 0 ? '…' : ''}${line.slice(from, from + 80)}${from + 80 < line.length ? '…' : ''}`;
}

export function taskListView(source: Pick<ControlSource, 'tasks' | 'tree' | 'errors'> & { contents?: TaskListContents }, options: TaskListOptions = {},
  readExtra?: (tasks: SearchTask[], found: TaskTextMatches, errors: SearchError[]) => void) {
  if (options.under !== undefined && !source.tree.byId.has(options.under))
    throw new Problem(PROBLEM_CODE.notFound, 'Subtree root does not exist', undefined, { reason: { kind: 'subtree_root_does_not_exist' } });
  const ancestors = (id: string): ReturnType<ControlSource['tree']['ancestors']> | null => {
    try { return source.tree.ancestors(id); }
    catch (error) {
      // The source reports the broken relationship. Other positions remain usable.
      if (error instanceof Problem && (error.code === PROBLEM_CODE.parentUnavailable ||
        error.code === PROBLEM_CODE.conflict || error.code === PROBLEM_CODE.tooDeep)) return null;
      throw error;
    }
  };
  // Distance below --under (itself 0), or below the forest (a root Task is 1).
  const distance = (task: SourceTask): number | null => {
    if (options.under !== undefined && task.id === options.under) return 0;
    const path = ancestors(task.id);
    if (path === null) return null;
    if (options.under === undefined) return path.length + 1;
    const index = path.findIndex(ancestor => ancestor.id === options.under);
    return index < 0 ? null : index + 1;
  };
  const listed = new ProjectShelf(source.tree.tasks.filter(item => item.meta.kind === 'project')).listed;
  const scope = source.tasks.filter(task => {
    const steps = distance(task);
    return steps !== null && (options.depth === undefined || steps <= options.depth) &&
      (options.all || task.lifecycle === 'active' && listed.has(source.tree.owningProject(task.id)));
  });
  const inScope = new Set(scope.map(task => task.id));
  const candidates = scope.filter(task =>
    (options.kind === undefined || task.kind === options.kind) &&
    (options.state === undefined
      ? (Boolean(options.text) || task.state !== 'done')
      : (options.state.includes('all') || options.state.includes(task.state))));
  const errors = [...source.errors];
  const { contents } = source;
  const searchValues = (task: SourceTask) => contents?.mode === 'search' ? contents.values.get(task.id) : taskValues(task);
  const found = options.text ? new TaskTextMatches(options.text) : null;
  if (found) {
    for (const task of candidates) {
      found.add(task.id, { kind: 'title' }, task.title);
      const values = searchValues(task);
      if (values !== undefined) found.add(task.id, { kind: 'values' }, valuesText(values));
      found.add(task.id, { kind: 'id' }, task.id);
    }
    readExtra?.(candidates, found, errors);
  }
  const matching = candidates.filter(task => !found || found.matches.has(task.id));
  const selected = new Set(matching.map(task => task.id));
  const direct = new Set(selected);
  // Keep the path to each match visible, even when a parent is done or did not match --text or --kind.
  for (const id of direct) for (const ancestor of ancestors(id) ?? []) {
    if (inScope.has(ancestor.id)) selected.add(ancestor.id);
  }
  const positions = new Map(scope.filter(task => selected.has(task.id))
    .map(task => [task.id, distance(task)!]));
  const sortPosition = (a: CursorPosition, b: CursorPosition) => a.depth - b.depth || byTaskNumber(a, b);
  const visible = scope.filter(task => positions.has(task.id))
    .map(task => ({ task, position: { id: task.id, depth: positions.get(task.id)! } }))
    .sort((a, b) => sortPosition(a.position, b.position));
  const filter = filterFingerprint(options);
  const after = options.cursor === undefined ? null : readCursor(options.cursor, filter);
  const remaining = after === null ? visible : visible.filter(row => sortPosition(row.position, after) > 0);
  const page = remaining.slice(0, options.limit ?? 100);
  const omitted = remaining.length - page.length;
  return {
    tasks: page.map(({ task }) => {
      const summary = task.kind !== 'project' ? '' : projectSummary(contents?.mode === 'summary' ? contents.summaries.get(task.id)
        : (contents?.mode === 'search' ? contents.values.get(task.id) : task.values)?.[PROJECT_SUMMARY]);
      return { id: task.id, kind: task.kind, parentId: task.parentId, lifecycle: task.lifecycle, title: task.title, state: task.state,
        ...(summary ? { summary } : {}),
        ...(found && direct.has(task.id) ? { match: found.matches.get(task.id)! } : {}) };
    }),
    ...(omitted > 0 ? { omitted, cursor: Buffer.from(JSON.stringify({ ...page.at(-1)!.position, filter })).toString('base64url') } : {}),
    errors,
  };
}

type CursorPosition = { id: string; depth: number };
const cursorSchema = z.object({ id: z.string().regex(/^[TP][1-9][0-9]*$/), depth: z.number().int().min(0),
  filter: z.string().regex(/^[0-9a-f]{64}$/) }).strict();

function filterFingerprint(options: TaskListOptions): string {
  return createHash('sha256').update(JSON.stringify([
    options.under, options.depth, options.text, [...new Set(options.in)].sort(),
    [...new Set(options.state)].sort(), options.kind, !!options.all,
  ])).digest('hex');
}

function readCursor(encoded: string, filter: string): CursorPosition {
  let candidate: unknown;
  try { candidate = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')); }
  catch (cause) {
    throw new Problem(PROBLEM_CODE.invalidInput, 'Invalid task list cursor', undefined,
      { cause, reason: { kind: 'validation_error' }, issues: [{ path: 'cursor', code: 'invalid_value', message: 'Invalid task list cursor' }] });
  }
  const cursor = cursorSchema.safeParse(candidate);
  if (!cursor.success || cursor.data.filter !== filter) {
    const message = 'Cursor requires the same task list filters';
    throw new Problem(PROBLEM_CODE.invalidInput, message, undefined,
      { reason: { kind: 'validation_error' }, issues: [{ path: 'cursor', code: 'invalid_value', message }] });
  }
  return cursor.data;
}
