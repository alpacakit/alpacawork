import { isRequestLog, type TaskLog } from '@alpacawork/raw';
import type { TakenReason } from '@alpacawork/raw/reasons';
import type { StoredReturn } from '@alpacawork/runs';
import { adoptedReview, reviewAdoptions } from './action-reasons.js';
import { taskClosureAfter } from './return-rules.js';

/** The continuation still carrying the answer, or the last instance that took it in. */
export function answerWakeRequest(row: StoredReturn): [answer: string, request: string] | undefined {
  if (row.outcome !== 'answer' || !row.causeLogId) return undefined;
  for (let index = row.deliveries.length - 1; index >= 0; index--) {
    const delivery = row.deliveries[index]!;
    if (delivery.releasedAt === null || delivery.receivedAt !== null) return [row.causeLogId, delivery.wakeRequestId];
  }
  return undefined;
}

type Decision = { taken: TakenReason; entry: TaskLog; task: string; subject: string | null; question: TaskLog | undefined };
export type VerdictRequest = { authorTask?: string | null; resultRun?: string | null; task?: string; at?: number };

type DecisionEntry = { entry: TaskLog; taken: TakenReason; approvedRun?: string; question?: TaskLog };
const byLog = new WeakMap<readonly TaskLog[], readonly DecisionEntry[]>();
function entriesOf(log: readonly TaskLog[]): readonly DecisionEntry[] {
  let held = byLog.get(log);
  if (!held) {
    const approvals = reviewAdoptions(log), entries: DecisionEntry[] = [];
    const questions = new Map<string, TaskLog>();
    for (const entry of log) {
      if (entry.kind === 'asked') questions.set(entry.id, entry);
      const approval = approvals.get(entry.id);
      const taken = entry.reason?.taken ?? (approval && adoptedReview(null));
      if (taken) {
        const questionId = entry.kind === 'answered' ? entry.questionId : entry.answers;
        entries.push({ entry, taken, approvedRun: approval?.run ?? undefined, question: questionId ? questions.get(questionId) : undefined });
      }
    }
    held = entries;
    byLog.set(log, held);
  }
  return held;
}

/** A decision can name either the returned Run or the request that brought back its result. */
export function recordedVerdicts(tasks: readonly { id: string; log: readonly TaskLog[] }[], requestOf: (id: string) => VerdictRequest | undefined) {
  const decisions = new Map<string, Decision>();
  const unbound: Decision[] = [];
  const latest = new Map<string | null, number>();
  const logs = new Map(tasks.map(({ id, log }) => [id, log]));
  const witnesses = new Map<string, string | undefined>();
  function resultRun(id: string, request: VerdictRequest | undefined) {
    if (request?.resultRun) return request.resultRun;
    if (request?.authorTask !== null || request.task === undefined || request.at === undefined) return undefined;
    if (!witnesses.has(id)) {
      // Requests from a person close in History without creating a return to a Task.
      const log = logs.get(request.task);
      witnesses.set(id, log && taskClosureAfter(log, request.at)?.entry.runId);
    }
    return witnesses.get(id);
  }
  for (const { id: task, log } of tasks) for (const { entry, taken, approvedRun, question } of entriesOf(log)) {
    const judged = taken.of !== null && !question ? requestOf(taken.of) : undefined;
    const reviewed = entry.kind === 'review_sent_back' ? entry.runId : undefined;
    const witnessed = taken.of !== null ? resultRun(taken.of, judged) : undefined;
    const subject = approvedRun ?? reviewed ?? witnessed ?? taken.of;
    const decision = { entry, taken, subject, task, question };
    const at = Date.parse(entry.at);
    if (subject === null) unbound.push(decision);
    else if (at >= Date.parse(decisions.get(subject)?.entry.at ?? entry.at)) decisions.set(subject, decision);
    const seat = question ? question.askedTo ?? null :
      ((isRequestLog(entry.kind) ? requestOf(entry.id) : undefined) ?? judged)?.authorTask ?? null;
    latest.set(seat, Math.max(latest.get(seat) ?? 0, at));
  }
  return {
    latest,
    *entries() { yield* decisions.values(); yield* unbound; },
    of(run: { id: string; request: string; supersededBy?: string | null }): Decision | undefined {
      const decision = decisions.get(run.id);
      if (run.supersededBy) return decision?.question ? decision : undefined;
      return decision ?? (resultRun(run.request, requestOf(run.request)) ? undefined : decisions.get(run.request));
    },
  };
}
