/** Browser-safe persisted run records and their state vocabulary. */
import { agentContextSchema, contextViewSchema, compactionMetrics } from './agent-context.js';
import { z } from 'zod';
import { conversationContextSchema } from '@alpacawork/raw/conversation-context';
import { runIdSchema, taskIdSchema, type RunId } from './fields.js';
import { automationIdSchema } from '@alpacawork/raw/automation';
import { agentLaunchSchema } from './agent-launch.js';
import { coordinatorMessageSchema } from './coordinator-contract.js';
import { runAvailabilitySchema } from './run-failure.js';
import { answerFileSchema } from './coordinator-files.js';
import { absolutePathSchema } from './paths.js';

export function runIdOf(number: number | bigint): RunId;
export function runIdOf(number: unknown): RunId | null;
export function runIdOf(number: unknown): RunId | null {
  return number == null ? null : runIdSchema.parse('R' + number);
}

/** Run IDs are numbered in creation order; every list of runs sorts by this number. */
export const runNumber = (id: RunId): number => Number(id.slice(1));
export const compareRunIds = (a: { id: RunId }, b: { id: RunId }): number => runNumber(a.id) - runNumber(b.id);
/** Raw logs and temporary launch files belonging to one Run. */
export const RUN_FILES = {
  promptTemp: 'prompt.tmp', resultTemp: 'result.tmp', stdout: 'stdout.log', stderr: 'stderr.log', activity: 'activity.json', steps: 'steps.jsonl', conditions: 'conditions.json', recentWork: 'recent-work.json', tally: 'tally.json', managerLog: 'manager.log', managerLock: 'manager.lock',
  /** The attempt's system instructions, alone in a folder for agents that read an `AGENTS.md` from a folder they are given. */
  instructions: 'instructions/AGENTS.md',
} as const;
export const RUN_RESULT_LIMIT = 1024 * 1024;
/** What became of a Run's final reply: `pending` until it ends, `present` with the text, otherwise why there is none. */
export const runResultStateSchema = z.enum(['present', 'pending', 'missing', 'too_large', 'unreadable']);
export type RunResultState = z.infer<typeof runResultStateSchema>;
/** A bounded display projection of the last complete agent stdout event. */
export const runActivityKindSchema = z.enum(['output', 'tool_start', 'tool_end', 'message', 'result', 'error']);
export { workCommandSchema, runWorkSchema, type WorkCommand } from './work-contract.js';
export { workNameSchema, workLabelSchema, type WorkName, type WorkLabel } from './work-contract.js';
export { rawDigestSchema, stepHeadSchema, type StepHead, runStepSchema, runStepsSchema, runStepKindSchema, RUN_STEP_LIMIT, RUN_STEP_TEXT_LIMIT, RUN_TOOL_ID_LIMIT,
  RUN_TOOL_NAME_LIMIT, RUN_NOTE_LIMIT, type RunStep, type RunStepKind, type RunStepLine } from './work-contract.js';
export { latestStepOf, type RunStepPreview } from './work-contract.js';
export { runStepsPageSchema, runStepEntrySchema, runStepDetailSchema, runStepTextSchema, RUN_STEPS_PAGE_LIMIT,
  RUN_STEP_FULL_TEXT_LIMIT, type RunStepsPage, type RunStepEntry, type RunStepDetail, type RunStepText } from './work-contract.js';
export { stepJournalEntrySchema, stepTimeSourceSchema, stepFingerprintSchema, stepOutputSchema,
  type StepJournalEntry, type StepTimeSource, type StepFingerprint, type StepOutput } from './work-contract.js';
export { clipRunText, previewRunLine, previewToolInput, toolInputText, toolInputDocument, toolInputParts, inputDocument, fullRunText, runOutputSize, toolResultText, toolArgumentText, type InputParts } from './work-preview.js';
import { runWorkSchema, runStepsSchema, RUN_NOTE_LIMIT, RUN_TOOL_NAME_LIMIT } from './work-contract.js';
import { runOutputSchema } from './run-output.js';
export { runOutputSpeed, OUTPUT_WINDOW_SECONDS, SAMPLE_COUNT as OUTPUT_BARS, type RunOutput, type RunOutputSpeed } from './run-output.js';
export const runActivitySchema = z.object({
  at: z.iso.datetime({ offset: true }), kind: runActivityKindSchema,
  toolName: z.string().max(RUN_TOOL_NAME_LIMIT).nullable(),
  doing: runWorkSchema.nullable(),
  note: z.object({ at: z.iso.datetime({ offset: true }), text: z.string().min(1).max(RUN_NOTE_LIMIT) }).strict().nullable(),
  /** How full the conversation is, as its agent last said; null before it has said. */
  context: agentContextSchema.nullable(),
  /** Recent measured output. Absent until the agent has reported a usable count. */
  output: runOutputSchema.optional(),
  steps: runStepsSchema,
  /**
   * How many times a step of this Run has started or ended so far, every step counted, not only the latest kept in
   * `steps`: a change of it says the Run's opened list of steps is behind (absent before any step was counted).
   */
  stepEvents: z.number().int().nonnegative().optional(),
  /** How many steps this Run began, every one counted (absent before any was): the one ground for its having steps. */
  stepsStarted: z.number().int().nonnegative().optional(),
}).strict();
export type RunActivity = z.infer<typeof runActivitySchema>;
/**
 * Whether a Run has taken any step, the one answer every place that offers its steps asks: it began one. Only a step's
 * start counts; an end, the Run's end, or the latest steps kept (an unreadable line can leave them empty) do not.
 */
export const tookSteps = (activity: { stepsStarted?: number } | null | undefined): boolean => (activity?.stepsStarted ?? 0) > 0;
/** A working Run's activity as the screen reads it: its fill with its model's resolved window (agents/context-limits). */
export const runActivityViewSchema = runActivitySchema.extend({ context: contextViewSchema.nullable() }).strict();
export type RunActivityView = z.infer<typeof runActivityViewSchema>;
/** Where run folders live, relative to the workspace root. */
const RUNS_DIRECTORY = '.alpacawork/runs';
/** The run's output folder under a normalized absolute workspace root. */
export const runFolder = (root: string, id: RunId): string => `${root.replace(/\/$/, '')}/${RUNS_DIRECTORY}/${id}`;
/** An automation Run's empty working directory: one per Run, never shared with the screen coordinator or a Task. */
export const automationRunCwd = (root: string, id: RunId): string => `${runFolder(root, id)}/cwd`;
export const agentNameSchema = z.string().regex(/^[a-z][a-z0-9_-]*$(?![\s\S])/);
/** `joined`: the agent already working in the conversation took this Run's instruction into its work (`into`). */
export const runStateSchema = z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'needs_review', 'joined']);
export const RUN_STATE = runStateSchema.enum;
/** States a run never leaves. */
export const RUN_ENDED_STATES = ['succeeded', 'failed', 'cancelled', 'joined'] as const satisfies readonly z.infer<typeof runStateSchema>[];
export type RunState = z.infer<typeof runStateSchema>;
export const isRunEnded = (state: RunState): boolean => (RUN_ENDED_STATES as readonly RunState[]).includes(state);
/** A finished Run with no session cannot be the head of a continued conversation. */
export const hasContinuableSession = (run: Pick<RunRecord, 'state' | 'session'>): boolean =>
  !isRunEnded(run.state) || run.session !== null;
type CarrierRun = Pick<RuntimeRunRecord, 'id' | 'state' | 'into'> & { supersededBy?: RunId };
/** A joined input and a continued attempt both take their result from the Run doing the same work. */
export function carrierOf<Run extends CarrierRun>(run: Run, find: (id: RunId) => Run | undefined): Run | undefined {
  const seen = new Set<RunId>();
  let current: Run | undefined = run;
  while (current && !seen.has(current.id)) {
    const next: RunId | null = current.supersededBy ?? (current.state === 'joined' ? current.into : null);
    if (next === null) return current;
    seen.add(current.id);
    current = find(next);
  }
  return undefined;
}
/**
 * The Runs that started a conversation anew where their placement already had one (a new conversation, not its first):
 * a Run that resumes nothing after an earlier started Run at the same placement, whatever started it anew (a handoff,
 * a request for one, another AI chosen, no session to resume). The next AI taking over a failed Run's work is not
 * counted: that failure's own record (supersededBy) says it.
 */
export function newConversationStarts<T extends { id: RunId; placementId: string; resumes: RunId | null; state: RunState;
  startedAt: string | null; supersededBy?: RunId }>(runs: readonly T[]): T[] {
  const successors = new Set(runs.flatMap(run => run.supersededBy ? [run.supersededBy] : []));
  const started = runs.filter(run => run.startedAt !== null && run.state !== RUN_STATE.joined)
    .sort((a, b) => a.startedAt!.localeCompare(b.startedAt!) || runNumber(a.id) - runNumber(b.id));
  const seen = new Set<string>();
  return started.filter(run => {
    const anew = seen.has(run.placementId) && run.resumes === null && !successors.has(run.id);
    seen.add(run.placementId);
    return anew;
  });
}
/** What happened to a Task's agents' conversations, oldest first: each new conversation and each compaction, with its Run. */
export type ConversationChange = { run: RunId; at: string } & ({ change: 'new'; because?: NewConversation['because']; report?: string }
  | ({ change: 'compacted' } & Omit<RunCompaction, 'at'>));
type ChangingRun = Parameters<typeof newConversationStarts>[0][number] & { newConversation?: NewConversation; compactions?: readonly RunCompaction[] };
/** The one list History rows and a Task's counts are made from: newConversationStarts and the Runs' compactions, by time. */
export function conversationChanges(runs: readonly ChangingRun[]): ConversationChange[] {
  const changes: ConversationChange[] = [
    ...newConversationStarts(runs).map(run => ({ run: run.id, at: run.startedAt!, change: 'new' as const, ...run.newConversation })),
    ...runs.flatMap(run => (run.compactions ?? []).map(({ at, ...fill }) => ({ run: run.id, at, change: 'compacted' as const, ...fill }))),
  ];
  return changes.sort((a, b) => a.at.localeCompare(b.at));
}

/** Project stored Run records into the conversation events used by History. */
export function recordedConversationChanges(runs: readonly ReadRunRecord[]): ConversationChange[] {
  return conversationChanges(runs.map(run => ({
    id: run.id, placementId: run.placementId, resumes: run.resumes, state: run.state, startedAt: run.started_at,
    supersededBy: run.supersededBy, newConversation: run.newConversation, compactions: run.compactions,
  })));
}

export function conversationChangesByRun(changes: readonly ConversationChange[]): Map<RunId, ConversationChange[]> {
  const byRun = new Map<RunId, ConversationChange[]>();
  for (const change of changes) {
    const list = byRun.get(change.run);
    if (list) list.push(change);
    else byRun.set(change.run, [change]);
  }
  return byRun;
}

export const runConversationSummarySchema = z.strictObject({
  startedNew: z.boolean(),
  compactions: z.number().int().nonnegative(),
});
export type RunConversationSummary = z.output<typeof runConversationSummarySchema>;

export function summarizeRunConversation(
  changes: ReadonlyMap<string, readonly ConversationChange[]>,
  runId: string,
): RunConversationSummary {
  let startedNew = false;
  let compactions = 0;
  for (const item of changes.get(runId) ?? []) {
    if (item.change === 'new') startedNew = true;
    else compactions++;
  }
  return { startedNew, compactions };
}

export const runWorkSummarySchema = z.strictObject({
  id: runIdSchema,
  agent: agentNameSchema,
  modelId: z.string().min(1).nullable(),
  effort: z.string().min(1).nullable(),
  startedAt: z.iso.datetime({ offset: true }).nullable(),
  endedAt: z.iso.datetime({ offset: true }).nullable(),
  tokens: z.number().int().nonnegative().nullable(),
  conversation: runConversationSummarySchema.nullable(),
});
export type RunWorkSummary = z.output<typeof runWorkSummarySchema>;

type CompactionCutInput = { change: 'new' } | ({ change: 'compacted' } & Pick<RunCompaction, 'beforeTokens' | 'afterTokens'>);
/** The tokens a compaction took out of its conversation, when its agent said both figures. */
export const compactionCut = (change: CompactionCutInput): number | null =>
  change.change === 'compacted' && change.beforeTokens !== null && change.afterTokens !== null
    ? Math.max(0, change.beforeTokens - change.afterTokens) : null;
export const isRunMoving = (state: RunState): boolean => state === RUN_STATE.queued || state === RUN_STATE.running;
export const isRunInTrouble = (state: RunState): boolean => state === RUN_STATE.failed || state === RUN_STATE.needs_review;
/** When a successful Run itself supplied a reply, for work without a separate report. */
export const runReplyAt = (state: RunState, endedAt: string | null): string | null =>
  state === RUN_STATE.succeeded ? endedAt : null;
/** An execution ended by a stop. A Task may still need intervention after it lost its responsible Run. */
export const isRunStopped = (run: Pick<RunRecord, 'state' | 'reason'> | undefined): boolean =>
  run?.state === 'cancelled' && run.reason === 'stopped';
/** A failure is current until a later Run in its resumed chain actually starts. */
export function runFailureResolution<T extends { id: RunId; resumes?: RunId | null; supersededBy?: RunId; state: RunState; startedAt?: string | null }>(runs: readonly T[]): { run: T; resolvedBy: T | null }[] {
  const byId = new Map(runs.map((run) => [run.id, run]));
  const priorAttempt = new Map<RunId, RunId>();
  for (const run of runs) if (run.supersededBy) priorAttempt.set(run.supersededBy, run.id);
  const previous = (run: T) => run.resumes ?? priorAttempt.get(run.id);
  const roots = new Map<RunId, T[]>();
  for (const run of runs) {
    let root = run;
    const seen = new Set<RunId>();
    for (let parent = previous(root); parent && byId.has(parent) && !seen.has(root.id); parent = previous(root)) {
      seen.add(root.id);
      root = byId.get(parent)!;
    }
    const chain = roots.get(root.id) ?? [];
    chain.push(run);
    roots.set(root.id, chain);
  }
  const failures: { run: T; resolvedBy: T | null }[] = [];
  for (const chain of roots.values()) {
    let pending: { run: T; resolvedBy: T | null }[] = [];
    for (const run of chain.sort(compareRunIds)) {
      if (run.startedAt) {
        for (const failure of pending) failure.resolvedBy = run;
        pending = [];
      }
      if (isRunInTrouble(run.state)) {
        const failure = { run, resolvedBy: null };
        failures.push(failure);
        pending.push(failure);
      }
    }
  }
  return failures.sort((a, b) => compareRunIds(a.run, b.run));
}
/** `attachment_save`: a coordinator's answer linked to local files whose copies could not be kept with it. */
export const runReasonSchema = z.enum(['exit', 'output', 'timeout', 'launch', 'conversation_busy', 'attachment_save', 'stopped', 'scope_invalidated', 'manager_lost']);
/** A Task's Run is its owner's or a worker's; a coordinator Run answers the screen's coordinator conversation; an automation Run answers an automation AI call. */
export const taskRunRoleSchema = z.enum(['owner', 'worker']);
export type TaskRunRole = z.infer<typeof taskRunRoleSchema>;
export const runRoleSchema = z.enum(['owner', 'worker', 'coordinator', 'automation']);
export type RunRole = z.infer<typeof runRoleSchema>;
export const RUN_ROLE = runRoleSchema.enum;
export const AUTOMATION_SDK_RUN_KINDS = ['agent', 'coordinator'] as const;
export const AUTOMATION_REVIEW_RUN_KIND = 'review' as const;
export const AUTOMATION_RUN_KINDS = [...AUTOMATION_SDK_RUN_KINDS, AUTOMATION_REVIEW_RUN_KIND] as const;
export const automationSdkRunKindSchema = z.enum(AUTOMATION_SDK_RUN_KINDS);
export type AutomationSdkRunKind = z.infer<typeof automationSdkRunKindSchema>;
export const automationRunKindSchema = z.enum(AUTOMATION_RUN_KINDS);
export type AutomationRunKind = z.infer<typeof automationRunKindSchema>;
/**
 * Identity and hard time bounds for an automation AI call (`agent.run`, `coordinator.run`, or pre-enable `review`).
 * Three mutually exclusive ownership shapes:
 * - Saved automation run (`previewId: null`, `kind: 'agent' | 'coordinator'`): has both external `automationId` (`A<number>`),
 *   positive `runNumber`, and non-empty `operationId`.
 * - Preview (`previewId` non-empty, `runNumber: null`, `kind: 'agent' | 'coordinator'`): has `previewId` and `operationId`,
 *   with `automationId` set to `A<number>` when previewing a saved automation or `null` when previewing an unsaved draft.
 * - Pre-enable review (`kind: 'review'`): has `automationId`, with `runNumber`, `previewId`, `operationId`, and `projectId`
 *   all `null`. Access is refused by kind (not by `projectId: null`).
 * `automationId` stores the public external ID (`A<number>`) directly: `automations.external_id` is generated from
 * the immutable `number` column, matching how `runs.task_id` and `task_log` `origin.automationId` store external IDs.
 * `deadlineAt` is the call's overall absolute UTC ceiling (when `timeoutMs` is explicit, creation + `timeoutMs`
 * including queue wait; when omitted, a cleanup ceiling such as queue wait ceiling + max phase duration).
 * While queued, the Run layer also enforces the workspace-wide queue wait ceiling (`created_at + 60 s`) independently
 * of `limits.run_minutes`; remaining phase time (phase budget minus 5 s) is owned solely by the caller's phase clock.
 */
const automationSdkRunMetaCommon = {
  operationId: z.string().min(1),
  kind: automationSdkRunKindSchema,
  projectId: taskIdSchema.nullable(),
  deadlineAt: z.iso.datetime({ offset: true }),
  /** For `coordinator.run`, whether tasks created during this call wait for user review. */
  awaitReview: z.boolean().optional(),
  /** For `coordinator.run`, the automation run's trigger task ID when triggered by a task event. */
  triggerTaskId: taskIdSchema.nullable().optional(),
};
const automationLiveRunIdFields = {
  automationId: automationIdSchema,
  runNumber: z.number().int().positive().safe(),
  previewId: z.null(),
};
const automationPreviewRunIdFields = {
  automationId: automationIdSchema.nullable(),
  runNumber: z.null(),
  previewId: z.string().min(1),
};
const automationReviewRunIdFields = {
  automationId: automationIdSchema,
  runNumber: z.null(),
  previewId: z.null(),
};
export const automationRunMetaSchema = z.union([
  z.object({ ...automationLiveRunIdFields, ...automationSdkRunMetaCommon }).strict(),
  z.object({ ...automationPreviewRunIdFields, ...automationSdkRunMetaCommon }).strict(),
  z.object({
    ...automationReviewRunIdFields,
    operationId: z.null(),
    kind: z.literal(AUTOMATION_REVIEW_RUN_KIND),
    projectId: z.null(),
    deadlineAt: z.iso.datetime({ offset: true }),
  }).strict(),
]);
export const automationRunListMetaSchema = z.union([
  z.object({ ...automationLiveRunIdFields, kind: automationSdkRunKindSchema }).strict(),
  z.object({ ...automationPreviewRunIdFields, kind: automationSdkRunKindSchema }).strict(),
  z.object({ ...automationReviewRunIdFields, kind: z.literal(AUTOMATION_REVIEW_RUN_KIND) }).strict(),
]);
export type AutomationRunMeta = z.infer<typeof automationRunMetaSchema>;
/**
 * Locale-neutral display key for an automation Run stored in host/machine snapshots:
 * `<automationId> review` for a pre-enable review, `<automationId> #<runNumber>` for a saved run,
 * `<automationId>` for a saved automation preview, or `""` for an unsaved preview.
 * Readers render it through `formatAutomationRunTitle` in the viewer's language.
 */
export function automationRunTitle(meta: Pick<AutomationRunMeta, 'automationId' | 'runNumber' | 'previewId' | 'kind'>): string {
  if (meta.kind === 'review') return `${meta.automationId} review`;
  if (meta.previewId === null) return `${meta.automationId} #${meta.runNumber}`;
  return meta.automationId ?? '';
}
/**
 * Single owner turning an automation Run's locale-neutral title (`automationRunTitle`) into a localized display label:
 * distinguishes saved runs (`A1 #3`), pre-enable reviews (`A1 (review)`), saved automation previews (`A1 (preview)`),
 * and unsaved previews (`Automation preview`).
 */
export function formatAutomationRunTitle(
  title: string,
  labels: { preview: string; previewFor: (automationId: string) => string; reviewFor: (automationId: string) => string },
): string {
  if (!title) return labels.preview;
  if (title.endsWith(' review')) {
    const id = title.slice(0, -' review'.length);
    if (automationIdSchema.safeParse(id).success) return labels.reviewFor(id);
  }
  if (automationIdSchema.safeParse(title).success) return labels.previewFor(title);
  return title;
}
/** Conversation hosts alpacawork reads: run sessions and agent readers share them. */
export const sessionProviderSchema = agentNameSchema;
export const runCallerSchema = z.object({ run: runIdSchema }).strict().nullable();

/** Valid reasons are shared with the transition predicate. */
export const RUN_STATE_REASONS = {
  queued: [null], running: [null], succeeded: [null],
  failed: ['exit', 'output', 'timeout', 'launch', 'conversation_busy', 'attachment_save'],
  cancelled: ['stopped', 'scope_invalidated'], needs_review: [null, 'manager_lost', 'conversation_busy'], joined: [null],
} as const satisfies Record<z.infer<typeof runStateSchema>, readonly (z.infer<typeof runReasonSchema> | null)[]>;

/** Four disjoint token classes, normalized at each agent reader. */
export const tokenCountersSchema = z.object({
  input: z.number().int().nonnegative().safe(),
  cacheRead: z.number().int().nonnegative().safe(),
  cacheWrite: z.number().int().nonnegative().safe(),
  output: z.number().int().nonnegative().safe(),
}).strict();
export type TokenCounters = z.infer<typeof tokenCountersSchema>;
export const TOKEN_COUNTER_KEYS = tokenCountersSchema.keyof().options;
export const runUsageSchema = z.object({
  conversation: tokenCountersSchema.nullable(),
  run: tokenCountersSchema.nullable(),
  includesEarlier: z.boolean(),
}).strict();
export type RunUsage = z.infer<typeof runUsageSchema>;
/** How many compactions a Run keeps: its agent's latest ones. */
export const RUN_COMPACTION_LIMIT = 50;
/**
 * One compaction of a Run's conversation, as its agent said it happened (asked for or its own near its limit): when, and
 * how full the conversation was before and after (null when the agent did not say), against its model's window then.
 */
export const runCompactionSchema = z.object({
  at: z.iso.datetime({ offset: true }),
  beforeTokens: z.number().int().nonnegative().safe().nullable(),
  afterTokens: z.number().int().nonnegative().safe().nullable(),
  windowTokens: z.number().int().positive().safe().nullable(),
  /** Who set it off: the agent itself as its conversation grew (`agent`), or a request to compact before an instruction (`asked`). */
  trigger: z.enum(['agent', 'asked']).optional(),
  ...compactionMetrics,
}).strict();
export type RunCompaction = z.infer<typeof runCompactionSchema>;
/**
 * Why a Run started its conversation anew where its placement had one, as the request that made it decided: the
 * responsible's report prepared it (`report`: that report's log entry), the sender asked for a new one, another AI took
 * the work, the previous work directory is gone, or the last conversation could not be resumed.
 */
export const NEW_CONVERSATION_REASONS = ['handoff', 'asked', 'another_ai', 'directory_gone', 'unresumable'] as const;
export const newConversationSchema = z.object({ because: z.enum(NEW_CONVERSATION_REASONS), report: z.string().min(1).optional() }).strict();
export type NewConversation = z.infer<typeof newConversationSchema>;
/** A Task's Run (its owner's or a worker's, at a placement of the Task), apart from its checks so a coordinator Run extends it. */
const taskRunObject = z.object({
  id: runIdSchema,
  task: taskIdSchema,
  placementId: z.string().min(1),
  requestId: z.string().min(1),
  /** The first Run uses index zero; retries have the index of their frozen candidate. */
  attempt: z.number().int().positive().safe().optional(),
  firstRunId: runIdSchema.optional(),
  /** A failed attempt reserved this next Run in its completion transaction. */
  supersededBy: runIdSchema.optional(),
  availability: runAvailabilitySchema.optional(),
  context: conversationContextSchema.optional(),
  agent: agentNameSchema,
  role: taskRunRoleSchema,
  resumes: runIdSchema.nullable(),
  continues: z.literal(false),
  session: z.object({ provider: sessionProviderSchema.nullable(), id: z.string().min(1) }).strict().nullable(),
  caller: runCallerSchema,
  cwd: absolutePathSchema,
  launch: agentLaunchSchema,
  state: runStateSchema,
  reason: runReasonSchema.nullable(),
  into: runIdSchema.nullable(),
  stop_requested: z.boolean(),
  exit: z.object({ code: z.number().int().nullable(), signal: z.string().nullable() }).strict().nullable(),
  usage: runUsageSchema.nullable(),
  /** Why it started its conversation anew (newConversationSchema); absent on a conversation's first Run or one it resumes. */
  newConversation: newConversationSchema.optional(),
  /** The compactions of its conversation while it ran, oldest first. */
  compactions: z.array(runCompactionSchema).max(RUN_COMPACTION_LIMIT).optional(),
  created_at: z.iso.datetime({ offset: true }),
  started_at: z.iso.datetime({ offset: true }).nullable(),
  ended_at: z.iso.datetime({ offset: true }).nullable(),
  pids: z.object({ manager: z.number().int().nullable(), agent: z.number().int().nullable() }).strict(),
}).strict();
/** What every Run record keeps, whoever it answers. */
function checkRunRecord(record: Pick<z.infer<typeof taskRunObject>, 'state' | 'reason' | 'ended_at' | 'into' | 'started_at'>
  & Partial<Pick<z.infer<typeof taskRunObject>, 'supersededBy' | 'availability' | 'attempt' | 'firstRunId'>>,
  ctx: z.RefinementCtx): void {
  const reasons: readonly (string | null)[] = RUN_STATE_REASONS[record.state];
  if (!reasons.includes(record.reason)) ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Reason does not match state' });
  if (isRunEnded(record.state) && record.ended_at === null)
    ctx.addIssue({ code: 'custom', path: ['ended_at'], message: 'Ended run requires an end time' });
  if ((record.state === 'joined') !== (record.into !== null))
    ctx.addIssue({ code: 'custom', path: ['into'], message: 'Only a joined run names the run it joined' });
  if ((record.attempt === undefined) !== (record.firstRunId === undefined))
    ctx.addIssue({ code: 'custom', path: ['attempt'], message: 'A retry must name its request’s first Run' });
  if (record.supersededBy !== undefined && record.state !== 'failed')
    ctx.addIssue({ code: 'custom', path: ['supersededBy'], message: 'Only a failed run can be superseded' });
  if (record.state === 'queued' && record.started_at !== null)
    ctx.addIssue({ code: 'custom', path: ['started_at'], message: 'Queued run cannot have a start time' });
}
/** A Task's Run, the only Run the Task side (control, tree, views, credentials) reads. */
export const runRecordSchema = taskRunObject.superRefine(checkRunRecord);
export type RunRecord = z.infer<typeof runRecordSchema>;
/** A pure reader's view of the schema-owned JSON record, including nested arrays and objects. */
export type DeepReadonly<T> = T extends readonly (infer Item)[] ? readonly DeepReadonly<Item>[] :
  T extends object ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> } : T;
export type ReadRunRecord = DeepReadonly<RunRecord>;
/**
 * A coordinator Run answers one Request to the screen's coordinator conversation. It has no Task, placement or caller
 * and gets no Run credential. `message` is what the screen sent with the Request's words, fixed when it was admitted.
 * `joinRequested` asks that its queued Request go to the coordinator Run already working in the conversation (send now).
 * `answerFiles`: the copies kept, when it ended, of the local files its answer links to; absent when it links to none.
 */
export const coordinatorRunRecordSchema = taskRunObject.extend({
  task: z.null(), placementId: z.null(), role: z.literal(RUN_ROLE.coordinator), caller: z.null(),
  conversationId: z.uuid(), message: coordinatorMessageSchema, joinRequested: z.literal(true).optional(),
  answerFiles: z.array(answerFileSchema).min(1).optional(),
}).superRefine(checkRunRecord);
export type CoordinatorRunRecord = z.infer<typeof coordinatorRunRecordSchema>;
/**
 * An automation Run answers one AI call made by an automation (`agent.run` or `coordinator.run`). It belongs to neither
 * a Task nor the screen's coordinator conversation, has no Request, gets its own Run credential and empty cwd, has no
 * Task-only retry/compaction/continuation fields, and is bounded by the workspace-wide automation AI slot and its
 * call deadline rather than Task parallel limits or `limits.run_minutes`.
 */
export const automationRunRecordSchema = taskRunObject.omit({
  attempt: true, firstRunId: true, supersededBy: true, context: true, newConversation: true, compactions: true,
}).extend({
  task: z.null(), placementId: z.null(), requestId: z.null(), role: z.literal(RUN_ROLE.automation),
  resumes: z.null(), caller: z.null(), into: z.null(), automation: automationRunMetaSchema,
}).superRefine(checkRunRecord);
export type AutomationRunRecord = z.infer<typeof automationRunRecordSchema>;
/** Every Run, as only the execution layer (scheduling, launching, importing, recovering) reads it. */
export const runtimeRunRecordSchema = z.discriminatedUnion('role', [runRecordSchema, coordinatorRunRecordSchema, automationRunRecordSchema]);
export type RuntimeRunRecord = z.infer<typeof runtimeRunRecordSchema>;
/** Single ownership predicates so callers never assume "not coordinator" means a Task Run. */
type NarrowRole<T extends { role: RunRole }, R extends RunRole> =
  [Extract<T, { role: R }>] extends [never] ? T & { role: R } : Extract<T, { role: R }>;
export const isTaskRun = <T extends { role: RunRole }>(run: T): run is NarrowRole<T, TaskRunRole> =>
  run.role === RUN_ROLE.owner || run.role === RUN_ROLE.worker;
export const isCoordinatorRun = <T extends { role: RunRole }>(run: T): run is NarrowRole<T, 'coordinator'> =>
  run.role === RUN_ROLE.coordinator;
export const isAutomationRun = <T extends { role: RunRole }>(run: T): run is NarrowRole<T, 'automation'> =>
  run.role === RUN_ROLE.automation;
/** Task and coordinator Runs appear in screen records; automation Runs do not. */
export type ScreenRunRecord = RunRecord | CoordinatorRunRecord;
export const isScreenRun = <T extends { role: RunRole }>(run: T): run is NarrowRole<T, TaskRunRole | 'coordinator'> =>
  isTaskRun(run) || isCoordinatorRun(run);

/** The HTTP response to stopping Runs. */
export const stopResponseSchema = z.object({
  cancelled: z.array(runIdSchema),
  stop_requested: z.array(runIdSchema),
});

/**
 * What a Run ran under, beyond its launch (`launch` in its record: the agent, its command and the chosen model and
 * effort), observed once by its manager just before the agent started: alpacawork's version and the release it ran
 * from, the commit checked out where the agent worked, and each skill the agent could read (its personal skills folder,
 * and the work folder's own `.claude/skills` and `.agents/skills`) with a digest of its files, and the person's own
 * instruction files. Which skills it opened is in its steps (run steps). Two Runs whose conditions differ ran under a
 * change (a skill or an instruction file updated, alpacawork replaced).
 */
export const runConditionsSchema = z.object({
  v: z.literal(1), observedAt: z.iso.datetime({ offset: true }),
  version: z.string().min(1), release: z.string().nullable(), source: z.string().nullable(),
  cwd: z.object({ path: z.string(), commit: z.string().regex(/^[0-9a-f]{40,64}$/).nullable() }).strict(),
  skills: z.array(z.object({ scope: z.enum(['personal', 'project']), folder: z.string(), items: z.array(z.object({ name: z.string().min(1),
    digest: z.string().regex(/^[0-9a-f]{16}$/).nullable() }).strict()) }).strict()),
  /** The person's own instruction files the agent read at its start (CLAUDE.md, AGENTS.md under HOME), with a digest of each. */
  instructions: z.array(z.object({ path: z.string(), digest: z.string().regex(/^[0-9a-f]{16}$/) }).strict()),
}).strict();
export type RunConditions = z.infer<typeof runConditionsSchema>;
/**
 * run conditions: how Run `run` was launched (its record's `launch`: the agent and the chosen model and effort, null
 * where none was chosen) and what it ran under (null for a Run from before conditions were kept). Comparing Runs to
 * find what changed between them belongs to the analysis.
 */
export const runConditionsViewSchema = z.object({ run: runIdSchema,
  launch: z.object({ agent: z.string(), model: z.string().nullable(), effort: z.string().nullable() }).strict(),
  conditions: runConditionsSchema.nullable() }).strict();
export type RunConditionsView = z.infer<typeof runConditionsViewSchema>;
