/** Serve commits a manager's final observation against the current conversation totals. */
import type { RunUsage,RuntimeRunRecord,TokenCounters } from '@alpacawork/contract/run';
import type { RunTransaction } from '@alpacawork/runs';
import type { DatabaseSync } from 'node:sqlite';
import type { RunId } from '@alpacawork/contract/fields';
import { isAutomationRun, isCoordinatorRun, isTaskRun, TOKEN_COUNTER_KEYS, runNumber } from '@alpacawork/contract/run';
import { automationTerminalFailure } from './automation-lifetime.js';
import { startReplyPass } from '../automations/reply-pass.js';
import { captureAnswerFiles } from '../coordinator/answer-files.js';
import type { AnswerFile } from '@alpacawork/contract';
export { terminateAgent } from './termination.js';
import type { EndObservation } from './result-observation.js';
/** The Run whose usage `run` adds to. One that ended before it started used nothing, so the Run it was to continue stands for it. */
function resumedUsage(run: RuntimeRunRecord, tx: RunTransaction): { resumes: RunId | null; predecessor: RuntimeRunRecord | null } {
  let resumes = run.resumes, predecessor = resumes === null ? null : tx.runtimeGet(resumes);
  while (predecessor && predecessor.ended_at !== null && predecessor.started_at === null) {
    resumes = predecessor.resumes;
    predecessor = resumes === null ? null : tx.runtimeGet(resumes);
  }
  return { resumes, predecessor };
}
/** The transaction sees the preceding committed conversation total. */
function runUsage(run: RuntimeRunRecord, observed: { scope: 'conversation' | 'run'; counters: TokenCounters }, tx: RunTransaction): RunUsage {
  const from = resumedUsage(run, tx), { resumes } = from;
  let { predecessor } = from;
  if (observed.scope === 'run') {
    const previous = predecessor?.usage?.conversation;
    const conversation = resumes === null ? observed.counters : previous &&
      Object.fromEntries(TOKEN_COUNTER_KEYS.map(key => [key, previous[key] + observed.counters[key]])) as TokenCounters;
    const valid = conversation && TOKEN_COUNTER_KEYS.every(key => Number.isSafeInteger(conversation[key]));
    return { conversation: valid ? conversation : null, run: observed.counters, includesEarlier: false };
  }
  const conversation = observed.counters;
  const includesEarlier = predecessor !== null && predecessor.usage === null ||
    resumes !== null && predecessor === null;
  const seen = new Set([run.id]);
  while (predecessor && predecessor.usage === null && predecessor.resumes && !seen.has(predecessor.id)) {
    seen.add(predecessor.id);
    predecessor = tx.runtimeGet(predecessor.resumes);
  }
  const previous = predecessor?.usage?.conversation;
  const delta = Object.fromEntries(TOKEN_COUNTER_KEYS.map(key => [key, conversation[key] - (previous?.[key] ?? 0)])) as TokenCounters;
  return { conversation, run: TOKEN_COUNTER_KEYS.every(key => delta[key] >= 0) ? delta : null, includesEarlier };
}

/**
 * What a coordinator's answer keeps of the local files it links to: their copies are published (FileJournal, so outside
 * the transaction that records the end, and again safely when that transaction is replayed) before its end is
 * recorded. Undefined for a Task's Run or a coordinator Run that gave no answer; 'unsaved' when the copies could not be
 * published, which fails the Run (`attachment_save`).
 */
export type AnswerCapture = AnswerFile[] | 'unsaved' | undefined;
export function captureAnswer(root: string, run: RuntimeRunRecord, succeeded: boolean, answer: string | null): AnswerCapture {
  if (!isCoordinatorRun(run) || !succeeded || answer === null) return undefined;
  try { return captureAnswerFiles(root, run.conversationId, run.requestId, answer); }
  catch (cause) {
    console.error('Coordinator completion failed', { requestId: run.requestId, runId: run.id, stage: 'publish_answer_files', cause });
    return 'unsaved';
  }
}

/**
 * Commit what `readEnd` read, inside the caller's transaction on `db`, with what `captureAnswer` kept. A Task Run's end
 * is left for routing to read (`dirty`); a coordinator's Run has nothing to route.
 */
export function recordEnd(db: DatabaseSync, root: string, tx: RunTransaction, run: RuntimeRunRecord, end: EndObservation,
  occurredAt = new Date().toISOString(), answer: AnswerCapture = undefined, supersededBy?: RuntimeRunRecord['id']): void {
  const { outcome, session, measuredUsage, usageEvidence } = end;
  if (!isCoordinatorRun(run) && usageEvidence) {
    db.prepare('INSERT INTO run_usage_observations (run_no, evidence) VALUES (?, ?)')
      .run(runNumber(run.id), JSON.stringify(usageEvidence));
  }
  const latest = tx.runtimeGet(run.id);
  if (!latest) throw new Error(`Run disappeared: ${run.id}`);
  const rawOutcome = answer === 'unsaved' ? { state: 'failed' as const, reason: 'attachment_save' as const }
    : { state: outcome.state, reason: outcome.state === 'succeeded' ? null : outcome.reason };
  // Automation Runs never remain in `needs_review`; they terminate so their concurrency slot is always released.
  const finalOutcome = isAutomationRun(latest) && rawOutcome.state === 'needs_review'
    ? automationTerminalFailure(latest, Date.parse(occurredAt), 'exit')
    : rawOutcome;
  const ended = { ...finalOutcome,
    exit: end.exit, ended_at: occurredAt,
    session: latest.session ?? (session ? { provider: run.agent, id: session } : null),
    usage: measuredUsage ? runUsage(latest, measuredUsage, tx) : null };
  const availability = end.availability ? { availability: end.availability } : {};
  const continuation = supersededBy === undefined ? {} : { supersededBy };
  const settled: RuntimeRunRecord = isCoordinatorRun(latest)
    ? { ...latest, ...ended, ...availability, ...continuation, ...Array.isArray(answer) && answer.length ? { answerFiles: answer } : {} }
    : isAutomationRun(latest)
      ? { ...latest, ...ended, ...availability }
      : { ...latest, ...ended, ...availability, ...continuation };
  if (settled.state === 'needs_review') tx.update(settled);
  else {
    const passing = end.finalResult.state === 'present' && startReplyPass(db, root, settled, end.finalResult.text, occurredAt);
    tx.finish(passing ? { ...settled, replyPassing: true } as RuntimeRunRecord : settled, end.finalResult);
  }
  if (isTaskRun(run)) db.prepare('UPDATE run_attempts SET dirty=1 WHERE run_no=?').run(runNumber(run.id));
}
