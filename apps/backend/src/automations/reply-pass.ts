/**
 * A reply goes through the automations after its Run has ended: the coordinator's before the chat shows it as final, a
 * member's before its owner is woken with it. The Run keeps the reply as it was written from the start and is marked
 * `replyPassing` until this settles it, so whoever reads the Run knows that the reply has not arrived yet.
 */
import type { DatabaseSync } from 'node:sqlite';
import { AUTOMATION_MAX_BYTES, automationTriggerMatches, automationTriggers, type ProgramAutomationEvent,
  type ProgramBeforeEvent } from '@alpacawork/contract/automation-program';
import { isCoordinatorRun, isTaskRun, runNumber, RUN_RESULT_LIMIT, type RuntimeRunRecord } from '@alpacawork/contract/run';
import { RunStore } from '@alpacawork/runs';
import { captureAnswerFiles } from '../coordinator/answer-files.js';
import { savedTimeZone } from '../receiver/person-state.js';
import { bundleLimit, enqueueBundleRun } from './bundle-runs.js';
import { activeBundlePrograms, hasBeforePrograms, isCurrentAutomationContract } from './bundle-store.js';
import { readEventTask } from './events.js';
import { changedBy, passOf, sameValue, startPass, type Pass, type PassLanding, type PassProblem } from './passes.js';
import { wordsPrefix } from './words-prefix.js';

type ReplyEvent = Extract<ProgramBeforeEvent, { kind: 'reply' }>;

/** The reply a Run gives someone: the coordinator's to the user, or a member's to its owner. An owner reports instead. */
export function replyOf(db: DatabaseSync, run: RuntimeRunRecord, text: string, at: string): ReplyEvent | null {
  if (run.state !== 'succeeded' || run.stop_requested || !text.trim()) return null;
  const common = { kind: 'reply', action: 'sent', ref: run.id, at: new Date(at).toISOString(), manual: false, value: text } as const;
  if (isCoordinatorRun(run)) return { ...common, by: { kind: 'coordinator' }, task: null };
  if (!isTaskRun(run) || run.role !== 'worker') return null;
  const task = readEventTask(db, run.task);
  return task && { ...common, by: { kind: 'ai', role: 'member', taskId: run.task }, task };
}

/** The event of a reply that has arrived. */
export function arrivedReply({ value, ...reply }: ReplyEvent, at = reply.at): Extract<ProgramAutomationEvent, { kind: 'reply'; description: string }> {
  const { text: description, truncated: descriptionTruncated } = wordsPrefix(value, AUTOMATION_MAX_BYTES);
  return { ...reply, at, description, descriptionTruncated };
}

/** Starts the automations that run once a reply has arrived. */
function replyArrived(db: DatabaseSync, root: string, reply: ReplyEvent): void {
  const now = new Date(), event = arrivedReply(reply, now.toISOString());
  for (const { automation, version } of activeBundlePrograms(db, root, savedTimeZone(root))) {
    if (automation.project !== null && automation.project !== (reply.task?.projectId ?? null) || !isCurrentAutomationContract(version.contractVersion)
      || !automationTriggers(version.config.on).some(trigger => 'event' in trigger && automationTriggerMatches(trigger, event))) continue;
    enqueueBundleRun(db, root, automation, version.digest, event, 'live', now, bundleLimit(db, automation, version.config, now));
  }
}

/** Whether the reply of a Run that is ending waits for automations. One that nothing changes has arrived. */
export function startReplyPass(db: DatabaseSync, root: string, run: RuntimeRunRecord, text: string, at: string): boolean {
  const reply = replyOf(db, run, text, at);
  if (!reply) return false;
  if (hasBeforePrograms(db) && startPass(db, root, run.id, reply, run.id)) return true;
  replyArrived(db, root, reply);
  return false;
}

/** Lets the Run's reply arrive as the automations left it. Files the changed reply links to are kept first. */
export const replyLanding = (root: string): PassLanding => pass => {
  const { event } = pass;
  if (event.kind !== 'reply') return () => undefined;
  const text = String(pass.value), id = event.ref as RuntimeRunRecord['id'], changed = !sameValue(text, event.value);
  const answerFiles = changed && event.by.kind === 'coordinator' ? answerFilesOf(root, id, text) : undefined;
  return db => {
    new RunStore(root, { busyTimeoutMs: 0 }, false, db).write(tx => tx.settleReply(id, changed ? { text, answerFiles } : null));
    // The Task's Run is routed again, now that its Request closes.
    if (event.task) db.prepare('UPDATE run_attempts SET dirty=1 WHERE run_no=?').run(runNumber(id));
    replyArrived(db, root, { ...event, value: text });
  };
};
function answerFilesOf(root: string, id: RuntimeRunRecord['id'], text: string) {
  const store = new RunStore(root, { busyTimeoutMs: 10_000 }, true);
  try {
    const run = store.runtimeGet(id);
    return run && isCoordinatorRun(run) ? captureAnswerFiles(root, run.conversationId, run.requestId, text) : undefined;
  } finally { store.close(); }
}

/** What became of the coordinator's previous reply, told with the user's next words: its conversation holds what it wrote. */
const SHOWN_REPLY_BYTES = 8 * 1024;
export function changedReplyNote(db: DatabaseSync, id: RuntimeRunRecord['id']): string {
  const pass = passOf(db, id);
  if (!pass || pass.event.kind !== 'reply' || sameValue(pass.value, pass.event.value)) return '';
  const text = String(pass.value);
  return `[alpacawork] ${changedBy(db, pass)} changed your previous reply before the user saw it. ` + (Buffer.byteLength(text) <= SHOWN_REPLY_BYTES
    ? `What the user read:\n<shown-reply>\n${JSON.stringify(text).replaceAll('<', '\\u003c')}\n</shown-reply>`
    : `Read what the user got with alpacawork coordinator reply get --message ${db.prepare('SELECT request_id FROM runs WHERE id=?').get(runNumber(id))!.request_id}`);
}
/** Told to whoever reads a member's result that automations changed. */
export function changedResultNote(db: DatabaseSync, id: RuntimeRunRecord['id']): string | undefined {
  const pass = passOf(db, id);
  if (!pass || pass.state !== 'passed' || sameValue(pass.value, pass.event.value)) return undefined;
  return `${changedBy(db, pass)} changed this result on its way. Read what the agent wrote with alpacawork run get --run ${id} --kind result_original`;
}

export const replyProblem: PassProblem = (_db, _pass: Pass, value) =>
  Buffer.byteLength(String(value)) > RUN_RESULT_LIMIT ? 'run() returned a text that is too long for a reply' : null;
