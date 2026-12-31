import type { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { aiStackSchema, type AiRow, type Selection } from '@alpacawork/contract';
import { DELIVERY_STATE } from '@alpacawork/contract/control';
import { PROTOCOL_LIMITS } from '@alpacawork/contract/run-protocol';
import { isAutomationRun, isCoordinatorRun, isTaskRun, runNumber, type CoordinatorRunRecord, type RuntimeRunRecord, type RunRecord } from '@alpacawork/contract/run';
import { Problem } from '@alpacawork/core';
import { AWAITING_RECEIPT_SQL, compareRequestOrder, currentRequestRun, TAKEN_REQUEST_INPUTS_SQL, type RunStore, type RunTransaction } from '@alpacawork/runs';
import { assignedSession, launchIfResumable, launchSnapshot, readAgentsSettings, type AgentsSettings } from '../agents-settings.js';
import { deliveredMessages } from '../coordinator/messages.js';
import { coordinatorInput, coordinatorTurnNumber, prepareCoordinatorStart } from '../coordinator/continuation.js';
import { queuedStart } from './execution-control.js';
import { appliedSessionValues, isConversationAgent, unresumableLaunchReason, type LaunchChangeReason } from './session-continuation.js';
import type { EndObservation } from './result-observation.js';
import { aiHolds, heldAi, holdFor, laterRows, startableAis, type AiHold } from './ai-holds.js';
import { strictResume } from '../control/resume-stop.js';

const defaultFallbackCause = 'an error the AI reported';

/** Previous answers come from the conversation's stored Requests and Runs, never a provider transcript. */
function priorContext(db: DatabaseSync, run: RunRecord, first: number) {
  // A resumed Run may be an input taken into the conversation or a replacement that inherited its first trial's work.
  return db.prepare(`WITH RECURSIVE earlier(id,depth) AS (
    SELECT CAST(substr(resumes_id,2) AS INTEGER),1 FROM runs WHERE id=?
    UNION ALL
    SELECT CAST(substr(coalesce(r.into_id,r.resumes_id,first.resumes_id),2) AS INTEGER),earlier.depth+1
    FROM earlier JOIN runs r ON r.id=earlier.id JOIN runs first ON first.request_id=r.request_id AND first.attempt=0
    WHERE earlier.depth<12
  )
  SELECT r.id,q.body,r.result FROM earlier JOIN runs r ON r.id=earlier.id JOIN requests q ON q.id=r.request_id
  WHERE r.state IN ('joined','succeeded') AND r.placement_id=? ORDER BY earlier.depth LIMIT 8`).all(first, run.placementId);
}

const newConversationText = (prompt: string): string =>
  prompt.replace(/^(\[alpacawork\] Request for task T\d+) \(continuing the same conversation\)\./, '$1.');

/** The one wording for why a request starts a new conversation, shared by every rebound waiting request. */
function newConversationInstruction(because: LaunchChangeReason, cause?: string): string {
  const reason = because === 'another_ai'
    ? 'a different AI or model from the previous one'
    : 'the previous conversation could not be resumed';
  return `This request starts a new conversation: ${cause ? `${cause}; ` : ''}${reason}.`;
}

/** The longest instruction this path can add, so prompt room never depends on which reason or candidate applies. */
function longestNewConversationInstruction(cause?: string): string {
  const reasons: readonly LaunchChangeReason[] = ['another_ai', 'unresumable'];
  return reasons.map(reason => newConversationInstruction(reason, cause))
    .reduce((longest, text) => Buffer.byteLength(text) > Buffer.byteLength(longest) ? text : longest);
}

/** The inputs handed to a Run's agent that it never said it took: its own prompt and later messages. */
export function unconfirmedInputs(db: DatabaseSync, attemptId: string) {
  return db.prepare(`SELECT * FROM run_inputs WHERE attempt_id=? AND state IN (${AWAITING_RECEIPT_SQL}) ORDER BY rowid`).all(attemptId);
}

/** `unconfirmed`: the Runs of later messages this one was handed and never confirmed. */
function nextPrompt(db: DatabaseSync, run: RunRecord, cause: string, unconfirmed: readonly number[]): string | undefined {
  const first = db.prepare('SELECT id,prompt FROM runs WHERE request_id=? AND attempt=0').get(run.requestId);
  if (typeof first?.prompt !== 'string') return undefined;
  const received = db.prepare(`SELECT prompt FROM runs WHERE id IN (${TAKEN_REQUEST_INPUTS_SQL})
    OR id IN (SELECT value FROM json_each(?)) ORDER BY id`).all(runNumber(run.id), JSON.stringify(unconfirmed)).map(row => String(row.prompt));
  const required = [first.prompt, ...received].map(newConversationText).join('\n\n');
  const header = [
    'Continue the same request in this new conversation.',
    `The previous Run ${run.id} stopped because of ${cause}.`,
    'Check recorded progress and the current working directory before continuing. Do not repeat completed operations or retry operations whose results are unknown.',
    `Read current task records with alpacawork task get --task ${run.task}.`,
  ].join('\n');
  return withEarlierConversation(db, run, Number(first.id), header, required);
}

function remainingPromptBytes(reservedHeader: string, required: string): number {
  return PROTOCOL_LIMITS.prompt - Buffer.byteLength(reservedHeader + '\n\n' + required);
}

/**
 * `header`, the earlier conversation of the placement that the first Run of the Request went on from, and `required`,
 * within the prompt limit: what an AI starting the conversation anew is given in place of the conversation itself.
 * `reservedHeader` is the longest header this path may add, whose length alone decides whether it fits.
 */
function withEarlierConversation(db: DatabaseSync, run: RunRecord, first: number, header: string, required: string,
  reservedHeader = header): string | undefined {
  const remaining = remainingPromptBytes(reservedHeader, required);
  if (remaining < 0) return undefined;
  let history = '';
  if (remaining > 64) for (const row of priorContext(db, run, first)) {
    const context = JSON.stringify({ earlierMessage: row.body, answer: row.result });
    const link = `Earlier Run: alpacawork run get --run R${row.id} (add --kind prompt for its instructions).`;
    const text = Buffer.byteLength(context + history) + 64 < remaining ? context : link;
    if (text && Buffer.byteLength(text + history) + 64 < remaining) history = '\n' + text + history;
  }
  return [header, history && `Earlier conversation for context:${history}`, required].filter(Boolean).join('\n\n');
}

type Rebinding = { run: RunRecord; rows?: AiRow[]; prompt?: string };
type SessionBinding = AiRow & { adapter: string; session: RuntimeRunRecord['session']; applied: Selection };

function taskBindingLaunch(config: AgentsSettings, path: string, row: AiRow, previous: SessionBinding | undefined) {
  const resume = previous
    ? launchIfResumable(() => launchSnapshot(config, row.agent, 'resume', path, row.values, previous)) : undefined;
  return resume ? { snapshot: resume, resumes: true } :
    { snapshot: launchSnapshot(config, row.agent, 'start', path, row.values), resumes: false };
}

/**
 * Rebind an undelivered continuation, preserving the next request's own admissible selections. `replacement` is what
 * `previous` moved to; null when it ended without a conversation, so its continuation starts its own.
 */
function rebindPending(db: DatabaseSync, config: AgentsSettings, lane: readonly RunRecord[], previous: RunRecord,
  replacement: SessionBinding | null): Rebinding[] | undefined {
  const changed = new Map<string, SessionBinding | null>([[previous.id, replacement]]), bindings: Rebinding[] = [];
  const pending = lane.filter(run => run.state === 'queued').sort(compareRequestOrder);
  for (const run of pending) {
    const predecessor = run.resumes ? changed.get(run.resumes) : undefined;
    if (predecessor === undefined) continue;
    const row = db.prepare('SELECT q.ai_stack,q.ai_explicit,r.prompt FROM runs r JOIN requests q ON q.id=r.request_id WHERE r.id=?')
      .get(runNumber(run.id));
    if (!row || db.prepare("SELECT 1 FROM run_inputs WHERE instruction_run_no=? AND state<>'not_sent'").get(runNumber(run.id)))
      return undefined;
    const saved = typeof row.ai_stack === 'string' ? aiStackSchema.parse(JSON.parse(row.ai_stack)) : undefined;
    const position = predecessor && saved
      ? saved.findIndex(item => item.agent === predecessor.agent && isDeepStrictEqual(item.values, predecessor.values)) : -1;
    const matched = predecessor && run.agent === predecessor.agent && isDeepStrictEqual(run.launch.values, predecessor.values);
    const adopted = !matched && row.ai_explicit !== 1 && position >= 0 ? predecessor : null;
    const agent = adopted?.agent ?? run.agent, values = adopted?.values ?? run.launch.values;
    const resumable = predecessor && isConversationAgent(predecessor, agent) ? predecessor : undefined;
    let updated: RunRecord;
    let resumes: boolean;
    let newConversation: RunRecord['newConversation'];
    let changedReason: LaunchChangeReason | undefined;
    try {
      const path = run.launch.path;
      const prepared = taskBindingLaunch(config, path, { agent, values }, resumable);
      const { snapshot } = prepared;
      if (snapshot.ok === false) return undefined;
      const launch = snapshot.launch;
      resumes = prepared.resumes;
      const session = resumes ? resumable!.session : assignedSession(launch, agent);
      const resumeFrom = resumes ? run.resumes : null;
      if (resumes) newConversation = run.newConversation;
      else newConversation = { because: changedReason = predecessor ? unresumableLaunchReason({ agent: predecessor.agent,
        values: predecessor.values }, { agent, values: launch.values }) : 'unresumable' };
      const opened = newConversation ? { newConversation } : {};
      updated = { ...run, agent, launch, resumes: resumeFrom, session, ...opened };
      changed.set(run.id, { agent, values: launch.values, session, adapter: launch.adapter,
        applied: appliedSessionValues(launch, resumes ? resumable : undefined) });
    } catch (error) {
      if (error instanceof Problem) return undefined;
      throw error;
    }
    // Its conversation stays behind: it is given the earlier one, and where to read what came of the request before it.
    // One too long to carry even that cannot move, as a replacement whose prompt does not fit cannot.
    const header = (instruction: string) => [instruction,
      `Read what came of that request with alpacawork run get --run ${run.resumes}, and current task records with alpacawork task get --task ${run.task}.`].join('\n');
    const prompt = !resumes && changedReason && typeof row.prompt === 'string'
      ? withEarlierConversation(db, run, runNumber(run.id), header(newConversationInstruction(changedReason)),
        newConversationText(row.prompt), header(longestNewConversationInstruction())) : undefined;
    if (!resumes && prompt === undefined) return undefined;
    bindings.push({ run: updated, rows: adopted ? saved?.slice(position) : undefined, prompt });
  }
  return bindings;
}

/**
 * `run`, due to go on from `previous`, which ended before it had a conversation, starts its own instead. What waits
 * behind `run` goes on from `run`. False when that launch cannot be prepared.
 */
export function startWithoutPredecessor(store: RunStore, tx: RunTransaction, config: AgentsSettings, previous: RunRecord, run: RunRecord): boolean {
  const bindings = rebindPending(store.connection, config, [run], previous, null);
  for (const binding of bindings ?? []) tx.rebindQueued(binding.run, { aiStack: binding.rows, prompt: binding.prompt });
  return bindings !== undefined;
}

/** Called only by the importer, in the transaction that commits the previous Run's terminal result. */
export function reserveAiFallback(store: RunStore, tx: RunTransaction, run: RuntimeRunRecord,
  end: EndObservation, attemptId: string): RuntimeRunRecord['id'] | undefined {
  if (isAutomationRun(run) || !end.handoffSafe || run.stop_requested || run.state !== 'running' ||
      end.finalResult.state === 'unreadable' || end.finalResult.state === 'too_large') return;
  const db = store.connection;
  if (isTaskRun(run) && strictResume(db, run.requestId)) return;
  const saved = db.prepare(`SELECT q.ai_stack,q.placement_revision,q.delivery_state,
    (${currentRequestRun('q.id')}) AS current_run FROM requests q WHERE q.id=?`).get(run.requestId);
  if (typeof saved?.ai_stack !== 'string' || saved.current_run !== runNumber(run.id) ||
    saved.delivery_state === DELIVERY_STATE.aborted || saved.delivery_state === DELIVERY_STATE.recorded_unconfirmed) return;
  // An agent that said why it cannot work, with nothing left half done, has answered what it was handed, receipt or not.
  const inputs = unconfirmedInputs(db, attemptId);
  if (inputs.length && !end.availability) return;
  const unconfirmed = inputs.filter(input => !input.initial).map(input => Number(input.instruction_run_no));
  const settings = readAgentsSettings(store.root);
  if (!settings.ok) return;
  const rows = aiStackSchema.parse(JSON.parse(saved.ai_stack));
  // This Run's own failure is already committed with this transaction's end, so it holds its AI here too.
  const holds = [...aiHolds(db, Date.now()), ...end.availability ? [holdFor({ agent: run.agent, values: run.launch.values }, end.availability, Infinity)] : []];
  const cause = end.availability?.cause ?? defaultFallbackCause;
  if (isCoordinatorRun(run))
    return reserveCoordinatorFallback(store, tx, run, startableAis(settings.config, run, laterRows(rows, run.attempt ?? 0, holds)), cause, unconfirmed);
  if (db.prepare('SELECT 1 FROM returns WHERE request_id=?').get(run.requestId)) return;
  const placement = tx.getPlacement(run.placementId);
  if (!placement?.active || placement.revision !== saved.placement_revision || queuedStart(store, tx, run).kind !== 'go') return;
  // A long-running earlier trial can publish its end after this Request was admitted.
  if (db.prepare(`SELECT 1 FROM task_log l JOIN tasks t ON t.id=l.task_id
    JOIN runs r ON r.id=CAST(substr(json_extract(l.entry,'$.runId'),2) AS INTEGER)
    WHERE t.external_id=? AND r.request_id=? AND json_extract(l.entry,'$.toState') IN ('done','stopped','error')
    LIMIT 1`).get(run.task, run.requestId)) return;
  const prompt = nextPrompt(db, run, cause, unconfirmed);
  if (prompt === undefined) return;
  const lane = tx.conversationRuns(run.placementId).filter(waiting => !unconfirmed.includes(runNumber(waiting.id)));
  for (const { attempt, row: { agent, values }, launch, session } of startableAis(settings.config, run, laterRows(rows, run.attempt ?? 0, holds))) {
    const bindings = rebindPending(db, settings.config, lane, run, { agent, values, session, adapter: launch.adapter,
      applied: appliedSessionValues(launch) });
    if (!bindings) continue;
    const common = { requestId: run.requestId, attempt, firstRunId: run.firstRunId ?? run.id, agent, resumes: null,
      session, cwd: run.cwd, launch };
    const next = tx.create({
      ...common, task: run.task, placementId: run.placementId, role: run.role, continues: false, caller: run.caller,
    }, prompt);
    for (const binding of bindings) {
      const record = binding.run;
      tx.rebindQueued(record.resumes === run.id ? { ...record, resumes: next.id } : record, { aiStack: binding.rows, prompt: binding.prompt });
    }
    return next.id;
  }
}

function coordinatorFallbackPrompt(db: DatabaseSync, run: CoordinatorRunRecord, adapter: string, cause: string,
  unconfirmed: readonly number[] = []) {
  const input = coordinatorInput(db, run.requestId);
  const handed = db.prepare('SELECT request_id FROM runs WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id')
    .all(JSON.stringify(unconfirmed)).map(row => String(row.request_id));
  const otherInputs = [...deliveredMessages(db, run.id), ...handed].filter(id => id !== run.requestId).map(id => coordinatorInput(db, id));
  return prepareCoordinatorStart(db, run.conversationId, coordinatorTurnNumber(db, run.requestId),
    [input, ...otherInputs], adapter, { run: run.id, cause });
}

/** The replacement owns the same Request and takes the inputs already handed over exactly once in its first prompt. */
function reserveCoordinatorFallback(store: RunStore, tx: RunTransaction, run: CoordinatorRunRecord,
  ais: ReturnType<typeof startableAis>, cause: string, unconfirmed: readonly number[]) {
  const db = store.connection;
  if (!db.prepare('SELECT 1 FROM coordinator_conversations WHERE id=? AND cleared_at IS NULL').get(run.conversationId)) return;
  for (const { attempt, row, launch, session } of ais) {
    const prompt = coordinatorFallbackPrompt(db, run, launch.adapter, cause, unconfirmed);
    if (prompt === undefined) continue;
    return tx.createCoordinatorRun({ requestId: run.requestId, attempt, firstRunId: run.firstRunId ?? run.id,
      agent: row.agent, resumes: null, session, cwd: run.cwd, launch, conversationId: run.conversationId, message: run.message }, prompt).id;
  }
}

/**
 * Before a queued Run starts, move it off an AI that another Run found at its limit, to the first AI after it in its
 * Request's order that is not held, as the coordinator's next turn chooses. Called only by the scheduler, at launch. A
 * coordinator's first Run is chosen by its own launch binding; this moves only its replacements.
 */
export function bindUnheldAi<Run extends RuntimeRunRecord>(store: RunStore, tx: RunTransaction, config: AgentsSettings, run: Run,
  holds: readonly AiHold[]): Run {
  const candidate: RuntimeRunRecord = run;
  if (isAutomationRun(candidate) || candidate.state !== 'queued' || isCoordinatorRun(candidate) && (candidate.attempt ?? 0) === 0 ||
    !heldAi(holds, { agent: candidate.agent, values: candidate.launch.values })) return run;
  const db = store.connection;
  if (isTaskRun(candidate) && strictResume(db, candidate.requestId)) return run;
  const saved = db.prepare('SELECT q.ai_stack,r.prompt FROM requests q JOIN runs r ON r.request_id=q.id WHERE r.id=?').get(runNumber(candidate.id));
  if (typeof saved?.ai_stack !== 'string' || typeof saved.prompt !== 'string' ||
    db.prepare("SELECT 1 FROM run_inputs WHERE instruction_run_no=? AND state<>'not_sent'").get(runNumber(candidate.id))) return run;
  const rows = aiStackSchema.parse(JSON.parse(saved.ai_stack)), own = candidate.attempt ?? 0;
  const previous = isTaskRun(candidate) && candidate.resumes ? tx.get(candidate.resumes) : null;
  const predecessor = isCoordinatorRun(candidate) && db.prepare(
    "SELECT id FROM runs WHERE request_id=? AND json_extract(record,'$.supersededBy')=?",
  ).get(candidate.requestId, candidate.id);
  const replaced = predecessor ? tx.runtimeGet(`R${predecessor.id}`) : null;
  const lane = isTaskRun(candidate) ? tx.conversationRuns(candidate.placementId) : [];
  const limitCause = 'the planned AI hit its limit';
  const reservedHeader = longestNewConversationInstruction(limitCause);
  const required = newConversationText(saved.prompt);
  if (isTaskRun(candidate) && candidate.resumes && remainingPromptBytes(reservedHeader, required) < 0) return run;
  for (const { attempt, row, launch, session } of startableAis(config, candidate, laterRows(rows, own, holds, true))) {
    // The conversation it would have gone on in stays with the held AI: the new one is given what was said there. A
    // coordinator's replacement already starts anew.
    const changedReason: LaunchChangeReason | undefined = isTaskRun(candidate) && candidate.resumes
      ? previous ? unresumableLaunchReason({ agent: previous.agent, values: previous.launch.values },
        { agent: row.agent, values: launch.values }) : 'another_ai'
      : undefined;
    const prompt = replaced && isCoordinatorRun(replaced)
      ? coordinatorFallbackPrompt(db, replaced, launch.adapter, replaced.availability?.cause ?? defaultFallbackCause)
      : isTaskRun(candidate) && changedReason ? withEarlierConversation(db, candidate, runNumber(candidate.id),
        newConversationInstruction(changedReason, limitCause), required, reservedHeader) : undefined;
    if (changedReason && prompt === undefined) return run;
    const bindings = isTaskRun(candidate)
      ? rebindPending(db, config, lane, candidate, { ...row, session, adapter: launch.adapter, applied: appliedSessionValues(launch) })
      : [];
    if (!bindings) continue;
    const bound = { ...candidate, agent: row.agent, launch, session, resumes: null,
      ...changedReason ? { newConversation: { because: changedReason } } : {} } as Run;
    tx.rebindQueued(bound, { aiStack: [...rows.slice(0, own), ...rows.slice(attempt)], prompt });
    for (const binding of bindings) tx.rebindQueued(binding.run, { aiStack: binding.rows, prompt: binding.prompt });
    return bound;
  }
  return run;
}
