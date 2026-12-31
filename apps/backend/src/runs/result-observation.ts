import type { RunUsageEvidence } from '@alpacawork/contract/usage-observations';
import { PROTOCOL_LIMITS } from '@alpacawork/contract/run-protocol';
/** DB-free final observation, shared by the manager and the serve adapter. */
import { join } from 'node:path';
import { digestBytes, publishImmutable } from '@alpacawork/core';
import { type TokenCounters } from '@alpacawork/contract/run';
import type { ResumeEvidence } from '@alpacawork/contract';
import type { RunAvailability } from '@alpacawork/contract/run-failure';
import { failureAvailability } from './error-cause.js';
import type { CompactionOutcome, ResultObservation } from '@alpacawork/contract/run-protocol';
import type { EventJournal } from './execution-files.js';
import type { InputReceipt } from './input.js';
import type { AdapterObservation } from '../agents/adapters/types.js';
import type { AgentExit, ReaderResult } from './readers/result.js';
export type Outcome = ReaderResult | { state: 'cancelled'; reason: 'stopped' } | { state: 'failed'; reason: 'launch' | 'timeout' } |
  { state: 'needs_review'; reason: null };
type FinalResult = { state: 'present'; text: string } | { state: 'missing' | 'too_large' | 'unreadable'; text: null };
/** How an agent ended, as `readEnd` read it and as a completed event carries it. */
export type EndObservation = { outcome: Outcome; finalResult: FinalResult; session: string | null;
  /** The recognized cause of the agent's failure, when it gave one. */
  availability?: RunAvailability;
  /** The agent failed with no tool call cut off: the request may go to the next AI. */
  handoffSafe?: true;
  resumeEvidence?: ResumeEvidence;
  usageEvidence?: RunUsageEvidence;
  measuredUsage: { scope: 'conversation' | 'run'; counters: TokenCounters } | null; exit: AgentExit | null;
  /** What the agent said of the compaction its launch asked for. */
  compaction: CompactionOutcome | null };
/** The result of a run whose reply cannot be read: what a failed reader said of it, else missing. */
const absentResult = (observed: ReaderResult | undefined): FinalResult =>
  ({ state: observed?.state === 'failed' ? observed.resultState ?? 'missing' : 'missing', text: null });
/** Whether a Run has used up its minutes. Each caller reads elapsed time from the clock it can trust. */
export const runExpired = (minutes: number, elapsedMs: number): boolean => minutes > 0 && elapsedMs >= minutes * 60_000;
/** A stop or timeout decides how a Run ended, whatever its agent's output says. Each caller says which came first. */
export const endOutcome = (cause: 'stopped' | 'timeout' | null, observed: ReaderResult): Outcome =>
  cause === 'stopped' ? { state: 'cancelled', reason: 'stopped' } : cause === 'timeout' ? { state: 'failed', reason: 'timeout' } : observed;
/** Journal what a provider's receipt says became of an input. */
export function appendReceipt(journal: EventJournal, receipt: InputReceipt<string>): void {
  if (receipt.outcome === 'not_sent') journal.append('input_not_sent', { inputId: receipt.id, evidence: 'transfer_not_started', receipt: receipt.raw });
  else journal.append(receipt.outcome === 'taken' ? 'input_taken' : 'input_uncertain', { inputId: receipt.id, receipt: receipt.raw });
}
/** Fit a whole prefix without taking space from the completion event or losing the fact that evidence was omitted. */
function encodeUsageEvidence(evidence: RunUsageEvidence): Buffer {
  const parts: string[] = [];
  const limit = PROTOCOL_LIMITS.usageEvidence - 256;
  let bytes = 0, limited = false;
  for (const observation of evidence.observations) {
    const row = JSON.stringify(observation);
    bytes += Buffer.byteLength(row) + 1;
    if (bytes > limit) { limited = true; break; }
    parts.push(row);
  }
  const issues = limited ? [...new Set([...evidence.issues, 'limit'])] : evidence.issues;
  return Buffer.from(`{"observations":[${parts.join(',')}],"issues":${JSON.stringify(issues)}}`);
}

/** Publish how a Run ended: its reply first, then the completed event that names it. Only the Importer commits it. */
export function publishCompletion(journal: EventJournal, end: EndObservation): void {
  let result: ResultObservation['result'] = { state: end.finalResult.state, digest: null, size: 0 };
  if (end.finalResult.state === 'present') {
    const bytes = Buffer.from(end.finalResult.text), digest = digestBytes(bytes);
    publishImmutable(join(journal.folder, 'results'), `${digest}.bin`, bytes);
    result = { state: 'present', digest, size: bytes.length };
  }
  let usageEvidence: ResultObservation['usageEvidence'];
  if (end.usageEvidence) {
    const bytes = encodeUsageEvidence(end.usageEvidence), digest = digestBytes(bytes);
    publishImmutable(join(journal.folder, 'usage'), `${digest}.json`, bytes);
    usageEvidence = { digest, size: bytes.length };
  }
  journal.append('completed', { outcome: { state: end.outcome.state, reason: end.outcome.state === 'succeeded' ? null : end.outcome.reason },
    session: end.session, measuredUsage: end.measuredUsage, usageEvidence, availability: end.availability, handoffSafe: end.handoffSafe, exit: end.exit, result,
    compaction: end.compaction, resumeEvidence: end.resumeEvidence });
}
export type ProcessCleanupOutcome = 'contained' | 'uncontained' | 'uncontained_residual';
/**
 * Read how an agent ended, from what its manager saw and its output. The manager calls this when its agent
 * exits; a settle calls it for a lost manager's Run once the agent's process group is gone.
 */
export function readEnd(ended: { outcome: Outcome;
  observed: AdapterObservation; exit: AgentExit | null; measured: boolean;
  /** Whether alpacawork stopped the agent while it was running (a stop, timeout or command limit), not post-exit cleanup. */
  interrupted?: boolean;
  /** Whether post-exit cleanup isolated the whole Run (`contained`) or only its process group (`uncontained` / `uncontained_residual`). */
  processCleanup?: ProcessCleanupOutcome; residualProcesses?: boolean }): EndObservation {
  let { outcome } = ended;
  const observed = ended.observed.outcome;
  let finalResult: FinalResult = absentResult(observed);
  if (outcome.state !== 'needs_review' && 'result' in observed && typeof observed.result === 'string')
    finalResult = { state: 'present', text: observed.result };
  if (outcome.state === 'succeeded' && finalResult.state !== 'present') outcome = { state: 'failed', reason: 'output' };
  // The agent itself failed: it reported an error, or its process exited with an error code or a signal. A launch, a stop or a time
  // limit is alpacawork's own end, not the AI's.
  const agentFailed = ended.measured && outcome.state === 'failed' && (outcome.reason === 'exit' || outcome.reason === 'output') &&
    (ended.observed.failure !== undefined || ended.exit !== null && (ended.exit.code !== 0 || ended.exit.signal !== null));
  const availability = agentFailed ? failureAvailability(ended.observed.failure ?? ended.observed.runFailure) : undefined;
  // Without a whole-Run containment scope, post-exit cleanup cannot sweep processes a tool detached from the group.
  const processesSettled = ended.processCleanup === undefined || ended.processCleanup === 'contained' ||
    (ended.processCleanup === 'uncontained' && ended.observed.toolsUsed === false);
  // Another AI can take the request over only when nothing could be done twice: no tool call was cut off and no turn of
  // the Run finished its work. A process killed by a signal alpacawork did not send is still the AI's own end; a Run whose
  // manager was lost (no exit seen) is not handed over.
  const handoffSafe = agentFailed && !ended.interrupted && processesSettled && ended.exit !== null &&
    ended.observed.toolsSettled === true && ended.observed.turnCompleted === false && ended.observed.answered !== true;
  return { outcome, finalResult, session: ended.observed.session, availability, usageEvidence: ended.observed.usageEvidence,
    ...(handoffSafe ? { handoffSafe: true as const } : {}),
    ...(agentFailed && ended.observed.timedLimit && {
      resumeEvidence: {
        limit: ended.observed.timedLimit,
        identity: ended.observed.identity ?? null,
        answered: ended.observed.answered !== false || ended.observed.turnCompleted !== false,
        cleanExit: handoffSafe && ended.exit?.signal === null && ended.processCleanup !== undefined && !ended.residualProcesses,
      },
    }),
    measuredUsage: ended.measured && outcome.state !== 'needs_review' ? ended.observed.usage : null, exit: ended.exit,
    compaction: ended.observed.compaction };
}
