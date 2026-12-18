import { launchModelAndEffort } from '@alpacawork/contract/agent-adapters';
import { decisionAt } from '../control/result-decisions.js';
import { decisionEntries } from '../control/recorded-verdicts.js';
import type { AnalysisJudgment, AnalysisUnitValues, AnalysisWaitKind } from '@alpacawork/contract/analysis';
import { isReviewMark, runUsage, runUsageMs, runUsageSource, runUsageTokens, totalTokenCounters, type RunContribution } from '@alpacawork/contract';
import type { RunRecord, RunUsage } from '@alpacawork/contract/run';
import { isRequestLog, speaksForUser, type TaskState, type TaskBaseState } from '@alpacawork/raw';
import type { TaskLog } from '@alpacawork/raw/task-log-schema';
import { asksToAccept, questionReplacement, questionsOf } from '@alpacawork/raw/questions';
import type { AnswerParts, TakenReason } from '@alpacawork/raw';

export type Interval = { from: number; to: number };
export type Clock = AnalysisUnitValues['time'];
export const emptyClock = (): Clock => ({ review: 0, answer: 0, ai: 0, other: 0 });
export const iso = (ms: number) => new Date(ms).toISOString();
const normalized = (time: string) => iso(Date.parse(time));
export const shareOf = (passed: number, accepted: number) => accepted < 10 ? null : passed / accepted;

/** What of a Run the counting reads: its owner, its launch choices, its times, whether it started and its usage. */
export type RunEvidence = Pick<RunRecord, 'id' | 'task' | 'role' | 'agent' | 'session' | 'state' | 'created_at' | 'started_at' | 'ended_at'> & {
  launch: { adapter: string; values: Readonly<Record<string, unknown>> };
  pids: { agent: number | null }; usage: Pick<RunUsage, 'run' | 'includesEarlier'> | null;
};
export type ModelRun = { id: string; agent: string; model: string | null; effort: string | null };
export type Launch = RunContribution & ModelRun & {
  task: string; role: RunRecord['role']; provider: string; session: string | null;
};

export function launchOf(run: RunEvidence): Launch | null {
  const usage = runUsage(runUsageSource(run));
  if (!usage) return null;
  return { ...usage, task: run.task, ...modelRun(run),
    role: run.role, provider: run.session?.provider ?? run.launch.adapter, session: run.session?.id ?? null };
}

export const conversationKey = (run: Launch) => run.session ? JSON.stringify([run.provider, run.session]) : undefined;

/** The earliest launch in one conversation, breaking ties by Run number. */
export function firstLaunch(launches: Iterable<Launch>) {
  let first: Launch | undefined;
  for (const run of launches) {
    if (!first || run.started < first.started ||
      (run.started === first.started && Number(run.id.slice(1)) < Number(first.id.slice(1)))) first = run;
  }
  return first;
}

export function modelRun(run: Pick<RunEvidence, 'id' | 'agent' | 'launch'>): ModelRun {
  const { modelId: model, effort } = launchModelAndEffort(run.launch);
  return { id: run.id, agent: run.agent, model, effort };
}

export { prLinks } from '../references.js';

/** The minimal TaskLog fields needed by analysis state, rework, clock, and review-round rules. */
export type AnalysisLogEntry = Pick<
  TaskLog,
  'id' | 'at' | 'kind' | 'actor' | 'fromState' | 'toState' | 'stage' | 'causeAt' | 'originCauseId' | 'answers' | 'decisions'
>;

const instruction = (entry: AnalysisLogEntry) => entry.kind === 'request_accepted' && !entry.answers && speaksForUser(entry.actor);
export const sendBack = (entry: AnalysisLogEntry) => entry.kind === 'review_sent_back' && speaksForUser(entry.actor);

export type Acceptance = 'withoutChoiceOrCorrection' | 'withChoiceWithoutCorrection' | 'corrected' | 'sentBack';
/** The one acceptance classification at first acceptance, shared by core measurements, outcomes and lists. */
export function acceptanceCategory(accepted: boolean, sendBackBeforeAcceptance: boolean,
  correctedBeforeAcceptance: boolean, choiceAsked: boolean): Acceptance | null {
  if (!accepted) return null;
  if (sendBackBeforeAcceptance) return 'sentBack';
  if (correctedBeforeAcceptance) return 'corrected';
  return choiceAsked ? 'withChoiceWithoutCorrection' : 'withoutChoiceOrCorrection';
}
export const withoutCorrection = (category: Acceptance | null) =>
  category === 'withoutChoiceOrCorrection' || category === 'withChoiceWithoutCorrection';
const accepts = (entry: AnalysisLogEntry) => entry.toState === 'done' && entry.fromState !== 'done' &&
  speaksForUser(entry.actor) && (entry.kind === 'review_approved' ||
    entry.kind === 'reported' && (entry.stage ? entry.stage.action === 'report_done' : entry.fromState !== 'held'));

type InstructionResponse = { id: string; at: number };
export const isCorrection = (code: string | undefined) => code === 'fix' || code === 'redo';

/** A question to the user and the recorded facts about how it closed. */
export type UserQuestion = {
  id: string; from: number; to: number | null; answered: boolean; accept: boolean;
  replacedBy: string | null; parts: AnswerParts | null;
  /** A user's instruction in place of an answer, including a late reply naming a withdrawn question. */
  instructionResponse?: InstructionResponse;
  correction?: boolean;
  /** Item by item (in order, from 1), whether the asker recommended one of its choices. */
  recommends: boolean[];
};
/** Whether a question asks to take a result as it is: any item the asker marked `accept`. */
export function questionKind(decide: readonly Readonly<Record<string, unknown>>[]) {
  return { accept: asksToAccept(decide) };
}

export function userQuestions(log: readonly TaskLog[]): UserQuestion[] {
  const requests = new Map<string, TaskLog>(), replies = new Map<string, TaskLog>();
  for (const entry of log) {
    if (isRequestLog(entry.kind)) requests.set(entry.id, entry);
    if (entry.kind === 'request_accepted' && entry.answers && speaksForUser(entry.actor) && !replies.has(entry.answers))
      replies.set(entry.answers, entry);
  }
  return questionsOf(log).flatMap(question => {
    const { asked, closing } = question;
    if (asked.askedTo !== null) return [];
    const replacement = questionReplacement(closing, id => requests.get(id));
    const response = closing?.kind !== 'question_withdrawn' ? undefined
      : replacement && instruction(replacement) ? replacement : replies.get(asked.id);
    const answered = closing?.kind === 'answered' && speaksForUser(closing.actor);
    const correction = isCorrection((answered ? decisionAt(closing) : response && decisionAt(response))?.taken.code);
    return [{
      id: asked.id, from: Date.parse(asked.at), to: closing === null ? null : Date.parse(closing.at),
      answered, ...questionKind(asked.decide), replacedBy: replacement?.id ?? null,
      ...(response && { instructionResponse: { id: response.id, at: Date.parse(response.at) } }),
      ...(correction && { correction: true }),
      parts: closing?.kind === 'answered' ? closing.answerParts ?? null : null,
      recommends: asked.decide.map(item => Array.isArray(item.decide_choices) && item.decide_choices.some(choice =>
        !!choice && typeof choice === 'object' && !!String((choice as Record<string, unknown>).decide_choice_recommended ?? '').trim())),
    }];
  });
}

export type Judgment = { kind: AnalysisJudgment; at: number };

/** The user's judgments on one task, dated by each action, including those taken after a task was reopened. */
export function userJudgments(log: readonly TaskLog[], questions: readonly UserQuestion[]): Judgment[] {
  const judgments: Judgment[] = [];
  for (const question of questions) {
    const at = question.answered ? question.to : question.instructionResponse?.at ?? null;
    if (at !== null) judgments.push({ kind: 'answers', at });
  }
  for (const entry of log) {
    if (accepts(entry)) judgments.push({ kind: 'accepts', at: Date.parse(entry.at) });
    else if (sendBack(entry)) judgments.push({ kind: 'sendBacks', at: Date.parse(entry.at) });
    else if (entry.kind === 'reported' && entry.stage?.action !== 'unhold' && speaksForUser(entry.actor) &&
      (entry.toState === 'stopped' || entry.toState === 'held') && entry.fromState !== entry.toState)
      judgments.push({ kind: 'stops', at: Date.parse(entry.at) });
  }
  return judgments;
}

/** The unit's request time: its first user instruction, else its creation, else the given time. */
export function requestedAtOf(log: readonly AnalysisLogEntry[], createdAt: string) {
  return normalized(log.find(instruction)?.at ?? log.find(entry => entry.kind === 'created')?.at ?? createdAt);
}

/** Whether a user's fix or redo decision was recorded between the request and the acceptance. */
export function hasCorrectionBeforeAcceptance(histories: readonly LaterHistory[], from: number, to: number, initialId: string | undefined) {
  return histories.some(history => history.decisions.some(decision => decision.at >= from && decision.at <= to &&
    decision.by === 'user' && decision.id !== initialId && isCorrection(decision.taken.code)));
}

/** The first acceptance or the most recent transition into the current terminal state. */
export function taskEnd(log: readonly AnalysisLogEntry[], state: TaskBaseState) {
  const acceptedIndex = log.findIndex(accepts);
  const acceptedAt = acceptedIndex < 0 ? null : normalized(log[acceptedIndex]!.at);
  let stoppedAt: string | null = null, doneAt: string | null = null;
  let base: TaskBaseState = 'todo';
  // A unit done without the user's acceptance (its owner reported it done) is dated by its last turn to done.
  if (!acceptedAt && (state === 'stopped' || state === 'done'))
    for (const entry of log) {
      const next: TaskBaseState = entry.stage?.baseState ?? (entry.toState === 'held' || !entry.toState ? base : entry.toState);
      if (next === state && base !== state) {
        if (state === 'stopped') stoppedAt = normalized(entry.causeAt ?? entry.at);
        else doneAt = normalized(entry.causeAt ?? entry.at);
      }
      base = next;
    }
  return { acceptedIndex, acceptedAt, stoppedAt, doneAt, finishedAt: acceptedAt ?? stoppedAt };
}

/**
 * How a unit went, from its own log and the user's questions of its whole subtree (`questions`). A review round is a
 * submit for review or a question to the user that asks to take a result as it is; an instruction that came in place of
 * the answer to such a question is rework, as an instruction at review is.
 */
export function taskOutcome(log: readonly AnalysisLogEntry[], state: TaskBaseState, createdAt: string,
  questions: readonly UserQuestion[] = [], corrected?: boolean) {
  const initial = log.find(instruction);
  const requestedAt = requestedAtOf(log, createdAt);
  const { acceptedIndex, acceptedAt, stoppedAt, doneAt, finishedAt } = taskEnd(log, state);
  const finishIndex = acceptedIndex < 0 ? log.length : acceptedIndex + 1;
  const stopTime = stoppedAt === null ? Infinity : Date.parse(stoppedAt);
  const finishTime = Date.parse(acceptedAt ?? stoppedAt ?? doneAt ?? '') || Infinity, requestTime = Date.parse(requestedAt);
  const reviews = log.slice(0, finishIndex).filter(entry => isReviewMark(entry) && Date.parse(entry.at) <= stopTime).length;
  // The questions asked while the unit was open, as its question count and its clocks read them.
  const open = questions.filter(question => question.from >= requestTime && question.from <= finishTime);
  const rounds = open.filter(question => question.accept);
  const responses = rounds.flatMap(question => question.instructionResponse ?? []);
  // Each replacing instruction counts once, wherever under the unit it was given: at review, or after acceptance when
  // it came after the acceptance.
  const acceptTime = acceptedAt === null ? Infinity : Date.parse(acceptedAt);
  const replacing = new Map(responses.map(({ id, at }) => [id, at > acceptTime]));
  let nextTransition: AnalysisLogEntry | undefined;
  const instructions = { sendBacks: 0, instructionsAtReview: 0, instructionsAfterAccept: 0, instructionsDuringWork: 0 };
  /** The records counted as rework, each once: the counts above are their numbers by kind. */
  const rework: { id: string; kind: 'sendBack' | 'atReview' | 'afterAccept' }[] = [];
  // Walk backward so each instruction sees its first subsequent state transition.
  for (let index = log.length - 1; index >= 0; index--) {
    const entry = log[index]!;
    if (sendBack(entry)) { instructions.sendBacks++; rework.push({ id: entry.id, kind: 'sendBack' }); }
    if (instruction(entry) && !replacing.has(entry.id)) {
      const seen = nextTransition?.kind === 'linked' && nextTransition.originCauseId === entry.id
        ? nextTransition.fromState : entry.fromState;
      if (acceptedIndex >= 0 && index > acceptedIndex) { instructions.instructionsAfterAccept++; rework.push({ id: entry.id, kind: 'afterAccept' }); }
      else if (seen === 'waiting') { instructions.instructionsAtReview++; rework.push({ id: entry.id, kind: 'atReview' }); }
      else if (entry !== initial && (seen === 'doing' || seen === 'todo' || seen === 'held')) instructions.instructionsDuringWork++;
    }
    if (entry.toState !== null) nextTransition = entry;
  }
  for (const [id, after] of replacing) {
    if (after) instructions.instructionsAfterAccept++; else instructions.instructionsAtReview++;
    rework.push({ id, kind: after ? 'afterAccept' : 'atReview' });
  }
  const correctedAtAcceptance = acceptedAt !== null && (corrected ?? (
    open.some(question => question.correction) ||
    log.some(entry => entry.id !== initial?.id && (entry.decisions ?? []).some(decision =>
      decision.actor !== 'agent' && isCorrection(decision.taken.code) &&
      Date.parse(decision.at) >= requestTime && Date.parse(decision.at) <= acceptTime))));
  const acceptance = acceptanceCategory(acceptedAt !== null,
    acceptedIndex >= 0 && log.slice(0, acceptedIndex).some(sendBack), correctedAtAcceptance,
    open.some(question => !question.accept));
  const passed = withoutCorrection(acceptance);
  return { requestedAt, acceptedAt, acceptedIndex, stoppedAt, doneAt, finishedAt, passed, acceptance,
    submits: reviews + rounds.length, instructions, rework,
    leadMs: acceptedAt === null ? null : Math.max(0, Date.parse(acceptedAt) - Date.parse(requestedAt)),
    outcome: acceptedAt ? passed ? 'passed' as const : 'reworked' as const : stoppedAt ? 'stopped' as const
      : doneAt ? 'doneUnaccepted' as const : null };
}
export type Outcome = ReturnType<typeof taskOutcome>;

/**
 * The last time a task ended (became done or stopped, its acceptance included) at or before `now`, or null when it never
 * did: a task reopened after it ended waits again from there, not from its first end.
 */
export function lastEndedAt(log: readonly AnalysisLogEntry[], now: number): number | null {
  let base: TaskBaseState = 'todo', last: number | null = null;
  for (const entry of log) {
    const next: TaskBaseState = entry.stage?.baseState ?? (entry.toState === 'held' || !entry.toState ? base : entry.toState);
    const at = Date.parse(entry.causeAt ?? entry.at);
    if ((next === 'done' || next === 'stopped') && next !== base && at <= now) last = at;
    base = next;
  }
  return last;
}

export type LaterInstruction = { readonly id: string; readonly at: number };
export type LaterDecision = {
  readonly id: string; readonly at: number; readonly isRequest: boolean;
  readonly by: 'user' | 'ai'; readonly taken: TakenReason;
};
export type LaterHistory = {
  readonly initial: LaterInstruction | null;
  readonly instructions: readonly LaterInstruction[];
  readonly decisions: readonly LaterDecision[];
};

const EMPTY_STRINGS: readonly string[] = [];
const EMPTY_TIMELINE: readonly AnalysisLogEntry[] = [];
const EMPTY_QUESTIONS: readonly UserQuestion[] = [];
const EMPTY_JUDGMENTS: readonly Judgment[] = [];
const EMPTY_LATER_INSTRUCTIONS: readonly LaterInstruction[] = [];
const EMPTY_LATER_DECISIONS: readonly LaterDecision[] = [];
const EMPTY_LATER: LaterHistory = { initial: null, instructions: EMPTY_LATER_INSTRUCTIONS, decisions: EMPTY_LATER_DECISIONS };

export function laterHistoryOf(log: readonly TaskLog[]): LaterHistory {
  if (!log.length) return EMPTY_LATER;
  const first = log.find(instruction);
  const instructions: LaterInstruction[] = [];
  for (const entry of log) {
    if (instruction(entry) || sendBack(entry)) instructions.push({ id: entry.id, at: Date.parse(entry.at) });
  }
  const decisions: LaterDecision[] = [];
  for (const { entry, fact, taken } of decisionEntries(log)) {
    decisions.push({
      id: entry.id,
      at: Date.parse(fact.at),
      isRequest: isRequestLog(entry.kind),
      by: fact.actor === 'agent' ? 'ai' : 'user',
      taken,
    });
  }
  if (!first && !instructions.length && !decisions.length) return EMPTY_LATER;
  return {
    initial: first ? { id: first.id, at: Date.parse(first.at) } : null,
    instructions: instructions.length ? instructions : EMPTY_LATER_INSTRUCTIONS,
    decisions: decisions.length ? decisions : EMPTY_LATER_DECISIONS,
  };
}

/** Later user instructions provide the coverage count; both people and agents can record decisions. */
export function laterInstructionsFrom(root: LaterHistory, histories: readonly LaterHistory[]) {
  const initial = root.initial, counted = new Set<string>();
  const since = initial ? initial.at : -Infinity;
  const decisions: { by: 'user' | 'ai'; taken: TakenReason }[] = [];
  const classified = new Set<string>();
  for (const history of histories) {
    for (const entry of history.instructions)
      if (entry.at >= since && entry.id !== initial?.id) counted.add(entry.id);
    for (const decision of history.decisions) {
      if (decision.at < since || decision.id === initial?.id) continue;
      if (decision.isRequest) classified.add(decision.id);
      if (decision.taken.code !== 'continue') decisions.push({ by: decision.by, taken: decision.taken });
    }
  }
  return { count: counted.size, unclassifiedInstructions: [...counted].filter(id => !classified.has(id)).length, decisions };
}

const compactLogEntry = (entry: TaskLog): AnalysisLogEntry => ({
  id: entry.id,
  at: entry.at,
  kind: entry.kind,
  actor: entry.actor,
  fromState: entry.fromState,
  toState: entry.toState,
  ...(entry.stage !== undefined ? { stage: entry.stage } : {}),
  ...(entry.causeAt !== undefined ? { causeAt: entry.causeAt } : {}),
  ...(entry.originCauseId !== undefined ? { originCauseId: entry.originCauseId } : {}),
  ...(entry.answers !== undefined ? { answers: entry.answers } : {}),
});

/** Compact per-task history facts retained by FactsCache instead of full TaskLog records. */
export type TaskHistorySummary = {
  readonly timeline: readonly AnalysisLogEntry[];
  readonly questions: readonly UserQuestion[];
  readonly judgments: readonly Judgment[];
  readonly later: LaterHistory;
  readonly memberPlacements: readonly string[];
};

export const EMPTY_TASK_HISTORY: TaskHistorySummary = {
  timeline: EMPTY_TIMELINE,
  questions: EMPTY_QUESTIONS,
  judgments: EMPTY_JUDGMENTS,
  later: EMPTY_LATER,
  memberPlacements: EMPTY_STRINGS,
};

export function summarizeTaskLog(log: readonly TaskLog[]): TaskHistorySummary {
  if (!log.length) return EMPTY_TASK_HISTORY;
  const timeline: AnalysisLogEntry[] = [];
  const members = new Set<string>();
  for (const entry of log) {
    timeline.push(compactLogEntry(entry));
    if (entry.placementEffect === 'member' && entry.placementId) members.add(entry.placementId);
  }
  const questions = userQuestions(log);
  const judgments = userJudgments(log, questions);
  const later = laterHistoryOf(log);
  return {
    timeline,
    questions: questions.length ? questions : EMPTY_QUESTIONS,
    judgments: judgments.length ? judgments : EMPTY_JUDGMENTS,
    later,
    memberPlacements: members.size ? [...members] : EMPTY_STRINGS,
  };
}

export function unitMarks(log: readonly AnalysisLogEntry[], from: number, to: number): AnalysisUnitValues['marks'] {
  return log.flatMap((entry): AnalysisUnitValues['marks'] => {
    const at = Date.parse(entry.at);
    if (at <= from || at > to) return [];
    return instruction(entry) || sendBack(entry) ? [{ at: iso(at), kind: sendBack(entry) ? 'sendBack' : 'instruction' }] : [];
  });
}

type Boundary = { state?: TaskState; questions: number; own: number; accepting: number; runs: number };
type ClockPart = Interval & { part: keyof Clock; state: TaskState; askingOwn: number; since: number | null };

function* clockParts(log: readonly AnalysisLogEntry[], own: readonly UserQuestion[], descendants: readonly UserQuestion[],
  runs: readonly Launch[], from: number, to: number, now: number): Generator<ClockPart> {
  if (to <= from) return;
  const cuts = new Map<number, Boundary>();
  const at = (t: number) => {
    const previous = cuts.get(t);
    if (previous) return previous;
    const value = { questions: 0, own: 0, accepting: 0, runs: 0 };
    cuts.set(t, value);
    return value as Boundary;
  };
  const add = (interval: Interval, kind: 'questions' | 'own' | 'accepting' | 'runs') => {
    const start = Math.max(from, interval.from), end = Math.min(to, interval.to);
    if (start < end) { at(start)[kind]++; at(end)[kind]--; }
  };
  at(from); at(to);
  let transition = from;
  for (const entry of log) {
    if (entry.toState === null) continue;
    transition = Math.max(transition, Date.parse(entry.at));
    if (transition >= to) break;
    at(transition).state = entry.stage ? entry.stage.hold ? 'held' : entry.stage.baseState : entry.toState;
  }
  for (const question of own) add({ from: question.from, to: question.to ?? to }, 'own');
  for (const question of descendants) add({ from: question.from, to: question.to ?? to }, 'questions');
  for (const question of [...own, ...descendants])
    if (question.accept) add({ from: question.from, to: question.to ?? to }, 'accepting');
  for (const run of runs) add({ from: run.started, to: run.started + runUsageMs(run, now) }, 'runs');
  const ordered = [...cuts].sort(([a], [b]) => a - b);
  let state: TaskState = 'todo', asking = 0, askingOwn = 0, accepting = 0, active = 0;
  let since: number | null = null;
  for (let i = 0; i + 1 < ordered.length; i++) {
    const [start, point] = ordered[i]!, end = ordered[i + 1]![0];
    state = point.state ?? state;
    asking += point.questions; askingOwn += point.own; accepting += point.accepting; active += point.runs;
    // A question asking to take a result as it is is a review, as a submit for review is.
    const part = state === 'waiting' ? 'review' : state !== 'doing' ? 'other'
      : accepting > 0 ? 'review' : asking + askingOwn > 0 ? 'answer' : active > 0 ? 'ai' : 'other';
    since = part === 'review' || part === 'answer' ? since ?? start : null;
    yield { from: start, to: end, part, state, askingOwn, since };
  }
}

/** AI time in the tail of the same wall clock used for the accepted task's total. */
export function aiTimeAfter(log: readonly AnalysisLogEntry[], own: readonly UserQuestion[], descendants: readonly UserQuestion[],
  runs: readonly Launch[], from: number, to: number, after: number) {
  let ms = 0;
  for (const part of clockParts(log, own, descendants, runs, from, to, to))
    if (part.part === 'ai' && part.to > after) ms += part.to - Math.max(part.from, after);
  return ms;
}

export function clocks(log: readonly AnalysisLogEntry[], own: readonly UserQuestion[], descendants: readonly UserQuestion[],
  runs: readonly Launch[], from: number, to: number, now: number) {
  const time = emptyClock(), band: AnalysisUnitValues['band'] = [], waits: Interval[] = [];
  for (const { from: start, to: end, part, state, askingOwn, since } of clockParts(log, own, descendants, runs, from, to, now)) {
    time[part] += end - start;
    if (since !== null) {
      const last = waits.at(-1);
      if (last?.from === since) last.to = end;
      else waits.push({ from: since, to: end });
    }
    const kind = state === 'waiting' || state === 'doing' && askingOwn > 0 ? 'yours' : state === 'doing' ? 'doing' : 'paused';
    const previous = band.at(-1);
    if (previous?.kind === kind) previous.to = iso(end);
    else band.push({ from: iso(start), to: iso(end), kind });
  }
  return { time, band, waits };
}

/** Half-open wait segments. A change of wait kind keeps the start of the uninterrupted wait. */
export type UserWait = Interval & { kind: AnalysisWaitKind; since: number };

export function userWaits(log: readonly AnalysisLogEntry[], own: readonly UserQuestion[], descendants: readonly UserQuestion[],
  from: number): UserWait[] {
  const waits: UserWait[] = [];
  for (const { from: start, to, part, since } of clockParts(log, own, descendants, [], from, Infinity, Infinity)) {
    if (since === null || part !== 'review' && part !== 'answer') continue;
    const last = waits.at(-1);
    if (last?.to === start && last.kind === part) last.to = to;
    else waits.push({ from: start, to, kind: part, since });
  }
  return waits;
}

/**
 * A unit's review rounds as time and tokens (`analysis task` rounds, and the accepted tasks' first and later rounds): a
 * round is the work up to one review (a submit for review or a question asking to take a result, as `submits` counts
 * them) and the wait until the user answered it, withdrew it or sent it back (a hold in review keeps it open). The first
 * round starts at the request, each next one where the one before closed, and the last runs until the unit finished (or
 * `now`). A launch counts toward the round it started in, with all its tokens; one started after the end, toward none.
 */
export type Round = { from: number; to: number; tokens: number };
export function reviewRounds(log: readonly AnalysisLogEntry[], questions: readonly UserQuestion[], launches: readonly Launch[],
  from: number, to: number): Round[] {
  const closes: number[] = [];
  log.forEach((entry, index) => {
    const at = Date.parse(entry.at);
    if (!isReviewMark(entry) || at < from || at > to) return;
    // A hold and its release while in review keep the review open; it closes when the task leaves review otherwise.
    const leaving = log.slice(index + 1).find(later => later.toState !== null && later.toState !== 'waiting' && later.toState !== 'held');
    closes.push(leaving ? Date.parse(leaving.at) : to);
  });
  for (const question of questions)
    if (question.accept && question.from >= from && question.from <= to) closes.push(question.instructionResponse?.at ?? question.to ?? to);
  // The last round runs on to the end: what follows the last review's answer (the acceptance) is part of it.
  const ends = [...new Set(closes.map(at => Math.min(to, Math.max(from, at))))].sort((a, b) => a - b);
  if (ends.length) ends[ends.length - 1] = to; else ends.push(to);
  const rounds: Round[] = [];
  let start = from;
  for (const end of ends) {
    if (end <= start && rounds.length) continue;
    rounds.push({ from: start, to: end, tokens: 0 });
    start = end;
  }
  // A Run started after the unit finished (work after its acceptance) is in no round.
  for (const run of launches) {
    const tokens = runUsageTokens(run);
    if (!tokens || run.started >= to) continue;
    let round = rounds[0]!;
    for (const each of rounds) if (run.started >= each.from) round = each;
    round.tokens += totalTokenCounters(tokens);
  }
  return rounds;
}

export function median(values: number[]) {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  const index = Math.floor(values.length / 2);
  return values.length % 2 ? values[index]! : (values[index - 1]! + values[index]!) / 2;
}
