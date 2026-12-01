import { isRequestLog, type TaskLog } from '@alpacawork/raw';
import type { TakenReason } from '@alpacawork/raw/reasons';
import { isReviewMark, reviewInvalidatedBy } from '@alpacawork/contract';
import { carrierOf, compareRunIds, type RunRecord } from '@alpacawork/contract/run';
import type { StoredReturn } from '@alpacawork/runs';
import { returnIdOf } from './return-rules.js';

type Answer = { entry: TaskLog; askedAt: string; question: { id: string; title: string; askedTo: string | null }; run: string };
const byLog = new WeakMap<readonly TaskLog[], ReadonlyMap<string, Answer>>();

/** Each answer is a separate event, including a later reply to the same question. */
export function resultAnswers(log: readonly TaskLog[]) {
  const held = byLog.get(log);
  if (held) return held;
  const questions = new Map<string, TaskLog>(), answers = new Map<string, Answer>();
  for (const entry of log) {
    if (entry.kind === 'asked') questions.set(entry.id, entry);
    if (!entry.reason?.taken && !entry.reason?.answerDeferred) continue;
    const id = entry.kind === 'answered' ? entry.questionId : isRequestLog(entry.kind) ? entry.answers : undefined;
    const asked = id ? questions.get(id) : undefined;
    if (asked?.runId && asked.askedTo !== undefined)
      answers.set(entry.id, { entry, askedAt: asked.at, question: { id: asked.id, title: asked.title ?? '', askedTo: asked.askedTo }, run: asked.runId });
  }
  if (Object.isFrozen(log)) byLog.set(log, answers);
  return answers;
}

/** Read only the delivery records these open answers can use, at the caller's read point. */
export function answerNotices(answers: Iterable<Answer>, read: (ids: string[]) => StoredReturn[]) {
  const ids = [...answers].flatMap(({ entry }) => entry.kind === 'answered'
    ? [returnIdOf({ causeLogId: entry.id, outcome: 'answer' })] : []);
  return new Map(ids.length ? read(ids).map(row => [row.causeLogId, row]) : []);
}

type Run = Pick<RunRecord, 'id' | 'requestId' | 'state' | 'into' | 'supersededBy'>;
type AnswerReturn = Pick<StoredReturn, 'deliveries'> | null | undefined;

/** An open answer rides a delivered return; a late answer is itself an instruction. */
export function answerReceipts<R extends Run>(runs: Iterable<R>, returnOf: (answer: string) => AnswerReturn) {
  const byId = new Map<string, R>(), byRequest = new Map<string, R>();
  for (const run of runs) {
    byId.set(run.id, run);
    const previous = byRequest.get(run.requestId);
    if (!previous || compareRunIds(previous, run) < 0) byRequest.set(run.requestId, run);
  }
  const requestRun = (id: string) => {
    const run = byRequest.get(id);
    return run && carrierOf(run, id => byId.get(id));
  };
  return {
    byId, requestRun,
    received(answer: Answer) {
      const { entry } = answer;
      if (entry.kind !== 'answered') return requestRun(entry.id);
      const deliveries = returnOf(entry.id)?.deliveries ?? [];
      for (let i = deliveries.length - 1; i >= 0; i--) {
        const delivery = deliveries[i]!;
        if (delivery.releasedAt === null || delivery.receivedAt !== null) return requestRun(delivery.wakeRequestId);
      }
      return undefined;
    },
  };
}

export type Decision = { taken: TakenReason; entry: TaskLog; answer?: Answer };
type Request = { authorTask?: string | null; resultRun?: string | null };

/** Approvals and their subject Runs, as recorded or identified by the submission they confirm. */
export function reviewAdoptions(log: readonly TaskLog[]): Map<string, { run: string | null }> {
  let submission: TaskLog | undefined;
  const approved = new Map<string, { run: string | null }>();
  for (const entry of log) {
    if (entry.kind === 'review_approved') {
      if (entry.runId !== undefined || submission && (entry.fromState === 'waiting' || entry.fromState === 'held'))
        approved.set(entry.id, { run: entry.runId ?? submission?.runId ?? null });
      submission = undefined;
    } else if (isReviewMark(entry)) submission = entry;
    else if (reviewInvalidatedBy(entry)) submission = undefined;
  }
  return approved;
}

export const adoptedReview = (request: string | null): TakenReason =>
  ({ code: 'adopted', cause: null, aspects: [], of: request });

type DecisionEntry = { entry: TaskLog; taken: TakenReason; approvedRun?: string; answer?: Answer };
const decisionsByLog = new WeakMap<readonly TaskLog[], readonly DecisionEntry[]>();
function entriesOf(log: readonly TaskLog[]): readonly DecisionEntry[] {
  const held = decisionsByLog.get(log);
  if (held) return held;
  const approvals = reviewAdoptions(log), answers = resultAnswers(log), entries: DecisionEntry[] = [];
  for (const entry of log) {
    const taken = entry.reason?.taken, approvedRun = approvals.get(entry.id)?.run;
    if (taken) entries.push({ entry, taken, answer: answers.get(entry.id) });
    if (approvedRun) entries.push({ entry, approvedRun, taken: adoptedReview(null) });
  }
  if (Object.isFrozen(log)) decisionsByLog.set(log, entries);
  return entries;
}

/** Ordinary verdicts retain their existing precedence. Answers always refer to the Run that asked. */
export function recordedVerdicts(tasks: Iterable<{ id: string; log: readonly TaskLog[] }>, requestOf: (id: string) => Request | undefined) {
  const onRequest = new Map<string, Decision>(), onRun = new Map<string, Decision>(), approvals = new Map<string, Decision>();
  const answers = new Map<string, Decision[]>(), latest = new Map<string | null, number>();
  const mark = (seat: string | null, at: string) => latest.set(seat, Math.max(latest.get(seat) ?? 0, Date.parse(at)));
  for (const { log } of tasks) for (const { entry, taken, approvedRun, answer } of entriesOf(log)) {
    const decision = { taken, entry, answer };
    if (answer) {
      const list = answers.get(answer.run) ?? [];
      list.push(decision);
      answers.set(answer.run, list);
      mark(answer.question.askedTo, entry.at);
    } else if (approvedRun) {
      approvals.set(approvedRun, decision);
      mark(null, entry.at);
    } else {
      const judged = taken.of !== null ? requestOf(taken.of) : undefined;
      if (judged?.resultRun) onRun.set(judged.resultRun, decision);
      else if (taken.of !== null) onRequest.set(taken.of, decision);
      mark(((isRequestLog(entry.kind) ? requestOf(entry.id) : undefined) ?? judged)?.authorTask ?? null, entry.at);
    }
  }
  return {
    latest, answers,
    of(run: { id: string; request: string; supersededBy?: string | null }): Decision | undefined {
      if (run.supersededBy) return undefined;
      return approvals.get(run.id) ?? onRun.get(run.id) ??
        (requestOf(run.request)?.resultRun ? undefined : onRequest.get(run.request));
    },
  };
}
