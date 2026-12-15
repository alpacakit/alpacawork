import { type ResultDecision, type TaskLog } from '@alpacawork/raw';
import type { TakenReason } from '@alpacawork/raw/reasons';
import { decisionAt } from './result-decisions.js';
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
    const id = decisionAt(entry)?.question;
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

export type Decision = { fact: ResultDecision; taken: TakenReason; entry: TaskLog; answer?: Answer };
type Request = { resultRun?: string | null };

export function decisionEntries(log: readonly TaskLog[]): Decision[] {
  const answers = resultAnswers(log);
  return log.flatMap(anchor => (anchor.decisions ?? []).map(fact => ({
    fact, taken: fact.taken, entry: fact.source === anchor.id ? anchor : { ...anchor, id: fact.source, at: fact.at },
    answer: answers.get(fact.source),
  })));
}

/** Match once from the saved subject, using a saved request only where its result Run is unknown. */
export function recordedVerdicts(tasks: Iterable<{ id: string; log: readonly TaskLog[] }>, requestOf: (id: string) => Request | undefined) {
  return indexVerdicts([...tasks].flatMap(task => decisionEntries(task.log)), requestOf);
}

export type VerdictSubject = Pick<ResultDecision, 'at' | 'actorTask' | 'origin' | 'source' | 'subjectLog' | 'subjectRun' | 'subjectRequest'>;

export function indexVerdicts<D extends { fact: VerdictSubject; answer?: Pick<Answer, 'run'> }>(
  decisions: D[], requestOf: (id: string) => Request | undefined,
) {
  const onRequest = new Map<string, D>(), onRun = new Map<string, D>(), onReport = new Map<string, D>();
  const approvals = new Map<string, D>();
  const bySource = new Map<string, D>(), answers = new Map<string, D[]>(), latest = new Map<string | null, number>();
  decisions.sort((a, b) => Date.parse(a.fact.at) - Date.parse(b.fact.at));
  for (const decision of decisions) {
    const { fact, answer } = decision;
    const at = Date.parse(fact.at);
    latest.set(fact.actorTask, Math.max(latest.get(fact.actorTask) ?? 0, at));
    if (fact.origin !== 'own_done') bySource.set(fact.source, decision);
    if (answer) {
      const list = answers.get(answer.run) ?? [];
      list.push(decision);
      answers.set(answer.run, list);
      continue;
    }
    if (fact.subjectLog) onReport.set(fact.subjectLog, decision);
    const run = fact.subjectRun ?? (fact.subjectRequest ? requestOf(fact.subjectRequest)?.resultRun : null);
    if (run) (fact.origin === 'review' ? approvals : onRun).set(run, decision);
    else if (fact.subjectRequest) onRequest.set(fact.subjectRequest, decision);
  }
  return {
    latest, answers, bySource, onReport,
    of(run: { id: string; request: string; supersededBy?: string | null }): D | undefined {
      if (run.supersededBy) return undefined;
      return approvals.get(run.id) ?? onRun.get(run.id) ?? (requestOf(run.request)?.resultRun ? undefined : onRequest.get(run.request));
    },
  };
}
