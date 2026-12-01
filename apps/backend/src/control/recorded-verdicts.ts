import { isRequestLog, type TaskLog } from '@alpacawork/raw';
import type { TakenReason } from '@alpacawork/raw/reasons';
import type { StoredReturn } from '@alpacawork/runs';
import { adoptedReview, reviewAdoptions } from './action-reasons.js';

export type Decision = { taken: TakenReason; entry: TaskLog; task: string; question?: TaskLog };
type Request = { authorTask?: string | null; resultRun?: string | null };

const answerQuestionId = (entry: TaskLog) => entry.kind === 'answered' ? entry.questionId : entry.answers;

type Answer = { entry: TaskLog; taken: TakenReason; question: TaskLog };
const answersByLog = new WeakMap<readonly TaskLog[], ReadonlyMap<string, Answer>>();
/** An answer judges a particular question, even when a Run asks several or later submits a result. */
export function answerVerdicts(log: readonly TaskLog[]) {
  let answers = answersByLog.get(log);
  if (!answers) {
    const questions = new Map<string, TaskLog>(), found = new Map<string, Answer>();
    for (const entry of log) {
      if (entry.kind === 'asked') questions.set(entry.id, entry);
      const taken = entry.reason?.taken, id = taken && answerQuestionId(entry);
      const question = id ? questions.get(id) : undefined;
      if (id && question?.runId && taken?.of === question.runId) found.set(id, { entry, taken, question });
    }
    answers = found;
    answersByLog.set(log, answers);
  }
  return answers;
}

/** A recorded answer decision for the same question, which may have been answered again. */
export function answerVerdictForEntry(answers: ReadonlyMap<string, Answer>, entry: TaskLog) {
  const id = answerQuestionId(entry), answer = id ? answers.get(id) : undefined;
  return answer && entry.reason?.taken?.of === answer.question.runId ? answer : undefined;
}

/** The continuation still carrying the answer, or the last instance that took it in. */
export function answerWakeRequest(row: StoredReturn): [answer: string, request: string] | undefined {
  if (row.outcome !== 'answer' || !row.causeLogId) return undefined;
  for (let i = row.deliveries.length - 1; i >= 0; i--) {
    const delivery = row.deliveries[i]!;
    if (delivery.releasedAt === null || delivery.receivedAt !== null) return [row.causeLogId, delivery.wakeRequestId];
  }
  return undefined;
}

type DecisionEntry = { entry: TaskLog; taken: TakenReason; approvedRun?: string; instruction?: true };
const byLog = new WeakMap<readonly TaskLog[], readonly DecisionEntry[]>();
function entriesOf(log: readonly TaskLog[]): readonly DecisionEntry[] {
  let held = byLog.get(log);
  if (!held) {
    const approvals = reviewAdoptions(log), entries: DecisionEntry[] = [];
    for (const entry of log) {
      const taken = entry.reason?.taken, approvedRun = approvals.get(entry.id)?.run;
      if (taken) entries.push({ entry, taken, ...(isRequestLog(entry.kind) ? { instruction: true } : {}) });
      if (approvedRun) entries.push({ entry, approvedRun, taken: adoptedReview(null) });
    }
    held = entries;
    byLog.set(log, held);
  }
  return held;
}

/** A decision can name either the returned Run or the request that brought back its result. */
export function recordedVerdicts(tasks: Iterable<{ id: string; log: readonly TaskLog[] }>, requestOf: (id: string) => Request | undefined) {
  const decisions = new Map<string, Decision>();
  const approvals = new Map<string, Decision>();
  const answers = new Map<string, Decision>();
  const latest = new Map<string | null, number>();
  const mark = (seat: string | null, at: string) => latest.set(seat, Math.max(latest.get(seat) ?? 0, Date.parse(at)));
  for (const { id: task, log } of tasks) {
    const answered = answerVerdicts(log);
    for (const [id, answer] of answered) answers.set(id, { ...answer, task });
    for (const { entry, taken, approvedRun, instruction } of entriesOf(log)) {
      if (answerVerdictForEntry(answered, entry)) continue;
      if (approvedRun) {
        approvals.set(approvedRun, { taken, entry, task });
        mark(null, entry.at);
      } else {
        const judged = taken.of !== null ? requestOf(taken.of) : undefined;
        if (taken.of !== null) decisions.set(judged?.resultRun ?? taken.of, { taken, entry, task });
        mark(((instruction ? requestOf(entry.id) : undefined) ?? judged)?.authorTask ?? null, entry.at);
      }
    }
  }
  return {
    latest, answers,
    of(run: { id: string; request: string; supersededBy?: string | null }): Decision | undefined {
      if (run.supersededBy) return undefined;
      return approvals.get(run.id) ?? decisions.get(run.id) ??
        (requestOf(run.request)?.resultRun ? undefined : decisions.get(run.request));
    },
  };
}
