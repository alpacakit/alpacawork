import { resumeTargetSchema } from './resume-continuation.js';
/**
 * Browser-safe: the screen's coordinator conversation as serve shows it, and a message the screen sends to it. Serve
 * builds the one, the screen parses it; the screen builds the other, serve parses it.
 */
import { z } from 'zod';
import { aiRowSchema } from './ai-stack.js';
import { launchArgumentValuesSchema } from './agent-settings.js';
import { runAvailabilitySchema, runFailureSchema } from './run-failure.js';
import { recordedProblemSchema } from './problem.js';
import { answerPartsSchema, taskLogSchema } from '@alpacawork/raw/task-log-schema';
import { digestSchema, logIdSchema, projectIdSchema, runIdSchema, taskIdSchema } from './fields.js';
import { changeReferenceSchema } from './change-reference.js';
import { answerFileSchema } from './coordinator-files.js';
import { automationBadgeRunSchema, automationBadgeTargetSchema, automationMessageChangeSchema, automationPassMarkSchema } from './automation.js';
import { jsonRecord } from './json-value.js';
import { contextViewSchema, conversationBoundaryPolicySchema } from './agent-context.js';
import { sha256Utf8 } from './options-base.js';

/** The wire and clipboard recognize the same complete skill mentions. */
export const PI_SKILL_INVOCATION = '/skill:';
export const skillInvocationSchema = z.enum([PI_SKILL_INVOCATION, '/', '$', '@']);
export type SkillInvocation = z.infer<typeof skillInvocationSchema>;
export const SKILL_NAME_PATTERN = String.raw`[\p{L}\p{N}_][\p{L}\p{N}_:.-]*`;
export const SKILL_TOKEN_PATTERN = `(?:${skillInvocationSchema.options.map(mark => mark.replace('$', '\\$')).join('|')})${SKILL_NAME_PATTERN}`;
const skillName = new RegExp(`^${SKILL_NAME_PATTERN}$`, 'u');
export function parseSkillToken(text: string, names?: ReadonlySet<string>, mark?: SkillInvocation): { invocation: SkillInvocation; name: string } | null {
  for (const invocation of mark ? [mark] : skillInvocationSchema.options) {
    if (!text.startsWith(invocation)) continue;
    const name = text.slice(invocation.length);
    if (skillName.test(name) && (!names || names.has(name))) return { invocation, name };
  }
  return null;
}

const COORDINATOR_ATTACHMENT_LIMIT = 20;
/** Immutable historical operation data. This is not an executable input contract. */
export const recordedOperationSchema = z.record(z.string(), jsonRecord);
/**
 * A request on the screen (send back, continue, continue with the same AI or another), for the coordinator to carry out: the Task, the Run or question
 * it was about, and the versions the screen showed when it was pressed. The coordinator passes those to `--expected-*`
 * as they are. Its words are only the message's own; serve never makes words of an intent. A draft's choices are not a
 * press: the questions they answer go as the message's `answers`.
 */
export const coordinatorIntentSchema = z.object({
  task: taskIdSchema,
  action: z.enum(['sendback', 'continue', 'retry', 'switch']),
  result: logIdSchema.optional(), question: logIdSchema.optional(), resumeFrom: resumeTargetSchema.optional(),
  expectedTaskHash: digestSchema.optional(), expectedPlacementRevision: z.number().int().positive().optional(),
}).strict();
export type CoordinatorIntent = z.infer<typeof coordinatorIntentSchema>;
/**
 * The questions referred to by a draft's choices (`T3（Title） 1-Option1`), each by Task, ID and captured versions.
 * The receiving AI decides whether to save an answer; metadata neither closes a question nor establishes sufficiency.
 * Two questions of one number stay apart.
 */
/** Live answers carry only the fixed question identity. */
export const coordinatorAnswersInputSchema = z.array(z.object({ task: taskIdSchema, question: logIdSchema }).strict()).min(1);
/** Execution history is immutable evidence; old captured guards remain readable but never become new answer input. */
export const coordinatorAnswersSchema = z.array(coordinatorAnswersInputSchema.element.extend({
  expectedTaskHash: digestSchema.optional(), expectedPlacementRevision: z.number().int().positive().nullable().optional(),
}).strict()).min(1);
export type CoordinatorAnswers = z.infer<typeof coordinatorAnswersInputSchema>;
const runNeedsAutomation = (message: { automation?: string | undefined; automationRun?: number | undefined }) =>
  message.automationRun === undefined || message.automation !== undefined;
const RUN_NEEDS_AUTOMATION = { message: 'A run needs its automation', path: ['automationRun'] };
/**
 * Frozen message metadata retained with its Run. Answers and reader intents name the Tasks they act on, which must exist. `context` belongs to historical Run snapshots only: new admissions write null and
 * neither the screen input nor the agent prompt accepts viewing context.
 */
export const coordinatorMessageSchema = z.object({
  context: taskIdSchema.nullable(),
  /**
   * The automation the message is about, apart from its Tasks: its badge (an automation's number).
   * The server compares it with what the coordinator saved from this message, never refusing the save.
   */
  automation: automationBadgeTargetSchema.optional(),
  /** The run of `automation` whose result the message follows up on: a Task created from the message is listed with it. */
  automationRun: automationBadgeRunSchema.optional(),
  skills: z.array(z.string().min(1).max(256)).max(128).optional(),
  attachments: z.array(z.string()).max(COORDINATOR_ATTACHMENT_LIMIT),
  intent: recordedOperationSchema.nullable(),
  answers: coordinatorAnswersSchema.optional(),
  /** The failed message this one sends again: it stands in that message's place, which the conversation no longer shows. */
  retryOf: z.string().min(1).max(256).optional(),
  /** When the person began to write it, by their device's clock; absent when nothing was written (a press). */
  beganAt: z.iso.datetime().optional(),
}).strict().refine(runNeedsAutomation, RUN_NEEDS_AUTOMATION);
export type CoordinatorMessage = z.infer<typeof coordinatorMessageSchema>;
/**
 * POST /api/coordinator/messages. `id` is the message's Request ID. Its size is bounded by what a Run is given.
 */
export const coordinatorMessageInputSchema = z.object({
  conversationId: z.string(), id: z.string(), text: z.string(),
  automation: coordinatorMessageSchema.shape.automation,
  automationRun: coordinatorMessageSchema.shape.automationRun,
  skills: coordinatorMessageSchema.shape.skills,
  attachments: coordinatorMessageSchema.shape.attachments,
  intent: coordinatorIntentSchema.optional(),
  answers: coordinatorAnswersInputSchema.optional(),
  replyTo: z.string().min(1).max(256).nullable().optional(),
  retryOf: coordinatorMessageSchema.shape.retryOf,
  beganAt: coordinatorMessageSchema.shape.beganAt,
}).strict().refine(input => input.text.trim() !== '' || input.attachments.length > 0,
  { message: 'A message needs words or a file', path: ['text'] }).refine(runNeedsAutomation, RUN_NEEDS_AUTOMATION);
export type CoordinatorMessageInput = z.input<typeof coordinatorMessageInputSchema>;

/** Admission treats invoked skills as a set; attachments and answers keep their order. */
export function coordinatorMessageContent(input: Pick<CoordinatorMessage, 'skills' | 'attachments' | 'answers' | 'retryOf' | 'automation' | 'automationRun' | 'beganAt'>
  & { intent?: CoordinatorMessage['intent'] }): CoordinatorMessage {
  return { context: null, attachments: input.attachments,
    intent: input.intent ?? null, ...(input.skills?.length ? { skills: [...new Set(input.skills)].sort() } : {}),
    ...(input.answers === undefined ? {} : { answers: input.answers }), ...(input.retryOf === undefined ? {} : { retryOf: input.retryOf }),
    ...(input.automation === undefined ? {} : { automation: input.automation }),
    ...(input.automationRun === undefined ? {} : { automationRun: input.automationRun }),
    ...(input.beganAt === undefined ? {} : { beganAt: input.beganAt }) };
}

/** Both serve and the outbox hash the same admitted input, scoped to its conversation and message ID. */
export function coordinatorMessageDigest(input: Parameters<typeof coordinatorMessageContent>[0]
  & Pick<CoordinatorMessageInput, 'id' | 'conversationId' | 'text' | 'replyTo'>): string {
  const payload = [input.conversationId, input.id, input.text, input.replyTo ?? null, coordinatorMessageContent(input)];
  return sha256Utf8(JSON.stringify(payload, (_key, value: unknown) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0));
  }));
}

export const coordinatorConversationInputSchema = z.object({ conversationId: z.string().min(1) }).strict();

/** Completed replies acknowledged by reading or explicitly opening history, scoped to the conversation; set union makes retries idempotent. */
export const coordinatorReadInputSchema = z.object({
  conversationId: z.string().min(1).max(256),
  seen: z.array(z.string().min(1).max(256)).min(1).max(128),
}).strict();
/** Acknowledges only this batch, rather than sending another copy of the conversation. */
export const coordinatorReadAckSchema = coordinatorReadInputSchema;
export type CoordinatorReadAck = z.infer<typeof coordinatorReadAckSchema>;

export const coordinatorErrorSchema = z.enum(['interrupted', 'timeout', 'exit', 'output', 'too_large',
  'unreadable', 'conversation_busy', 'config', 'launch', 'attachment', 'attachment_save', 'server', 'internal']);
export type CoordinatorError = z.infer<typeof coordinatorErrorSchema>;
const modelChoice = z.strictObject({
  agent: aiRowSchema.shape.agent, model: z.string().nullable(), effort: z.string().nullable(),
});
const historySummary = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('model'), before: z.array(modelChoice), after: z.array(modelChoice) }),
  z.strictObject({ kind: z.literal('check'), path: z.string(), pass: z.string() }),
]);
const settingSummary = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('general'), fields: z.array(z.strictObject({
    key: z.enum(['language', 'timezone', 'theme']), before: z.string(), after: z.string(),
  })).min(1) }),
  z.strictObject({ kind: z.literal('exclusions'), added: z.number().int().nonnegative(), removed: z.number().int().nonnegative() }),
]);

/** A committed change without a task or automation receipt. Titles identify check and model rows. A missing destination opens its recorded change. */
export const coordinatorChangeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('history'), ...changeReferenceSchema.shape,
    summary: historySummary.optional(), title: z.string().optional(), gone: z.literal(true).optional() }),
  z.strictObject({ kind: z.literal('setting'), project: projectIdSchema.nullable(),
    summary: settingSummary.optional(), area: z.enum(['general', 'ai', 'notifications', 'snippets', 'behavior', 'exclusions']) }),
]);
export type CoordinatorChange = z.infer<typeof coordinatorChangeSchema>;

/**
 * What the server did with a message once the turn it opened has ended: the records its writes left on Tasks (those
 * quoting its words), in order, each with the state it led to (null when it kept the state); an answer names the
 * question it closed, a review's OK the Run it approved; a Request or an answer carries what the Task was told. Then the
 * writes it refused, with why. Then automation changes with their badge match and other committed changes.
 */
export const coordinatorResultSchema = z.object({
  writes: z.array(z.object({ task: taskIdSchema, record: logIdSchema, kind: taskLogSchema.shape.kind,
    toState: taskLogSchema.shape.toState, question: logIdSchema.optional(), runId: runIdSchema.optional(),
    /** What the Task was told by this record: a Request's body or an answer's words. Absent on any other record. */
    words: z.string().min(1).optional(),
    /** What an answer chose for each of its question's items, as read when it came. */
    parts: answerPartsSchema.shape.items.optional() }).strict()),
  refused: z.array(recordedProblemSchema.extend({ task: taskIdSchema })),
  automations: z.array(automationMessageChangeSchema),
  changes: z.array(coordinatorChangeSchema).min(1).optional(),
}).strict();
export type CoordinatorResult = z.infer<typeof coordinatorResultSchema>;
const coordinatorLaunchRowSchema = aiRowSchema.extend({ adapter: z.string().min(1).optional() });
/**
 * One message and its answer. `sending`: being handed to the agent at work; `joined`: that agent took it into its work
 * (the message it answers is `into`). `deliveryError`: handing it over did not happen; it waits its turn. `intent` and
 * `answers` are the same the coordinator was given. `answerFiles`: the copies kept of the local files its answer links to.
 * `result`: null until the Run that answers it (its own, or the one it joined) has ended. `written`: until then, what its
 * writes have left so far, when they left any; `result` holds them once it has ended.
 */
export const coordinatorTurnSchema = z.object({
  id: z.string(), at: z.string(), ask: z.string(),
  /** Serve's receipt of the input it took (coordinatorMessageDigest of the admitted message), as a status carries it. */
  inputDigest: digestSchema,
  automation: coordinatorMessageSchema.shape.automation,
  /** The badge's automation's name now, read where the conversation is drawn: the words carry only its number. */
  automationName: z.string().optional(),
  automationRun: coordinatorMessageSchema.shape.automationRun,
  /** When the badge's run was, while its record is kept. */
  automationRunAt: z.string().optional(),
  skills: coordinatorMessageSchema.shape.skills,
  attachments: coordinatorMessageSchema.shape.attachments,
  intent: recordedOperationSchema.optional(), answers: coordinatorMessageSchema.shape.answers,
  replyTo: z.object({ id: z.string(), answeredAt: z.string(), head: z.string() }).optional(),
  status: z.enum(['queued', 'sending', 'joined', 'running', 'succeeded', 'failed']),
  /** A failed message another message was sent again for (its `retryOf`): that one stands in its place. */
  sentAgain: z.literal(true).optional(),
  /** Asked to join the work at its next input boundary; absent once handing over. */
  joinRequested: z.literal(true).optional(),
  /** Turn order or an unconfirmed handover holds this accepted message, rather than launch preparation alone. */
  waiting: z.boolean(),
  into: z.string().optional(), deliveryError: z.enum(['refused', 'closed']).optional(),
  answer: z.string().nullable(), answeredAt: z.string().nullable(), error: coordinatorErrorSchema.nullable(),
  /** The failed Run's resolved cause, when known, and its redacted diagnostic text, when available. */
  errorCause: runAvailabilitySchema.optional(),
  failure: runFailureSchema.pick({ message: true }).optional(),
  attempts: z.array(coordinatorLaunchRowSchema.extend({ availability: runAvailabilitySchema.optional() })).optional(),
  seen: z.boolean(),
  answerFiles: z.array(answerFileSchema).optional(),
  filesExpired: z.literal(true).optional(),
  result: coordinatorResultSchema.nullable(), written: coordinatorResultSchema.shape.writes.optional(),
  /** The Run that answered it, once ended, when that Run took steps: they open under the answer. */
  workedBy: runIdSchema.optional(),
  /** What automations did with its words on their way to the coordinator, and with the reply on its way back. */
  passes: z.array(automationPassMarkSchema).optional(),
});
/** The agent and selected values actually passed in the next message's launch arguments. */
export const coordinatorNextLaunchSchema = coordinatorLaunchRowSchema.extend({ values: launchArgumentValuesSchema }).strict();
export type CoordinatorNextLaunch = z.infer<typeof coordinatorNextLaunchSchema>;
const coordinatorMessageId = z.string().min(1).max(256);
export const COORDINATOR_RECENT_TURNS = 20;
export const COORDINATOR_HISTORY_PAGE = 50;
export const COORDINATOR_MEMO_LIMIT = 2000;

export const coordinatorResetReasonSchema = z.object({
  kind: z.enum(['asked', 'context', 'another_ai', 'fallback', 'recovered', 'unresumable']),
  over: z.union([z.object({ tokens: z.number().int().nonnegative() }).strict(),
    z.object({ percent: z.number().nonnegative() }).strict()]).optional(),
  from: coordinatorLaunchRowSchema.optional(), to: coordinatorLaunchRowSchema.optional(),
}).strict();
export type CoordinatorResetReason = z.infer<typeof coordinatorResetReasonSchema>;
export const coordinatorResetSchema = z.object({
  id: z.string().uuid(), beforeRequestId: coordinatorMessageId.nullable(), at: z.iso.datetime({ offset: true }),
  reason: coordinatorResetReasonSchema,
}).strict();
export type CoordinatorReset = z.infer<typeof coordinatorResetSchema>;
export const coordinatorResetInputSchema = coordinatorConversationInputSchema.extend({ opId: z.uuid() });
export const coordinatorMemoSchema = z.object({ text: z.string(), updatedAt: z.iso.datetime({ offset: true }) }).strict().nullable();
export const coordinatorMemoSetInputSchema = z.object({
  text: z.string().refine(text => Array.from(text).length <= COORDINATOR_MEMO_LIMIT,
    { message: 'Coordinator memo is limited to 2,000 characters' }),
}).strict();

/** The Tasks a message is shown under, replacing what it had; `none` leaves it in the conversation only. */
export const coordinatorMessageSetShape = z.object({
  message: coordinatorMessageId, tasks: z.array(taskIdSchema).min(1).optional(), none: z.literal(true).optional(),
}).strict();
export type CoordinatorMessageSetInput = z.output<typeof coordinatorMessageSetShape>;
export const coordinatorMessageSetResultSchema = z.object({ message: coordinatorMessageId, tasks: z.array(taskIdSchema) }).strict();

/** A page can seek an older reply directly, or continue backwards from an exclusive cursor. */
export const coordinatorTurnsInputSchema = coordinatorConversationInputSchema.extend({
  before: coordinatorMessageId.optional(), around: coordinatorMessageId.optional(),
}).refine(input => (input.before === undefined) !== (input.around === undefined),
  { message: 'Provide either before or around' });
export const coordinatorTurnsPageSchema = z.object({
  turns: z.array(coordinatorTurnSchema).max(COORDINATOR_HISTORY_PAGE),
  resets: z.array(coordinatorResetSchema), more: coordinatorMessageId.nullable(),
}).strict();
export type CoordinatorTurnsPage = z.infer<typeof coordinatorTurnsPageSchema>;

/** An accepted status carries proof of the fixed input even when the turn is outside the snapshot. */
export const coordinatorMessageStatusSchema = z.discriminatedUnion('status', [
  z.object({ id: coordinatorMessageId, status: coordinatorTurnSchema.shape.status, inputDigest: digestSchema }).strict(),
  z.object({ id: coordinatorMessageId, status: z.enum(['withdrawn', 'missing']) }).strict(),
]);
export type CoordinatorMessageStatus = z.infer<typeof coordinatorMessageStatusSchema>;

/** The bounded snapshot, including any active turns and the usage of the current session. */
export const coordinatorConversationSchema = z.object({
  id: z.string().min(1), nextLaunch: coordinatorNextLaunchSchema.nullable(), busy: z.boolean(),
  /** Whether a waiting message sent now can reach the working coordinator Run: one is running, its agent takes live input, and no reset is pending. */
  takesInput: z.boolean(),
  turns: z.array(coordinatorTurnSchema),
  earlier: z.object({ count: z.number().int().positive(), before: coordinatorMessageId }).strict().nullable(),
  resets: z.array(coordinatorResetSchema), context: contextViewSchema.nullable(),
  autoReset: conversationBoundaryPolicySchema,
});
/** One server snapshot, with the scope and digest of that exact conversation object. */
export const coordinatorSnapshotSchema = z.object({ root: z.string().min(1), generation: z.string().min(1),
  revision: digestSchema, conversation: coordinatorConversationSchema }).strict();
export const coordinatorMessageResponseSchema = coordinatorSnapshotSchema.extend({ message: coordinatorMessageStatusSchema });
export const coordinatorResetResponseSchema = coordinatorSnapshotSchema.extend({ reset: coordinatorResetSchema });
export const coordinatorMarkerSchema = z.object({ id: z.string().min(1), revision: digestSchema }).strict();
export type CoordinatorSnapshot = z.infer<typeof coordinatorSnapshotSchema>;
export type CoordinatorTurn = z.infer<typeof coordinatorTurnSchema>;
export type CoordinatorConversation = z.infer<typeof coordinatorConversationSchema>;

export { TASK_NUMBER_PATTERN, taskTokens, firstTaskToken, formatTask, taskStatement } from './task-tokens.js';
/** Read no more than 1,200 characters from a delivered Request's referenced reply. */
export const coordinatorReplyGetInput = z.object({ message: z.string().min(1).max(256), from: z.number().int().positive().safe().default(1) }).strict();
