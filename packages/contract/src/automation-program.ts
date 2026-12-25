import { scopedEditApprovalSchema } from './scoped-settings.js';
import { z } from 'zod';
import { automationIdSchema } from '@alpacawork/raw/automation';
import { MAX_INSTRUCTION_BYTES, MAX_TITLE_LENGTH } from '@alpacawork/raw/values';
import { TASK_BASE_STATES } from '@alpacawork/raw/task-enums';
import { AUTOMATION_SIGNAL_DATA_BYTES, signalSenderSchema } from './automation.js';
import { changeReasonInputSchema } from './change-reason.js';
import { mayChangeTaskBaseState } from './task-policy.js';
import { runUsageNameSchema } from './usage-name.js';
import { automationSdkRunKindSchema, RUN_STATE_REASONS, runResultStateSchema } from './run-contract.js';
import { QUESTION_KINDS } from './task-schema.js';
import { digestSchema, projectIdSchema, runIdSchema, taskIdSchema, taskStateSchema } from './fields.js';
import { JSON_INPUT_DEPTH, JSON_VALUE_DEPTH, jsonInput, jsonRecord, jsonValue } from './json-value.js';

export const AUTOMATION_MAX_BYTES = 65_536;
export const AUTOMATION_BUNDLE_LIMITS = { files: 20, fileBytes: AUTOMATION_MAX_BYTES, totalBytes: 262_144, entry: 'main.ts' } as const;
export const AUTOMATION_BUNDLE_EXTENSIONS = ['.ts', '.mts', '.js', '.mjs', '.json'] as const;
export const AUTOMATION_DECLARATION_PATHS = ['alpacawork.d.ts', 'alpacawork-zod.d.ts'] as const;

export const AUTOMATION_FOLDER_LIMITS = { fileBytes: AUTOMATION_MAX_BYTES, files: 50, totalBytes: 1_048_576, edits: 20 } as const;
export const automationFolderPath = (id: string) => 'automations/' + automationIdSchema.parse(id);
export const isAutomationFolderPath = (path: string) => path.split('/')[0]?.toLowerCase() === 'automations';
export const automationFolderFilePathSchema = z.string().min(1).max(1024).regex(
  /^(?:(?!\.{1,2}\/)[a-zA-Z0-9._-]+\/){0,2}[a-zA-Z0-9._-]+\.(?:md|txt|json|jsonl|csv)(?![\s\S])/,
  'Use a relative text file path up to three segments deep',
);

export const AUTOMATION_SDK_CONTRACT_VERSION = 4;
export const AUTOMATION_DESTINATION_MAX_CHARS = 8192;

const declarationTypeRegistry = z.registry<{ typeName: string }>();
const registeredDeclarationNamedTypes: { name: string; schema: z.ZodType; io: 'input' | 'output' }[] = [];
function namedSchema<T extends z.ZodType>(typeName: string, schema: T, io?: 'input' | 'output'): T {
  declarationTypeRegistry.add(schema, { typeName });
  if (io) registeredDeclarationNamedTypes.push({ name: typeName, schema, io });
  return schema;
}
export const automationDeclarationNamedTypes: readonly { name: string; schema: z.ZodType; io: 'input' | 'output' }[] =
  registeredDeclarationNamedTypes;
export function automationDeclarationTypeName(schema: z.core.$ZodType): string | undefined {
  return declarationTypeRegistry.get(schema)?.typeName;
}

const date = z.iso.datetime();
const count = z.number().int().nonnegative();
const positive = z.number().int().positive();
const name = z.string().min(1).max(128);
const declaredName = namedSchema('DeclaredName', z.string().min(1).max(128));
const text = (max: number) => z.string().trim().min(1).max(max);
const line = text(300).refine(value => !/[\r\n]/.test(value), 'Write one line');
const bytes = (max: number) => z.string().refine(value => new TextEncoder().encode(value).length <= max,
  `Use at most ${max} UTF-8 bytes`);
namedSchema('Json', jsonValue, 'output');
namedSchema('Json', jsonInput);
namedSchema('Json', jsonRecord);
export { JSON_INPUT_DEPTH, JSON_VALUE_DEPTH, jsonInput, jsonRecord, jsonValue };
const jsonBytes = (schema: z.ZodType, max: number) => schema.superRefine((value, context) => {
  let text: string | undefined;
  try { text = JSON.stringify(value); } catch { return; }
  if (text !== undefined && new TextEncoder().encode(text).length > max)
    context.addIssue({ code: 'custom', message: `Use at most ${max} JSON bytes` });
});
const state = namedSchema('TaskBaseState', z.enum(TASK_BASE_STATES)
  .describe('Base workflow state of a task (excludes the hold overlay).'), 'output');
const nonblank = (max: number) => z.string().min(1).max(max).regex(/\S/);
const origin = namedSchema('AutomationOrigin', z.strictObject({
  automationId: automationIdSchema.describe('ID of the automation that created the task.'),
  name: z.string().describe('Name of the automation when it created the task.'),
  runNumber: positive.describe('Run number of the automation that created the task.'),
}).describe('Automation and run that created a task.'), 'output');
const task = namedSchema('EventTask', z.strictObject({
  id: taskIdSchema.describe('Task ID (for example, T12).'),
  title: z.string().describe('Current title of the task when the event was read.'),
  state: state.describe('Base state of the task when the event occurred, or its current base state if absent from history.'),
  userRequested: z.boolean().describe('Whether the task was requested directly by the user.'),
  origin: origin.nullable().describe('Automation that created the task, or null for non-automated tasks.'),
}).describe('Task metadata for the event (title is read at event-read time; state falls back to current state if absent from history).'), 'output');
const waitingFor = namedSchema('WaitingFor', z.enum(['ai', 'answer', 'review']).nullable()
  .describe('Whose turn the task is waiting on, or null when finished, stopped, failed, held, idle, or needing human attention.'), 'output');
export const sdkRunStates = ['queued', 'running', 'succeeded', 'failed', 'stopped', 'needs_review'] as const;
const sdkRunState = namedSchema('RunState', z.enum(sdkRunStates)
  .describe('Current lifecycle state of a run ("cancelled" is reported as "stopped").'), 'output');
export const runReplyStatuses = runResultStateSchema.options;
namedSchema('RunReplyStatus', z.enum(runReplyStatuses)
  .describe('Reason why a run reply is present or null.'), 'output');
const runAutomation = namedSchema('RunAutomation', z.strictObject({
  automationId: automationIdSchema.nullable().describe('ID of the automation that started this run, or null for an unsaved preview.'),
  runNumber: positive.nullable().describe('Automation run number that started this run, or null during a preview.'),
  kind: automationSdkRunKindSchema.describe('Kind of automation AI run (agent.run or coordinator.run).'),
}).describe('Automation metadata for runs started by agent.run or coordinator.run.'), 'output');
const sdkRun = namedSchema('Run', z.strictObject({
  id: z.string().describe('Run ID as requested (for example, R35192, or preview-run-1 during preview).'),
  actualRunId: z.string().describe('Actual run that executed the work after following joined and superseded runs (same as id if none).'),
  taskId: z.string().nullable().describe('Task ID this run belongs to, or null for automation-owned runs.'),
  state: sdkRunState.describe('Current lifecycle state of the actual run.'),
  reason: z.string().nullable().describe('Failure or stop reason recorded on the actual run, or null if none.'),
  agent: name.describe('Configured agent name that executed the actual run.'),
  model: name.nullable().describe('Model name used for the actual run, or null if not set.'),
  effort: name.nullable().describe('Effort level used for the actual run, or null if not set.'),
  startedAt: date.nullable().describe('ISO 8601 UTC start time of the actual run, or null if not yet started.'),
  endedAt: date.nullable().describe('ISO 8601 UTC end time of the actual run, or null if unfinished.'),
  preview: z.boolean().describe('True if this is a simulated preview run; false for a real run.'),
}).describe('Summary of an AI run returned in TaskDetail.lastRun and extended by RunDetail.'), 'output');
const runDetailFields = {
  automation: runAutomation.nullable().describe('Automation metadata for agent.run or coordinator.run runs, or null for task runs.'),
};
const sdkRunDetail = namedSchema('RunDetail', z.discriminatedUnion('replyStatus', [
  sdkRun.extend({
    ...runDetailFields,
    reply: z.string().describe('Final reply text of the actual run.'),
    replyStatus: z.literal('present').describe('The final reply text is available.'),
  }),
  sdkRun.extend({
    ...runDetailFields,
    reply: z.null().describe('Always null unless replyStatus is present.'),
    replyStatus: z.enum(['pending', 'missing', 'too_large', 'unreadable']).describe('Why the final reply text is unavailable.'),
  }),
]).describe('Detailed AI run information returned by runs.get.'), 'output');
const taskOwner = namedSchema('TaskOwner', z.strictObject({
  agent: name.describe('Configured agent name of the task owner.'),
  model: name.nullable().describe('Model name selected for the owner, or null if default.'),
  effort: name.nullable().describe('Effort level selected for the owner, or null if default.'),
}).describe('AI owner currently assigned to a task.'), 'output');
const taskReport = namedSchema('TaskReport', z.strictObject({
  at: date.describe('ISO 8601 UTC timestamp when the completion report was recorded.'),
  title: z.string().describe('Completion report title.'),
  description: z.string().describe('Untruncated completion report description written by the owner.'),
}).describe('Latest completion report recorded by the task owner.'), 'output');
const questionItem = namedSchema('QuestionItem', z.strictObject({
  kind: z.enum(QUESTION_KINDS).describe('"accept" asks whether to take a result as it is; "choose" asks for any other decision.'),
  text: z.string().describe('What the item asks.'),
  note: z.string().nullable().describe('Supplementary note, or null if none.'),
  choices: z.array(namedSchema('QuestionChoice', z.strictObject({
    name: z.string().describe('Choice name.'),
    description: z.string().nullable().describe('What the choice means, or null if none.'),
    recommended: z.string().nullable().describe('Why the asker recommends this choice, or null if it is not recommended.'),
  }).describe('One choice of a question item.'), 'output')).describe('Choices in the order asked (empty for a free-form item).'),
  stop: z.string().nullable().describe('What stopping the task means here when stopping is offered, or null.'),
}).describe('One item of a question.'), 'output');
const questionAnswer = namedSchema('QuestionAnswer', z.strictObject({
  kind: z.enum(['choice', 'other', 'stop', 'unmatched'])
    .describe('"choice" picked a choice, "other" none of them, "stop" stops the task, "unmatched" when the words of the answer name no choice (read event.description).'),
  choice: z.string().nullable().describe('Name of the picked choice when kind is "choice", or null otherwise.'),
}).describe('How one question item was answered.'), 'output');
const taskQuestion = namedSchema('TaskQuestion', z.strictObject({
  id: z.string().describe('Question ID.'),
  title: z.string().describe('Question title.'),
  description: z.string().describe('Question body and options.'),
  items: z.array(questionItem).describe('Question items in the order asked.'),
}).describe('Open question addressed to the user.'), 'output');
const sdkTaskSummary = namedSchema('Task', z.strictObject({
  id: z.string().describe('Task ID (for example, T12), or a simulated preview ID (preview-1 through preview-5) during preview.'),
  projectId: taskIdSchema.describe('Project ID that owns this task (for example, P1).'),
  parentId: taskIdSchema.nullable().describe('Parent task ID, or null when directly under the project.'),
  title: z.string().describe('Current task title.'),
  state: state.describe('Current base state of the task (waiting means awaiting user review).'),
  held: z.boolean().describe('Whether a person has placed the task on hold.'),
  waitingFor: waitingFor.describe('Whose turn the task is waiting on, or null when idle, finished, stopped, failed, held, or needing human attention.'),
  userRequested: z.boolean().describe('Whether the task was requested directly by the user or created with awaitReview: true.'),
  origin: origin.nullable().describe('Automation that created the task (inherited by child tasks), or null for non-automated tasks.'),
  createdAt: date.describe('ISO 8601 UTC timestamp when the task was created.'),
  updatedAt: date.describe('ISO 8601 UTC timestamp when the task content last changed.'),
  preview: z.boolean().describe('True if this is a simulated task created in the current preview; false for a real task.'),
}).describe('Summary of a task returned by tasks.list and extended by TaskDetail.'), 'output');
const eventBase = z.strictObject({
  ref: text(256).describe('Unique event reference ID.'),
  at: date.describe('ISO 8601 UTC timestamp of the event.'),
  manual: z.boolean().describe('False for automatic live triggers; true for all other runs (previews, trials, and manual runs).'),
});
const words = {
  task: task.describe('Task metadata for the event.'),
  title: z.string().describe('Log entry title, falling back to the task title when absent.'),
  description: bytes(AUTOMATION_MAX_BYTES).describe('Event description text, truncated to 65,536 UTF-8 bytes.'),
  descriptionTruncated: z.boolean().describe('Whether description was truncated at 65,536 UTF-8 bytes.'),
};
const taskFilter = {
  includeAutomated: z.boolean().optional()
    .describe('Include tasks created by automations and events caused by automations (defaults to false).'),
};
const states = oneOrMoreSchema(state);
const stateWhere = z.strictObject({
  from: states.optional().describe('Previous base state(s) to match (defaults to any base state).'),
  to: states.describe('Target base state(s) to match; must allow at least one reachable transition.'),
  userRequestedOnly: z.boolean().optional().describe('Match only tasks requested directly by the user (defaults to false).'),
  skills: z.array(runUsageNameSchema).min(1).refine(values => new Set(values).size === values.length, 'Choose each skill once')
    .optional().describe('Match only tasks that used at least one of these skill names (defaults to no skill filter).'),
  ...taskFilter,
}).refine(({ from, to, userRequestedOnly }) => (from === undefined ? TASK_BASE_STATES : [from].flat())
  .some(before => [to].flat().some(after => mayChangeTaskBaseState(before, after, userRequestedOnly))),
  { path: ['to'], error: 'Choose at least one state change the task can make' });
export const automationMessages = { human: ['answer', 'send_back', 'accept', 'instruction'], ai: ['report', 'question', 'answer', 'instruction'] } as const;
export const automationTaskChanges = ['created', 'held', 'released', 'archived', 'restored', 'question_closed'] as const;
export const automationMessageRoles = { human: ['user', 'coordinator'], ai: ['owner', 'member'] } as const;
const humanMessageType = namedSchema('HumanMessageType', z.enum(automationMessages.human)
  .describe('Message kinds sent by a person or the coordinator.'), 'output');
const aiMessageType = namedSchema('AiMessageType', z.enum(automationMessages.ai)
  .describe('Message kinds sent by an AI agent.'), 'output');
const taskChange = namedSchema('TaskChange', z.enum(automationTaskChanges)
  .describe('Task changes other than a base state transition or a message.'), 'output');
const humanMessageRole = namedSchema('HumanMessageRole', z.enum(automationMessageRoles.human)
  .describe('Human-side sender roles for task messages.'), 'output');
const aiRole = namedSchema('AiRole', z.enum(automationMessageRoles.ai)
  .describe('AI placement roles on a task.'), 'output');
const askedToFilter = z.enum(['user', 'task']).optional()
  .describe('Match only questions, and answers to them, addressed to the user ("user") or to the owner AI of a parent task ("task") (defaults to no filter).');
const messageWhere = z.discriminatedUnion('by', [
  z.strictObject({
    by: z.literal('human').describe('Match messages sent by a person or the coordinator.'),
    type: oneOrMoreSchema(humanMessageType).optional().describe('Human message kind(s) to match (defaults to any human message kind).'),
    role: oneOrMoreSchema(humanMessageRole).optional().describe('Human-side role(s) to match (defaults to user or coordinator).'),
    contains: nonblank(500).optional()
      .describe('Case-sensitive substring that must appear in the title or untruncated description (defaults to no text filter).'),
    askedTo: askedToFilter,
    ...taskFilter,
  }),
  z.strictObject({
    by: z.literal('ai').describe('Match messages sent by an AI agent.'),
    type: oneOrMoreSchema(aiMessageType).optional().describe('AI message kind(s) to match (defaults to any AI message kind).'),
    role: oneOrMoreSchema(aiRole).optional().describe('AI placement role(s) to match (defaults to owner or member).'),
    contains: nonblank(500).optional()
      .describe('Case-sensitive substring that must appear in the title or untruncated description (defaults to no text filter).'),
    askedTo: askedToFilter,
    ...taskFilter,
  }),
]);
export const automationRunStates = ['running', 'succeeded', 'failed', 'stopped'] as const;
const runState = namedSchema('TaskRunState', z.enum(automationRunStates)
  .describe('Lifecycle state reported by a run.state_changed event.'), 'output');
const runFailureReason = namedSchema('RunFailureReason', z.enum(RUN_STATE_REASONS.failed)
  .describe('Failure cause recorded when a run fails.'), 'output');
const run = namedSchema('TaskRun', z.strictObject({
  id: runIdSchema.describe('Run ID of the first attempt for the request (for example, R1).'),
  role: aiRole.describe('Placement role of the run attempt (owner or member).'),
  agent: name.describe('Configured agent name used for the attempt.'),
  model: name.nullable().describe('Model name selected for the attempt, or null if not set.'),
  effort: name.nullable().describe('Effort level selected for the attempt, or null if not set.'),
  reason: runFailureReason.nullable().describe('Failure reason when to is "failed", or null otherwise.'),
  startedAt: date.nullable().describe('ISO 8601 UTC start time of the attempt, or null if it never started.'),
  endedAt: date.nullable().describe('ISO 8601 UTC end time of the attempt, or null while running or if unrecorded.'),
}).describe('Details of the AI run attempt that produced a run.state_changed event (id is the first attempt ID for the request).'), 'output');

function oneOrMoreSchema<const T extends z.ZodEnum>(item: T, error?: string) {
  return z.union([item, z.array(item).min(1).max(item.options.length)
    .refine(values => new Set(values).size === values.length, 'Choose each value once')], { error });
}
const anyOf = <T>(expected: T | readonly T[] | undefined, actual: T) => expected === undefined || [expected].flat().includes(actual);
type MatchEvidence = { automated?: boolean; description?: string };
const taskMatches = (where: { includeAutomated?: boolean }, event: { task: z.infer<typeof task> }, evidence?: MatchEvidence) =>
  !!where.includeAutomated || !evidence?.automated && event.task.origin === null;

type EventDisplay = { title: string | null; fields: [string, string][] };
export const automationSignalTitleKeys = ['text', 'message', 'title', 'summary', 'name'] as const;
export function automationSignalDisplay(entries: readonly (readonly [string, string, string])[]): EventDisplay {
  const fields: EventDisplay['fields'] = entries.map(([key, value]) => [key, value]);
  const words = automationSignalTitleKeys.map(key =>
    entries.find(([name, , type]) => name === key && type === 'text')?.[1]).find(value => value !== undefined);
  return { title: words ?? (fields[0] ? `${fields[0][0]}: ${fields[0][1]}` : null), fields };
}
export function automationSignalDataDisplay(data: unknown): EventDisplay {
  const object = data !== null && typeof data === 'object' && !Array.isArray(data) ? data : {};
  return automationSignalDisplay(Object.entries(object).map(([name, value]) => typeof value === 'string'
    ? [name, value, 'text'] : [name, JSON.stringify(value), 'json']));
}
const taskDisplay = (event: { task: { id: string; title?: string }; title: string }, fields: EventDisplay['fields']): EventDisplay =>
  ({ title: `${event.task.id} ${event.title || event.task.title || ""}`, fields: [['task', event.task.id], ...fields] });
const taskExample = {
  task: { id: 'T1', title: '', state: 'waiting', userRequested: true, origin: null },
  title: '', description: '', descriptionTruncated: false,
};

function eventDefinition<const K extends string, const Source extends string, W extends z.ZodType,
  E extends z.core.$ZodTypeDiscriminable>(kind: K, where: W, event: E,
  definition: {
    textKey: string; textFormat?: 'schedule' | 'state' | 'message' | 'changed' | 'run';
    source: Source; coalesce?: boolean; candidates: 'next' | 'task' | 'retained';
    taskRecord?: { event: 'state_changed' | 'message_received' | 'task_changed' | 'run_state_changed'; fields: readonly string[] };
    onDescription?: string;
    whereDescription?: string;
    matches: (where: z.output<W>, event: z.output<E>, evidence?: MatchEvidence) => boolean;
    example: (at: string) => object;
    written?: (at: string, input: unknown) => object;
    manual?: (at: string) => z.output<E>;
    display: (event: z.output<E>) => EventDisplay;
  }) {
  const onEvent = definition.onDescription ? z.literal(kind).describe(definition.onDescription) : z.literal(kind);
  const onWhere = definition.whereDescription ? where.describe(definition.whereDescription) : where;
  return { ...definition, kind, on: z.strictObject({ event: onEvent, where: onWhere }), where, event };
}

const signalSender = namedSchema('SignalSender', signalSenderSchema, 'output');
const signalItemShape = {
  at: date.describe('ISO 8601 UTC timestamp when this signal was received.'),
  by: signalSender.describe('Who sent this signal.'),
  key: z.string().max(512).nullable().describe('Caller-supplied idempotency key, or null if none was sent.'),
};
const signalDataDescription = 'JSON value delivered with this signal (up to 64 KiB; incoming deliveries also enforce max nesting depth 8).';
const signalItemDescription = 'One signal delivery included in a signal event batch.';
const signalItem = namedSchema('SignalItem', z.strictObject({
  ...signalItemShape,
  data: jsonBytes(jsonRecord, AUTOMATION_SIGNAL_DATA_BYTES).describe(signalDataDescription),
}).describe(signalItemDescription), 'output');
const signalItemInput = z.strictObject({
  ...signalItemShape,
  data: jsonBytes(jsonValue, AUTOMATION_SIGNAL_DATA_BYTES).describe(signalDataDescription),
}).describe(signalItemDescription);
const signalEventSchema = <Item extends z.ZodType>(item: Item) => eventBase.extend({
  ref: text(256).describe('UUID of the first signal accepted into this batch (written-<at> when synthesized in the UI; caller-supplied ref in CLI --event-file).'),
  at: date.describe('ISO 8601 UTC timestamp of the batch event.'),
  kind: z.literal('signal').describe('Trigger event kind identifier.'),
  count: positive.describe('Total number of signals coalesced into this batch.'),
  firstAt: date.describe('ISO 8601 UTC timestamp of the earliest signal in this batch.'),
  lastAt: date.describe('ISO 8601 UTC timestamp of the latest signal in this batch.'),
  items: z.array(item).max(20).describe('Up to the 20 newest signal deliveries in this batch, ordered newest first.'),
}).describe('Occurs when one or more external signals arrive via CLI or webhook (pending signals coalesce into one batch).');

const eventQuestion = namedSchema('EventQuestion', z.strictObject({
  id: z.string().describe('Question ID, the same on every event about the question.'),
  title: z.string().describe('Question title.'),
  askedTo: taskIdSchema.nullable().describe('ID of the task whose owner AI must answer, or null when the user must answer.'),
  state: z.enum(['open', 'answered', 'withdrawn', 'expired']).describe('State of the question once this event was recorded.'),
  items: z.array(namedSchema('EventQuestionItem', questionItem.extend({
    answer: questionAnswer.nullable().describe('How this item was answered, or null unless state is "answered".'),
  }).describe('One item of the question and its answer.'), 'output')).describe('Question items in the order asked.'),
}).describe('Question an event is about.'), 'output');
const eventQuestionField = eventQuestion.optional();

const taskMessageCommon = eventBase.extend({
  ref: text(256).describe('Task log entry ID that recorded the message.'),
  at: date.describe('ISO 8601 UTC timestamp when the message was recorded.'),
  kind: z.literal('task.message').describe('Trigger event kind identifier.'),
  ...words,
  task: task.describe('Task metadata for the message event.'),
  description: bytes(AUTOMATION_MAX_BYTES)
    .describe('Message body (answer, request, question with options, or report), truncated to 65,536 UTF-8 bytes.'),
  question: eventQuestionField.describe('Question asked or answered; present when type is "question" or "answer".'),
});

export const automationEvents = {
  schedule: eventDefinition(
    'schedule',
    z.strictObject({
      cron: nonblank(160)
        .describe('Five-field cron expression (minute, hour, day of month, month, day of week) in the automation timezone.'),
    }),
    eventBase.extend({
      ref: text(256).describe('Scheduled ISO 8601 UTC timestamp (written-<at> when synthesized in the UI; caller-supplied ref in CLI --event-file).'),
      kind: z.literal('schedule').describe('Trigger event kind identifier.'),
      scheduledAt: date.describe('ISO 8601 UTC timestamp for which this run was scheduled.'),
    }).describe('Occurs when a scheduled cron time is reached.'),
    {
      textKey: 'trigger.schedule', textFormat: 'schedule', source: 'schedule', candidates: 'next',
      onDescription: 'Run on a recurring cron schedule.',
      whereDescription: 'Schedule expression settings.',
      matches: () => true, example: at => ({ scheduledAt: at }),
      manual: at => ({ kind: 'schedule' as const, ref: at, at, manual: true, scheduledAt: at }),
      display: event => ({ title: null, fields: [['scheduledAt', event.scheduledAt]] }),
    },
  ),
  'task.state_changed': eventDefinition(
    'task.state_changed',
    stateWhere,
    eventBase.extend({
      ref: text(256).describe('Task log entry ID that recorded the state change.'),
      at: date.describe('ISO 8601 UTC timestamp when the state change was recorded.'),
      kind: z.literal('task.state_changed').describe('Trigger event kind identifier.'),
      ...words,
      task: task.describe('Task metadata for the state-change event.'),
      description: bytes(AUTOMATION_MAX_BYTES).describe('Log entry description text, truncated to 65,536 UTF-8 bytes.'),
      from: state.describe('Base state before the transition.'),
      to: state.describe('Base state after the transition.'),
    }).describe('Occurs when a task changes its base workflow state (hold changes do not fire this event).'),
    {
      textKey: 'trigger.state', textFormat: 'state', source: 'task_event', candidates: 'task',
      taskRecord: { event: 'state_changed', fields: ['from', 'to'] },
      onDescription: 'Run when a task changes its base workflow state.',
      whereDescription: 'Filters for task state transitions.',
      matches: (where, event, evidence) => taskMatches(where, event, evidence) && anyOf(where.from, event.from) && anyOf(where.to, event.to)
        && (!where.userRequestedOnly || event.task.userRequested),
      example: () => ({ ...taskExample, from: 'doing', to: 'waiting' }),
      display: event => taskDisplay(event, [['from', event.from], ['to', event.to]]),
    },
  ),
  'task.message': eventDefinition(
    'task.message',
    messageWhere,
    z.discriminatedUnion('by', [
      taskMessageCommon.extend({
        by: z.literal('human').describe('Indicates the message was sent by a person or the coordinator.'),
        type: humanMessageType.describe('Human message kind (answer, send_back, accept, or instruction).'),
        role: humanMessageRole.describe('Human-side sender role (user or coordinator).'),
      }),
      taskMessageCommon.extend({
        by: z.literal('ai').describe('Indicates the message was sent by an AI agent.'),
        type: aiMessageType.describe('AI message kind (report, question, answer, or instruction).'),
        role: aiRole.describe('AI placement role (owner or member).'),
      }),
    ]).describe('Occurs when a person, coordinator, or AI sends a message on a task (ordinary comments do not fire this event).'),
    {
      textKey: 'trigger.message', textFormat: 'message', source: 'task_event', candidates: 'task',
      taskRecord: { event: 'message_received', fields: ['by', 'type', 'role', 'question'] },
      onDescription: 'Run when a person or AI sends a message on a task.',
      whereDescription: 'Filters for task messages, narrowed by sender.',
      matches: (where, event, evidence) => taskMatches(where, event, evidence) && where.by === event.by && anyOf<string>(where.type, event.type)
        && anyOf<string>(where.role, event.role)
        && (!where.askedTo || !!event.question && where.askedTo === (event.question.askedTo === null ? 'user' : 'task'))
        && (!where.contains || event.title.includes(where.contains) || (evidence?.description ?? event.description).includes(where.contains)),
      example: () => ({ ...taskExample, by: 'human', type: 'instruction', role: 'user' }),
      display: event => taskDisplay(event, [['by', event.by], ['type', event.type]]),
    },
  ),
  'task.changed': eventDefinition(
    'task.changed',
    z.strictObject({
      type: oneOrMoreSchema(taskChange).describe('Change(s) to match.'),
      ...taskFilter,
    }),
    eventBase.extend({
      ref: text(256).describe('Task log entry ID that recorded the change.'),
      at: date.describe('ISO 8601 UTC timestamp when the change was recorded.'),
      kind: z.literal('task.changed').describe('Trigger event kind identifier.'),
      ...words,
      task: task.describe('Task metadata for the change event.'),
      type: taskChange.describe('Change that occurred.'),
      question: eventQuestionField.describe('Question that closed; present when type is "question_closed".'),
    }).describe('Occurs when a task is created, held, released, archived or restored, or its question closes without an answer.'),
    {
      textKey: 'trigger.changed', textFormat: 'changed', source: 'task_event', candidates: 'task',
      taskRecord: { event: 'task_changed', fields: ['type', 'question'] },
      onDescription: 'Run when a task changes in a way that is neither a base state transition nor a message.',
      whereDescription: 'Filters for task changes.',
      matches: (where, event, evidence) => taskMatches(where, event, evidence) && anyOf(where.type, event.type),
      example: () => ({ ...taskExample, type: 'archived' }),
      display: event => taskDisplay(event, [['change', event.type]]),
    },
  ),
  'run.state_changed': eventDefinition(
    'run.state_changed',
    z.strictObject({
      to: oneOrMoreSchema(runState).describe('Target run state(s) to match.'),
      role: oneOrMoreSchema(aiRole).optional().describe('AI placement role(s) to match (defaults to owner or member).'),
      includeAutomated: z.boolean().optional().describe('Include runs on tasks created by automations (defaults to false).'),
    }),
    eventBase.extend({
      ref: text(256).describe('Run event ID in "<runId>.<to>" form (for example, R1.failed).'),
      at: date.describe('ISO 8601 UTC timestamp when the run state changed.'),
      kind: z.literal('run.state_changed').describe('Trigger event kind identifier.'),
      ...words,
      task: task.describe('Task metadata for the run state-change event.'),
      title: z.string().describe('Instruction title (or first line of the request body up to 120 characters) when running, or the first line of the final reply (up to 120 characters, empty if absent) when ended.'),
      description: bytes(AUTOMATION_MAX_BYTES)
        .describe('Request body when running, or the final reply text when ended (empty if unavailable), truncated to 65,536 UTF-8 bytes.'),
      to: runState.describe('New run state that triggered this event.'),
      run: run.describe('Details of the run attempt.'),
    }).describe('Occurs when an AI run on a task initially starts running (not fallback retries) or ends in succeeded, unsuperseded failed, or stopped (needs_review does not fire this event).'),
    {
      textKey: 'trigger.run', textFormat: 'run', source: 'task_event', candidates: 'task',
      taskRecord: { event: 'run_state_changed', fields: ['to', 'run'] },
      onDescription: 'Run when an AI run starts or ends.',
      whereDescription: 'Filters for AI run state transitions.',
      matches: (where, event, evidence) => taskMatches(where, event, evidence)
        && anyOf(where.to, event.to) && anyOf(where.role, event.run.role),
      example: () => ({ ...taskExample, to: 'failed', run: { id: 'R1', role: 'owner', agent: 'claude',
        model: 'haiku', effort: 'low', reason: 'exit', startedAt: null, endedAt: null } }),
      display: event => taskDisplay(event, [['run', event.run.id], ['runState', event.to], ['role', event.run.role]]),
    },
  ),
  signal: eventDefinition(
    'signal',
    z.undefined().optional(),
    signalEventSchema(signalItem),
    {
      textKey: 'trigger.signal', source: 'signal', coalesce: true, candidates: 'retained',
      onDescription: 'Run when an external signal arrives via CLI or webhook.',
      whereDescription: 'Omit for signal triggers; signal accepts no filter.',
      matches: () => true, example: () => ({}),
      written: (at, data) => ({ count: 1, firstAt: at, lastAt: at, items: [{ at, by: { kind: 'human' }, key: null, data }] }),
      display: event => automationSignalDataDisplay(event.items[0]?.data),
    },
  ),
} as const;

export function automationEventSchemas<const Row extends { on: z.ZodObject; event: z.core.$ZodTypeDiscriminable }>(
  rows: readonly [Row, ...Row[]],
) {
  return {
    on: z.discriminatedUnion('event', rows.map(row => row.on) as [Row['on'], ...Row['on'][]]),
    event: z.discriminatedUnion('kind', rows.map(row => row.event) as [Row['event'], ...Row['event'][]]),
  };
}
type AutomationEventRow = (typeof automationEvents)[keyof typeof automationEvents];
const eventSchemas = automationEventSchemas(Object.values(automationEvents) as [AutomationEventRow, ...AutomationEventRow[]]);
const inputEventRows = Object.entries(automationEvents).map(([kind, row]) => kind === 'signal'
  ? { ...row, event: signalEventSchema(signalItemInput) }
  : row);
const inputEventSchemas = automationEventSchemas(inputEventRows as unknown as [AutomationEventRow, ...AutomationEventRow[]]);
export const automationOnSchema = namedSchema('AutomationTrigger',
  eventSchemas.on.describe('Trigger event and filter configuration in config.on.'), 'input');
export const automationEventSchema = eventSchemas.event.describe('Trigger event delivered to an automation.');
export const automationEventInputSchema = z.preprocess(
  value => value && typeof value === 'object' && !Array.isArray(value) ? { ...value, manual: true } : value,
  inputEventSchemas.event.describe('Hand-supplied trigger event input.'),
);
export type ProgramAutomationEvent = z.infer<typeof automationEventSchema>;
export type ProgramAutomationOn = z.infer<typeof automationOnSchema>;
export const automationEventKindSchema = z.enum(Object.keys(automationEvents) as (keyof typeof automationEvents)[]).describe('Trigger event kind identifier.');
export type AutomationEventKind = z.infer<typeof automationEventKindSchema>;
export function automationEventSource(kind: unknown) {
  const result = automationEventKindSchema.safeParse(kind);
  return result.success ? automationEvents[result.data].source : undefined;
}
export const automationEventReferenceSchema = eventBase.pick({ ref: true, manual: true }).extend({ kind: automationEventKindSchema }).describe('Compact reference to the trigger event that started a run; retained full event data is returned separately as the outer event field of the run view.');

export function automationEventMatches(on: ProgramAutomationOn, event: ProgramAutomationEvent, evidence?: MatchEvidence): boolean {
  // The shared discriminator ties each event's shape to that row's where filter.
  return on.event === event.kind && automationEvents[on.event].matches(on.where as never, event as never, evidence);
}

export function automationEventDisplay(event: ProgramAutomationEvent): EventDisplay {
  return automationEvents[event.kind].display(event as never);
}

export function automationWrittenEvent(kind: AutomationEventKind, at: string, value: unknown) {
  const { written } = automationEvents[kind];
  const fields = written ? written(at, value)
    : value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return { kind, ref: `written-${at}`, at, manual: true, ...fields };
}

const ai = namedSchema('AiConfig', z.strictObject({
  agent: name.describe('Configured agent name.'),
  model: name.nullable().describe('Model name, or null to use the agent default.'),
  effort: name.nullable().describe('Effort level, or null to use the agent default.'),
}).describe('AI agent configuration declared in config.uses.ai.'), 'input');
export const AUTOMATION_MAX_PHASE_MINUTES = 60;
export type AutomationAi = z.infer<typeof ai>;
const automationLimitsSchema = namedSchema('AutomationLimits', z.strictObject({
  perDay: z.number().int().min(1).max(200).describe('Maximum live runs per day in the automation timezone (1 to 200).'),
  cooldownMinutes: z.number().int().min(0).max(1440).optional()
    .describe('Minimum minutes between live runs (0 to 1440; defaults to 0).'),
  waitForPrevious: z.boolean().optional()
    .describe('Whether to wait while a task requested by the previous live run is held or in todo, doing, or error (defaults to true; unheld waiting tasks do not block).'),
  until: z.iso.date().optional()
    .describe('Inclusive stop date in YYYY-MM-DD evaluated in the automation timezone (defaults to no end date).'),
  timeoutMinutes: z.number().int().min(1).max(AUTOMATION_MAX_PHASE_MINUTES).optional()
    .describe('Maximum minutes allowed for run() (1 to 60; defaults to 10; condition() always has 60 seconds).'),
  aiCallsPerDay: z.number().int().min(1).max(200).optional()
    .describe('Maximum live agent.run and coordinator.run calls per day for this automation (1 to 200; defaults to 20).'),
  tasksPerRun: z.number().int().min(0).max(5).optional()
    .describe('Maximum distinct tasks created or requested per run (0 to 5; defaults to 0; must be 0 when includeAutomated is true).'),
}).describe('Execution limits and safety guards for an automation.'), 'input');
const automationUsesSchema = namedSchema('AutomationUses', z.strictObject({
  ai: z.record(name, ai).optional().describe('Named AI configurations available to agent.run, coordinator.run, tasks.request, and tasks.createAndRequest (defaults to none).'),
  destinations: z.array(declaredName).refine(names => new Set(names).size === names.length, 'Use each destination once')
    .optional().describe('Unique names of project HTTP destinations available to destinations.get and destinations.send (defaults to none; can be saved in drafts before configuring destinations, required before enabling).'),
  coordinator: z.boolean().optional()
    .describe('Allow reading coordinator context (memo and subsequent user messages) and running as the coordinator (defaults to false).'),
}).describe('External AI models, HTTP destinations, and coordinator access declared for the automation.'), 'input');
export const automationConfigSchema = z.strictObject({
  on: automationOnSchema.describe('Trigger event and filter conditions.'),
  timezone: text(128).optional()
    .describe('IANA timezone for cron, limits.until, and daily counts (defaults to the host timezone).'),
  limits: automationLimitsSchema.describe('Daily run cap, cooldown, timeout, and creation limits.'),
  uses: automationUsesSchema.optional()
    .describe('AI models, HTTP destinations, and coordinator access declared for this automation (defaults to none).'),
}).describe('Top-level configuration exported as config from main.ts.')
  .refine(({ on, limits }) => !(on.where && 'includeAutomated' in on.where && on.where.includeAutomated && (limits.tasksPerRun ?? 0) > 0),
    { path: ['limits', 'tasksPerRun'], message: 'Automations triggered by automated tasks cannot create tasks' });
export type AutomationConfig = z.infer<typeof automationConfigSchema>;
export type AutomationAccess = { coordinator?: boolean; destinations?: readonly string[] };
/** Whether a version adds coordinator access or a destination over the running version. */
export function automationAddsAccess(live: AutomationAccess | null, latest: AutomationAccess): boolean {
  if (latest.coordinator === true && live?.coordinator !== true) return true;
  const configured = new Set(live?.destinations ?? []);
  return (latest.destinations ?? []).some(name => !configured.has(name));
}

export const automationTaskRecordSchema = namedSchema('TaskRecord', z.strictObject({
  at: date.describe('ISO 8601 UTC timestamp when the record was written.'),
  by: z.enum(['human', 'ai', 'automation']).describe('Actor category that wrote the record.'),
  kind: z.enum(['report', 'question', 'answer', 'send_back', 'accept', 'instruction', 'comment'])
    .describe('Kind of task history record.'),
  title: z.string().describe('Record title, or an empty string if none.'),
  description: bytes(16_384).describe('Record body text, truncated to 16,384 UTF-8 bytes.'),
  truncated: z.boolean().describe('Whether description was truncated at 16,384 UTF-8 bytes.'),
}).describe('One history record on a task.'), 'output');
const taskSkillsSchema = namedSchema('TaskSkills', z.strictObject({
  names: z.array(z.string()).describe('Sorted unique skill names observed across runs of the task.'),
  complete: z.boolean().describe('Whether skill tallying has finished for every run of the task.'),
}).describe('Skills observed on runs of a task.'), 'output');
const sdkTaskDetail = namedSchema('TaskDetail', sdkTaskSummary.extend({
  owner: taskOwner.nullable().describe('Currently assigned owner AI, or null if unassigned.'),
  lastRun: sdkRun.nullable().describe('Latest owner run (excluding worker runs), or null if none.'),
  canRequest: z.boolean().describe('Whether this caller can currently send tasks.request to the task.'),
  report: taskReport.nullable().describe('Latest completion report from the owner, or null if none.'),
  question: taskQuestion.nullable().describe('Open user-addressed question on the task, or null if none.'),
  values: z.record(z.string(), jsonRecord).describe('Task field values (such as goal or conclusion).'),
  records: z.array(automationTaskRecordSchema).max(50).describe('Up to 50 most recent history records on the task, newest first.'),
  skills: taskSkillsSchema.nullable().describe('Observed skills on runs of the task, or null if no runs have been tallied yet.'),
}).describe('Full task details returned by tasks.get and tasks.wait.'), 'output');
export type SdkRun = z.infer<typeof sdkRun>;
export type SdkRunDetail = z.infer<typeof sdkRunDetail>;
export type SdkTask = z.infer<typeof sdkTaskSummary>;
export type SdkQuestionItem = z.infer<typeof questionItem>;
export type AutomationEventQuestion = z.infer<typeof eventQuestion>;
export type SdkTaskDetail = z.infer<typeof sdkTaskDetail>;
export const coordinatorContextSchema = namedSchema('CoordinatorContext', z.strictObject({
  memo: z.strictObject({
    text: z.string().describe('Current coordinator memo text.'),
    updatedAt: date.describe('ISO 8601 UTC timestamp when the memo was last updated.'),
  }).nullable().describe('Current coordinator memo, or null if none is set or no conversation is open.'),
  messages: z.array(z.strictObject({
    at: date.describe('ISO 8601 UTC timestamp when the user sent this message.'),
    text: z.string().describe('User message text.'),
  })).describe('User messages sent after the memo, ordered oldest first (up to 8 messages and 8 KiB total).'),
  truncated: z.boolean().describe('True if older user messages were omitted to stay within the 8-message or 8 KiB limit.'),
}).describe('Coordinator memo and subsequent user messages.'), 'output');
export type CoordinatorContext = z.infer<typeof coordinatorContextSchema>;
const destination = {
  to: name.describe('Name of an HTTP destination declared in config.uses.destinations.'),
  path: z.string().max(8192).optional()
    .describe('Optional relative path appended to the destination URL (up to 8,192 characters; no scheme, "#", "..", control characters, escape outside the base path, or conflicting query keys; defaults to the base URL).'),
};
const httpStatus = z.number().int().min(100).max(599);
const destinationGetResponse = z.strictObject({
  status: httpStatus.describe('HTTP status code below 500 other than 429 (429 and 5xx throw AlpacaworkError after retries).'),
  body: z.string().nullable()
    .describe('UTF-8 response body up to 64 KiB with credentials redacted, or null if empty, over 64 KiB, or interrupted.'),
}).describe('HTTP GET response returned by destinations.get.');
const destinationSendResponse = z.discriminatedUnion('preview', [
  z.strictObject({
    preview: z.literal(false).describe('False when the HTTP request was actually sent.'),
    status: httpStatus.describe('HTTP status code below 500 other than 429 (429 and 5xx throw AlpacaworkError after retries).'),
    body: z.string().nullable()
      .describe('UTF-8 response body up to 64 KiB with credentials redacted, or null if empty, over 64 KiB, or interrupted.'),
  }),
  z.strictObject({
    preview: z.literal(true).describe('True when simulated during preview without sending an HTTP request.'),
    status: z.null().describe('Always null during preview.'),
    body: z.null().describe('Always null during preview.'),
  }),
]).describe('HTTP response returned by destinations.send, or a preview placeholder when simulated.');
const project = taskIdSchema.regex(/^P/, 'Use a project ID');
const instruction = bytes(MAX_INSTRUCTION_BYTES);
const nonblankInstruction = instruction.refine(value => !!value.trim(), 'Provide an instruction');
const taskTitle = text(MAX_TITLE_LENGTH);
const taskTitleField = taskTitle.describe('Title for the new task.');
const taskAwaitReviewField = z.boolean().optional().describe('Whether the completed task waits for user review (defaults to false).');
const taskInstructionField = nonblankInstruction.describe('Work instruction for the AI (up to 160 KiB UTF-8, including the appended reference-data note when data is provided; must not be blank).');
const taskDataField = jsonBytes(jsonValue, AUTOMATION_MAX_BYTES).optional()
  .describe(`Optional JSON reference material saved with this request (up to 64 KiB and ${JSON_VALUE_DEPTH} nesting levels; defaults to none).`);
export const automationAiPurposeSchema = z.string().trim().min(1).max(40).refine(value => !/[\r\n]/.test(value), 'Write one line')
  .describe('Short description of what this AI call does, shown on the automation screen\'s AI pills (up to 40 characters). Write a literal string directly in the call object; a call with spread properties gets no pill, and a variable value shows a default label for the call instead.');
const taskCommentBodyFields = {
  title: taskTitle.describe('Comment title.'),
  description: bytes(16_384).describe('Comment body text (up to 16,384 UTF-8 bytes).'),
};
const taskListCommonFields = {
  title: taskTitle.optional().describe('Exact task title to match (defaults to any title).'),
  state: z.union([state, z.array(state).min(1)]).optional().describe('Base state(s) to match (defaults to any base state).'),
  since: date.optional().describe('ISO 8601 UTC timestamp; return only tasks created strictly after this time (defaults to no lower bound).'),
};
const aiChoice = z.union([
  name,
  z.array(name).min(1).max(20).refine(values => new Set(values).size === values.length, 'Choose each AI once'),
]).describe('An AI name declared in config.uses.ai, or an ordered fallback array of 1 to 20 distinct AI names.');
const taskCreateFields = {
  title: taskTitleField,
  projectId: project.optional()
    .describe('Target project ID (defaults to the automation project, or the event task project for global task-event automations; required for global schedule or signal automations).'),
  awaitReview: taskAwaitReviewField,
};
const taskRequestFields = {
  instruction: taskInstructionField,
  data: taskDataField,
  ai: aiChoice.optional().describe('Name or ordered fallback list of 1 to 20 distinct AI names declared in config.uses.ai when placing a new owner (omit to use the workspace default AI stack, or when the task already has an owner).'),
  purpose: automationAiPurposeSchema.optional(),
  urgent: z.boolean().optional()
    .describe('Whether to mark the request urgent in live runs (defaults to false; ignored in trials).'),
};

type RecordedInput = Record<string, unknown>;
const recordInput = (input: RecordedInput) => ({ target: null, input });
const recordTaskInput = (input: RecordedInput) => ({ target: { task: input.taskId }, input });
const recordNamedInput = (name: unknown, input: RecordedInput) => ({ target: { name }, input });

const folderPath = automationFolderFilePathSchema.describe('Relative UTF-8 text file path within this automation’s folder.');
const folderProjectId = projectIdSchema.optional()
  .describe('Project ID whose automation folder to access (defaults to the automation’s project, or the event task’s project for a global automation; required for global schedule and signal automations).');
const folderLocation = namedSchema('FolderLocation', z.strictObject({
  projectId: projectIdSchema.describe('Project ID that contains the automation folder.'),
  path: z.string().describe('Relative folder path within the project files (automations/<automationId>).'),
}).describe('Location of this automation’s folder within the project’s files.'), 'output');
const folderFile = namedSchema('FolderFile', z.strictObject({
  path: folderPath,
  bytes: count.describe('Byte length of the UTF-8 file.'),
  digest: digestSchema.describe('SHA-256 digest of the file.'),
  updatedAt: date.describe('ISO 8601 UTC timestamp when the file was last updated.'),
}).describe('Metadata of a file within the automation’s folder.'), 'output');
const folderWrite = namedSchema('FolderWrite', z.strictObject({
  path: folderPath,
  bytes: count.describe('Byte length of the saved UTF-8 text.'),
  digest: digestSchema.describe('SHA-256 digest of the saved text; supply it as expectedDigest to replace or edit the file.'),
  preview: z.boolean().describe('True when the write was simulated in a preview and not saved to disk; false when saved.'),
}).describe('Metadata of a saved automation folder text file. During preview the change is visible only to that preview.'), 'output');
const folderEdit = namedSchema('FolderEdit', z.strictObject({
  oldText: z.string().describe('Text that must occur exactly once in the current file, or an empty string to append to the end.'),
  newText: z.string().describe('Replacement text, or text to append when oldText is empty.'),
}).describe('One ordered text replacement applied to the result of the preceding edit.'), 'input');
const folderOperation = { phase: 'both', grant: 'folder' } as const;
const recordFolderInput = ({ path, projectId }: RecordedInput) =>
  recordInput(projectId === undefined ? { path } : { path, projectId });

const listCursor = z.string().min(1).max(256).regex(/^[A-Za-z0-9_-]+$/);
const taskListCursorField = listCursor.optional().describe('Pagination cursor returned as nextCursor by a previous tasks.list call.');
const taskGetOutputSchema = z.strictObject({
  task: sdkTaskDetail.describe('Task details.'),
}).describe('Result returned by tasks.get.');
const runGetOutputSchema = z.strictObject({
  run: sdkRunDetail.describe('AI run details and final reply.'),
}).describe('Result returned by runs.get.');
const taskListOutputSchema = (tasksDescription: string) => z.strictObject({
  tasks: z.array(sdkTaskSummary).describe(tasksDescription),
  nextCursor: listCursor.nullable().describe('Cursor for the next page, or null when no further pages exist.'),
}).describe('Paginated list of matching active tasks returned by tasks.list.');
export const automationTaskListCursorSchema = z.tuple([date, positive.max(Number.MAX_SAFE_INTEGER)]);
const recordRunInput = (input: RecordedInput) => ({ target: { run: input.runId }, input });

export const sdkAiSchema = namedSchema('Ai', z.strictObject({
  agent: name.describe('Configured agent name from server settings.'),
  model: name.optional().describe('Optional model name for the agent (defaults to the agent setting).'),
  effort: name.optional().describe('Optional effort level for the agent (defaults to the agent setting).'),
}).describe('AI selection for placing a task owner via the external SDK.'), 'input');
export type SdkAi = z.infer<typeof sdkAiSchema>;
const sdkAiChoice = z.union([
  sdkAiSchema,
  z.array(sdkAiSchema).min(1).max(20),
]);
const sdkTaskId = taskIdSchema.describe('Task ID (for example, T12).');
const sdkProjectId = project.describe('Target project ID (for example, P1).');
const sdkRunId = runIdSchema.describe('Run ID (for example, R35192).');
const sdkQuestionId = z.string().min(1).max(256).describe('Question ID returned in TaskDetail.question.id.');
const sdkPreviewFalse = z.boolean().describe('True when the operation was simulated during an automation preview; false in live and trial runs.');
const sdkTaskCreateInput = z.strictObject({
  projectId: sdkProjectId,
  title: taskTitleField,
  awaitReview: taskAwaitReviewField,
}).describe('Input for tasks.create.');
const sdkTaskRequestInput = z.strictObject({
  taskId: sdkTaskId,
  instruction: taskInstructionField,
  data: taskDataField,
  ai: sdkAiChoice.optional().describe('AI or ordered fallback list of AIs when placing a new owner (omit to use the workspace default AI stack, or when the task already has an owner).'),
}).describe('Input for tasks.request.');
const sdkTaskCreateAndRequestInput = z.strictObject({
  projectId: sdkProjectId,
  title: taskTitleField,
  awaitReview: taskAwaitReviewField,
  instruction: taskInstructionField,
  data: taskDataField,
  ai: sdkAiChoice.optional().describe('AI or ordered fallback list of AIs when placing the owner (omit to use the workspace default AI stack).'),
}).describe('Input for tasks.createAndRequest.');
const sdkTaskStopInput = z.strictObject({
  taskId: sdkTaskId,
}).describe('Input for tasks.stop.');
const sdkTaskCommentInput = z.strictObject({
  taskId: sdkTaskId,
  ...taskCommentBodyFields,
}).describe('Input for tasks.comment.');
const sdkTaskAnswerInput = z.strictObject({
  questionId: sdkQuestionId,
  answer: nonblankInstruction.describe('Answer text for the open user-addressed question (up to 160 KiB UTF-8; must not be blank).'),
}).describe('Input for tasks.answer.');
const sdkTaskGetInput = z.strictObject({
  taskId: sdkTaskId,
}).describe('Input for tasks.get.');
const sdkTaskListInput = z.strictObject({
  projectId: project.optional().describe('Target project ID (omit to list across all accessible projects).'),
  automationId: automationIdSchema.optional().describe('Return only tasks directly created by this automation under a project, excluding child tasks.'),
  ...taskListCommonFields,
  limit: z.coerce.number().int().min(1).max(100).optional().describe('Maximum number of active tasks to return (1 to 100; defaults to 20).'),
  cursor: taskListCursorField,
}).describe('Filter options for tasks.list.');
const sdkRunGetInput = z.strictObject({
  runId: sdkRunId,
}).describe('Input for runs.get.');

export const sdkCommandInputs = {
  taskCreate: sdkTaskCreateInput,
  taskRequest: sdkTaskRequestInput,
  taskCreateAndRequest: sdkTaskCreateAndRequestInput,
  taskStop: sdkTaskStopInput,
  taskComment: sdkTaskCommentInput,
  taskAnswer: sdkTaskAnswerInput,
  taskGet: sdkTaskGetInput,
  taskList: sdkTaskListInput,
  runGet: sdkRunGetInput,
} as const;

export const sdkCommandOutputs = {
  taskCreate: z.strictObject({
    taskId: taskIdSchema.describe('Created task ID.'),
    preview: sdkPreviewFalse,
  }).describe('Result returned by tasks.create.'),
  taskRequest: z.strictObject({
    taskId: taskIdSchema.describe('Task ID.'),
    runId: runIdSchema.describe('Created AI run ID.'),
    preview: sdkPreviewFalse,
  }).describe('Result returned by tasks.request.'),
  taskCreateAndRequest: z.strictObject({
    taskId: taskIdSchema.describe('Created task ID.'),
    runId: runIdSchema.describe('Created AI run ID.'),
    preview: sdkPreviewFalse,
  }).describe('Result returned by tasks.createAndRequest.'),
  taskStop: z.strictObject({
    taskId: taskIdSchema.describe('Stopped task ID.'),
    preview: sdkPreviewFalse,
  }).describe('Result returned by tasks.stop.'),
  taskComment: z.strictObject({
    taskId: taskIdSchema.describe('Task ID where the comment was recorded.'),
    at: date.describe('ISO 8601 UTC timestamp when the comment was recorded.'),
    preview: sdkPreviewFalse,
  }).describe('Result returned by tasks.comment.'),
  taskAnswer: z.strictObject({
    taskId: taskIdSchema.describe('ID of the task whose question was answered.'),
  }).describe('Result returned by tasks.answer.'),
  taskGet: taskGetOutputSchema,
  taskList: taskListOutputSchema('Matching active tasks, ordered newest first.'),
  runGet: runGetOutputSchema,
} as const;

export const automationOperations = {
  'folder.list': {
    ...folderOperation, write: false, input: z.strictObject({ projectId: folderProjectId }),
    output: z.strictObject({ location: folderLocation.nullable(), files: z.array(folderFile) }),
    record: recordInput,
    description: 'List text files in path order. Unsaved automations have no folder location.',
  },
  'folder.get': {
    ...folderOperation, write: false, input: z.strictObject({ path: folderPath, projectId: folderProjectId }),
    output: z.strictObject({ path: folderPath, content: z.string().nullable(), digest: digestSchema.nullable() }),
    record: recordFolderInput,
    description: 'Read a text file. Content and digest are null when the file is missing.',
  },
  'folder.put': {
    ...folderOperation, write: true,
    input: z.strictObject({
      path: folderPath,
      content: z.string().describe('UTF-8 text content to save (at most 64 KiB per file).'),
      expectedDigest: digestSchema.nullable()
        .describe('SHA-256 digest of the version read, or null to create a new file. A different current digest throws AlpacaworkError code "conflict".'),
      projectId: folderProjectId,
    }),
    output: folderWrite, record: recordFolderInput,
    description: 'Save up to 64 KiB of UTF-8 text; the folder holds up to 50 files and 1 MiB. Throws AlpacaworkError code "conflict" if the file changed, "limit" if folder limits are exceeded, "invalid" for an invalid path or input, "forbidden" when no project folder applies, and "not_found" when the project does not exist.',
  },
  'folder.edit': {
    ...folderOperation, write: true,
    input: z.strictObject({
      path: folderPath,
      expectedDigest: digestSchema.describe('SHA-256 digest of the version read; a different current digest throws AlpacaworkError code "conflict".'),
      edits: z.array(folderEdit).min(1)
        .describe('1 to 20 ordered replacements; all oldText and newText values together are at most 64 KiB.'),
      projectId: folderProjectId,
    }),
    output: folderWrite, record: recordFolderInput,
    description: 'Apply 1 to 20 ordered edits and save once. Throws AlpacaworkError code "invalid" if a non-empty oldText does not occur exactly once, "limit" if edits exceed 20 or the file exceeds 64 KiB, "conflict" if the file has changed, "forbidden" when no project folder applies, and "not_found" when the project does not exist.',
  },
  'automation.get': {
    input: z.strictObject({}),
    output: z.strictObject({
      today: z.strictObject({
        runs: count.describe('Live runs started today.'),
        tasksCreated: count.describe('Tasks created today within the execution project.'),
        aiCalls: count.describe('Live AI calls made today.'),
      }).describe('Today’s counts in the automation timezone.'),
    }),
    phase: 'both', write: false, grant: 'self', record: recordInput,
    description: 'Read today’s live run, task creation, and AI counts in the automation timezone. Task creation is counted within the execution project. Has no input object: its first argument is options (OperationOptions).',
  },
  'tasks.get': {
    input: z.strictObject({
      taskId: name.describe('ID of the task to read (within the scoped project or workspace for global automations, or a preview task ID during preview).'),
    }).describe('Input for tasks.get.'),
    output: taskGetOutputSchema,
    phase: 'both', write: false, grant: 'project',
    record: recordTaskInput,
    description: 'Read one task, its turn state, owner, latest owner run, completion report, open question, field values, and recent records within scope. Throws AlpacaworkError with code "not_found" if the task does not exist or is outside scope, or "forbidden" during preview if outside the caller\'s read scope.',
  },
  'tasks.list': {
    input: z.strictObject({
      projectId: project.optional()
        .describe('Target project ID (defaults to the automation project, event task project for global task-event automations, or all projects for global schedule/signal automations; naming another project in a project-scoped automation throws "forbidden").'),
      createdByThis: z.boolean().optional().describe('Return only tasks directly created by this automation under a project, excluding child tasks (defaults to false).'),
      ...taskListCommonFields,
      createdToday: z.boolean().optional().describe('Return only tasks created today in the automation timezone (defaults to false).'),
      limit: positive.max(100).optional().describe('Maximum number of active tasks to return (1 to 100; defaults to 20).'),
      cursor: taskListCursorField,
    }).describe('Filter options for tasks.list.'),
    output: taskListOutputSchema('Matching active tasks within scope, ordered newest first.'),
    phase: 'both', write: false, grant: 'project',
    record: recordInput,
    description: 'Read active tasks within scope, newest first, with cursor pagination. Today uses the automation’s timezone. Default limit is 20 (max 100).',
  },
  'tasks.wait': {
    input: z.strictObject({
      taskId: name.describe('ID of the task to wait on, or a preview task ID during preview.'),
    }).describe('Input for tasks.wait.'),
    output: z.strictObject({
      task: sdkTaskDetail.describe('Task details once waitingFor is no longer "ai".'),
    }).describe('Result returned by tasks.wait.'),
    phase: 'both', write: false, grant: 'project',
    record: recordTaskInput,
    description: 'Wait until task.waitingFor is no longer "ai" and return the task details. Returns immediately if already not waiting on AI or for a preview task. Requires timeoutMs in the second argument (capped to 5 seconds before remaining phase time). Throws "not_found", "timeout", or "aborted".',
  },
  'runs.get': {
    input: z.strictObject({
      runId: name.describe('ID of the AI run to read (for example, R35192), or a preview run ID (preview-run-1) during preview.'),
    }).describe('Input for runs.get.'),
    output: runGetOutputSchema,
    phase: 'both', write: false, grant: 'project',
    record: recordRunInput,
    description: 'Read one AI run and its final reply, following joined and superseded runs while keeping the requested id and reporting actualRunId. Throws "not_found" if the run does not exist or is outside scope, or "forbidden" during preview if outside the caller\'s read scope.',
  },
  'agent.run': {
    input: z.strictObject({
      prompt: bytes(131_072).describe('Instruction for the AI (JSON of prompt and data combined up to 128 KiB).'),
      data: jsonBytes(jsonValue, 131_072).optional()
        .describe('Optional JSON reference material treated as data, not instructions (JSON of prompt and data combined up to 128 KiB; defaults to none).'),
      schema: jsonInput.optional()
        .describe('Optional context.z Zod schema that must be convertible to JSON Schema for a validated JSON reply (defaults to a plain text string).'),
      ai: name.optional()
        .describe('Optional name of an AI declared in config.uses.ai (defaults to the workspace task AI stack).'),
      purpose: automationAiPurposeSchema.optional(),
      projectId: project.optional()
        .describe('Optional project ID (defaults to the automation or event task project; required for global schedule or signal automations).'),
    }).describe('Input for agent.run.'),
    output: z.strictObject({
      reply: jsonRecord.describe('Plain text reply, or validated JSON value when schema is supplied.'),
      runId: runIdSchema.describe('ID of the automation Run executed for this call (for example, R42).'),
    }).describe('Reply and Run ID returned by agent.run.'),
    phase: 'both', write: false, grant: 'ai',
    record: ({ ai }: RecordedInput) => recordNamedInput(ai ?? null, { ai: ai ?? null }),
    description: 'Run an AI without creating a task and wait for its final reply. The AI answers only and cannot perform alpacawork write operations. ' +
      'Supply a Zod schema for a validated JSON reply. ' +
      'Throws "invalid" with detail.phase ("input" before launch or "output" with detail.runId when the reply fails schema validation), ' +
      '"forbidden" for an undeclared AI or another project, "limit" at the daily cap, "temporary" if no AI is available or the run fails, "timeout", or "aborted".',
  },
  'destinations.get': {
    input: z.strictObject(destination).describe('Input for destinations.get.'),
    output: destinationGetResponse, phase: 'both', write: false, grant: 'destinations',
    record: ({ to }: RecordedInput) => recordNamedInput(to, { to }),
    description: 'Read from a declared destination with an optional relative path. ' +
      'Throws "invalid" if path violates relative path rules, and "temporary" if the destination is unconfigured, being updated, or fails after retries (60s total).',
  },
  'coordinator.getContext': {
    input: z.strictObject({}),
    output: coordinatorContextSchema, phase: 'both', write: false, grant: 'coordinator',
    record: recordInput,
    description: 'Read the coordinator memo and subsequent user messages (up to 8 messages and 8 KiB). Has no input object: its first argument is options (OperationOptions). ' +
      'Requires config.uses.coordinator: true; throws "forbidden" otherwise.',
  },
  'coordinator.run': {
    input: z.strictObject({
      prompt: bytes(131_072).refine(value => !!value.trim(), 'Provide a prompt')
        .describe('Instruction for the coordinator AI (JSON of prompt and data combined up to 128 KiB).'),
      data: jsonBytes(jsonValue, 131_072).optional()
        .describe('Optional JSON reference material treated as data, not instructions (JSON of prompt and data combined up to 128 KiB; defaults to none).'),
      ai: aiChoice.optional()
        .describe('Optional AI alias or ordered fallback list of 1 to 20 distinct AI names declared in config.uses.ai (defaults to the workspace coordinator AI stack).'),
      purpose: automationAiPurposeSchema.optional(),
      projectId: project.optional()
        .describe('Target project ID (defaults to the automation project, or the event task project for global task-event automations; required for global schedule or signal automations).'),
      awaitReview: z.boolean().optional()
        .describe('Whether tasks created during this call wait for user review (defaults to false).'),
    }).describe('Input for coordinator.run.'),
    output: z.strictObject({
      reply: z.string().describe('Final reply written by the coordinator AI.'),
      runId: z.string().describe('Run ID of the coordinator Run (last Run if fallback occurred, or preview-run-N during preview).'),
      taskIds: z.array(taskIdSchema).describe('Task IDs created or requested by the coordinator AI during this call.'),
      refusedByLimit: count.describe('Number of task creation or request attempts refused by limits.tasksPerRun during this call.'),
      preview: z.boolean().describe('True during preview without running the AI; false when executed live.'),
    }).describe('Result returned by coordinator.run.'),
    phase: 'run', write: true, grant: 'coordinator',
    record: ({ ai, projectId, awaitReview }: RecordedInput) =>
      recordNamedInput(Array.isArray(ai) ? ai[0] ?? null : ai ?? null, {
        ...(ai !== undefined ? { ai } : {}),
        ...(projectId !== undefined ? { projectId } : {}),
        ...(awaitReview !== undefined ? { awaitReview } : {}),
      }),
    description: 'Run an AI as a project coordinator using coordinator.md, the coordinator memo and recent user messages, and the policy chain. ' +
      'The AI may create top-level tasks in the bound project, assign enabled agents, request work on tasks created by this automation, and comment on those tasks or the trigger task. ' +
      'Requires config.uses.coordinator: true and remaining limits.tasksPerRun > 0. Does not run the AI during preview.',
  },
  'tasks.create': {
    input: z.strictObject(taskCreateFields).describe('Input for tasks.create.'),
    output: z.strictObject({
      taskId: z.string().describe('Created task ID, or preview-1 through preview-5 during preview.'),
      preview: z.boolean().describe('True when simulated during preview; false when a real task was created.'),
    }).describe('Created task reference returned by tasks.create.'),
    phase: 'run', write: true, grant: 'create',
    record: recordInput,
    description: 'Create a task without assigning an AI or requesting work. ' +
      'Throws "invalid" in global schedule/signal automations when projectId is omitted, "forbidden" when a project-scoped automation names another project, ' +
      '"not_found" when the target project does not exist, and "limit" when tasksPerRun is reached.',
  },
  'tasks.request': {
    input: z.strictObject({
      taskId: name.describe('ID of a task directly created by this automation, or a preview task ID during preview.'),
      ...taskRequestFields,
    }).describe('Input for tasks.request.'),
    output: z.strictObject({
      taskId: z.string().describe('Target task ID, or preview-1 through preview-5 during preview.'),
      runId: z.string().describe('Run ID created for the request, or preview-run-1 through preview-run-N during preview.'),
      preview: z.boolean().describe('True when simulated during preview; false when a real request was submitted.'),
    }).describe('Submitted request reference returned by tasks.request.'),
    phase: 'run', write: true, grant: 'request',
    record: ({ data: _data, ...input }: RecordedInput) => recordTaskInput(input),
    description: 'Request work on a task directly created by this automation, placing an owner first if none is assigned. ' +
      'Omit ai when the task already has an owner (passing ai throws "invalid") or to use the workspace default AI stack. ' +
      'Throws "not_found" for missing or out-of-scope tasks, "forbidden" for tasks not directly created by this automation or undeclared AI names, ' +
      '"conflict" when the task is held, stopped, awaiting review, has an open user question, or failed with awaitReview: true, ' +
      '"limit" when tasksPerRun is reached, and "temporary" if no usable AI is available.',
  },
  'tasks.createAndRequest': {
    input: z.strictObject({
      ...taskCreateFields,
      ...taskRequestFields,
    }).describe('Input for tasks.createAndRequest.'),
    output: z.strictObject({
      taskId: z.string().describe('Created task ID, or preview-1 through preview-5 during preview.'),
      runId: z.string().describe('Run ID created for the request, or preview-run-1 through preview-run-N during preview.'),
      preview: z.boolean().describe('True when simulated during preview; false when a real task and request were created.'),
    }).describe('Created task and request reference returned by tasks.createAndRequest.'),
    phase: 'run', write: true, grant: 'create',
    record: ({ data: _data, ...input }: RecordedInput) => recordInput(input),
    description: 'Atomically create a task and request work on it in one save; if refused, no task, owner, or request remains. ' +
      'Throws "invalid" in global schedule/signal automations when projectId is omitted or when instruction plus reference-data note exceeds 160 KiB, ' +
      '"forbidden" for another project in a project-scoped automation or an undeclared AI name, "not_found" when the target project does not exist, ' +
      '"limit" when tasksPerRun is reached, and "temporary" if no usable AI is available.',
  },
  'tasks.stop': {
    input: z.strictObject({
      taskId: name.describe('ID of a task directly created by this automation, or a preview task ID during preview.'),
    }).describe('Input for tasks.stop.'),
    output: z.strictObject({
      taskId: z.string().describe('Stopped task ID, or preview-1 through preview-5 during preview.'),
      preview: z.boolean().describe('True when simulated during preview; false when the task was stopped.'),
    }).describe('Stopped task reference returned by tasks.stop.'),
    phase: 'run', write: true, grant: 'stop',
    record: recordTaskInput,
    description: 'Stop a task directly created by this automation, along with its descendant tasks and active runs. ' +
      'Throws "not_found" for missing or out-of-scope tasks, "forbidden" for tasks not directly created by this automation, ' +
      'and "conflict" when the task is awaiting review or failed with awaitReview: true.',
  },
  'tasks.comment': {
    input: z.strictObject({
      taskId: name.describe('ID of the trigger task or a task created by this automation.'),
      ...taskCommentBodyFields,
    }).describe('Input for tasks.comment.'),
    output: z.strictObject({
      taskId: z.string().describe('ID of the task where the comment was recorded.'),
      at: date.describe('ISO 8601 UTC timestamp when the comment was recorded.'),
      preview: z.boolean().describe('True when simulated during preview; false when written to the task.'),
    }).describe('Recorded comment metadata returned by tasks.comment.'),
    phase: 'run', write: true, grant: 'comment',
    record: recordTaskInput,
    description: 'Record a comment on the trigger task or a task created by this automation. Throws "not_found" for missing or out-of-scope tasks and "forbidden" for unrelated tasks.',
  },
  'destinations.send': {
    input: z.strictObject({
      ...destination,
      method: z.enum(['POST', 'PUT', 'PATCH']).optional().describe('HTTP method to use (POST, PUT, or PATCH; defaults to POST).'),
      body: jsonBytes(jsonValue, AUTOMATION_MAX_BYTES).optional().describe('Optional JSON payload to send (up to 64 KiB; defaults to an empty body).'),
    }).describe('Input for destinations.send.'),
    output: destinationSendResponse, phase: 'run', write: true, grant: 'destinations',
    record: ({ to, method, body }: RecordedInput) => recordNamedInput(to, { to, method: method ?? 'POST', body: body ?? null }),
    description: 'Send JSON to a declared destination. Responses below 500 except 429 return their status; check status for HTTP success. ' +
      'Throws "invalid" for invalid path rules, "temporary" on live delivery if unconfigured, being updated, or retries for 429/5xx exhaust (60s total), and "unknown_result" on unconfirmed delivery. ' +
      'Preview records the request without sending (even if unconfigured) and returns preview: true with null status and body.',
  },
  'automation.disable': {
    input: z.strictObject({}),
    output: z.strictObject({
      preview: z.boolean().describe('True when simulated during preview; false when the automation was disabled.'),
    }).describe('Result returned by automation.disable.'),
    phase: 'run', write: true, grant: 'self',
    record: recordInput,
    description: 'Turn off this automation and stop its active run. Has no input object: its first argument is options (OperationOptions).',
  },
} as const;

export type AutomationOperation = keyof typeof automationOperations;
export type AutomationOperationInput<N extends AutomationOperation> = z.infer<typeof automationOperations[N]['input']>;
export function isNoInputAutomationOperation(name: AutomationOperation): boolean {
  return Object.keys(automationOperations[name].input.shape).length === 0;
}
/** Operations counted as automation AI calls (daily limits, usage summaries, and cost hints). */
export const AUTOMATION_AI_CALL_OPERATIONS = ['agent.run', 'coordinator.run'] as const satisfies readonly AutomationOperation[];
export type AutomationAiCallOperation = (typeof AUTOMATION_AI_CALL_OPERATIONS)[number];
export function isAutomationAiCallOperation(name: string): name is AutomationAiCallOperation {
  return (AUTOMATION_AI_CALL_OPERATIONS as readonly string[]).includes(name);
}
export const automationOperationErrorCodes = [
  'limit', 'forbidden', 'invalid', 'not_found', 'conflict', 'temporary', 'unknown_result', 'timeout', 'aborted',
] as const;
const operationRecordCode = z.enum([...automationOperationErrorCodes, 'ai_unavailable', 'destination_missing'])
  .describe('Operation failure or rejection code recorded in operation records.');
export type AutomationOperationRecordCode = z.infer<typeof operationRecordCode>;
export const automationConditionResultSchema = z.strictObject({
  run: z.boolean().describe('Whether to proceed to run().'),
  reason: line.describe('Single-line explanation recorded in run history (up to 300 characters).'),
  data: jsonBytes(jsonValue, 16_384).optional()
    .describe('Optional JSON value passed to run() as conditionData (up to 16 KiB; defaults to null in run()).'),
}).describe('Decision returned by condition().');
export const automationRunResultSchema = z.strictObject({
  summary: line.describe('Single-line summary shown in run history (up to 300 characters).'),
  report: bytes(16_384).optional().describe('Optional detailed report body (up to 16,384 UTF-8 bytes; defaults to none).'),
  notify: z.boolean().optional().describe('Whether the result is urgent and must reach the user now, by notification, in live runs (defaults to false; ignored in trials and previews). ' +
    'A report without it waits unread in the automations tab. When the run hands work to a task that will await the user\'s review, that task tells them instead: the result is listed as read and does not notify.'),
}).describe('Outcome returned by run().');

export const automationDeclarationDocs = {
  AutomationEvent: 'Union of all automation trigger events.',
  AutomationOperation: 'Operation names supported by the automation context.',
  AutomationErrorCode: 'Error codes reported on AlpacaworkError (uncaught "limit" skips in condition or stops in run without failing).',
  AlpacaworkError: {
    description: 'Error thrown when an automation operation fails or is rejected.',
    fields: {
      code: 'Machine-readable category of the failure.',
      operation: 'Operation that failed.',
      opId: 'Write operation deduplication key (always null inside automations).',
      detail: 'Structured failure detail from the server (for example, { phase: "input" } or { phase: "output", runId }), or null if none.',
    },
  },
  OperationOptions: {
    description: 'Optional timeout and cancellation controls passed as the second argument to any automation operation.',
    fields: {
      timeoutMs: 'Maximum time in milliseconds for this call before throwing AlpacaworkError with code "timeout" (defaults to the remaining phase time).',
      abortSignal: 'Optional AbortSignal to cancel this call with AlpacaworkError code "aborted".',
    },
  },
  WaitOptions: {
    description: 'Options for tasks.wait (timeoutMs is required).',
    fields: {
      timeoutMs: 'Maximum time in milliseconds to wait before throwing AlpacaworkError with code "timeout" (capped to 5 seconds before the remaining phase time).',
      abortSignal: 'Optional AbortSignal to cancel waiting with AlpacaworkError code "aborted" without stopping the task.',
    },
  },
  EventFor: 'Trigger event type narrowed to the event declared in config.on.event.',
  context: {
    z: 'Build a Zod schema for a structured AI answer; a schema passed to agent.run must be convertible to JSON Schema.',
    groups: {
      condition: {
        tasks: 'Read-only task operations.',
        runs: 'Read-only AI run operations.',
        agent: 'Answer-only AI run operations.',
        folder: 'Read and write this automation’s project folder.',
        destinations: 'Read-only HTTP destination operations.',
        coordinator: 'Read-only coordinator context operations.',
        automation: 'Read this automation’s usage.',
      },
      run: {
        tasks: 'Task read and write operations.',
        runs: 'Read-only AI run operations.',
        agent: 'Answer-only AI run operations.',
        folder: 'Read and write this automation’s project folder.',
        destinations: 'HTTP destination read and write operations.',
        coordinator: 'Coordinator operations.',
        automation: 'Operations on this automation itself.',
      },
    },
    conditionFields: {
      abortSignal: 'AbortSignal triggered if the automation is stopped or exceeds the 60-second condition timeout.',
      preview: 'True during a preview run where write operations are simulated; false otherwise.',
    },
    runFields: {
      conditionData: 'JSON value returned as condition().data, or null if condition() was omitted or returned no data.',
      abortSignal: 'AbortSignal triggered if the automation is stopped or exceeds limits.timeoutMinutes.',
      preview: 'True during a preview run where write operations are simulated; false otherwise.',
    },
  },
  ConditionContext: 'Read and folder operations and execution metadata passed as the second argument to condition().',
  RunContext: 'Read/write operations and execution metadata passed as the second argument to run().',
  ConditionHandler: 'Function signature for the optional condition export. Returning a value that does not match ConditionResult fails the run with AlpacaworkError code "invalid".',
  RunHandler: 'Function signature for the required run export. Returning a value that does not match RunResult fails the run with AlpacaworkError code "invalid".',
} as const;

export const automationBundleFileSchema = z.strictObject({ path: z.string().min(1).max(1024), source: z.string() });
export const automationBundleSchema = z.array(automationBundleFileSchema).min(1).max(AUTOMATION_BUNDLE_LIMITS.files);
export type AutomationBundle = z.infer<typeof automationBundleSchema>;

export const automationProgramDocSchema = z.strictObject({
  summary: text(80), body: z.string(), params: z.array(z.strictObject({ name: z.string(), text: z.string() })),
  returns: z.string().nullable(), throws: z.array(z.string()),
});
export const automationProgramDocsSchema = z.strictObject({ run: automationProgramDocSchema, condition: automationProgramDocSchema.nullable() });
export const automationOutsideEffectKindSchema = z.enum(['file', 'network', 'process', 'other']);
export const automationAiUseSchema = z.enum(['agent.run', 'condition.agent.run', 'run.agent.run', 'coordinator.run', 'tasks.request', 'tasks.createAndRequest']);
export const automationProgramLimitsSchema = z.strictObject({
  perDay: positive.describe('Maximum live runs per day in the automation timezone.'),
  cooldownMinutes: count.describe('Minimum minutes between live runs.'),
  waitForPrevious: z.boolean().describe('Whether to wait while a task requested by the previous live run is still active.'),
  until: z.iso.date().nullable().describe('Inclusive last date for live runs, or null if none.'),
  timeoutMinutes: positive.describe('Maximum minutes allowed for run().'),
  aiCallsPerDay: positive.describe('Maximum live agent.run and coordinator.run calls per day.'),
  tasksPerRun: count.describe('Maximum distinct tasks created or requested per run.'),
  timezone: z.string().describe('IANA timezone used for schedules and daily counts.'),
}).describe('Execution limits of a saved automation version.');
export const automationProgramFactsSchema = z.strictObject({
  when: z.strictObject({ event: automationEventKindSchema, where: jsonRecord.nullable(), textKey: z.string(), filter: z.string().nullable() }),
  limits: automationProgramLimitsSchema,
  ai: z.array(ai.extend({
    name: name.nullable(),
    uses: z.array(automationAiUseSchema).min(1).nullable(),
    purpose: z.string().nullable().describe('Short description of this AI call written in the program, or null when none was written as a literal string.'),
    costHint: z.strictObject({ perCallUsd: z.number().nonnegative() }).nullable(),
  })),
  outside: z.array(z.strictObject({ name, host: z.string().nullable(), ready: z.boolean() })),
  directNetwork: z.boolean(),
  coordinator: z.boolean(),
});
const operationUsage = z.strictObject({
  model: z.string().nullable().describe('Model name used for the AI call, or null if not recorded.'),
  costUsd: z.number().nonnegative().nullable().describe('Estimated cost of the call in USD, or null if not recorded.'),
});
export const automationPreviewOperationSchema = z.strictObject({
  name: name.describe('Operation name (for example, agent.run or tasks.create).'),
  target: jsonRecord.nullable().describe('Target recorded for the operation, or null when it has no target.'),
  input: jsonRecord,
  replaced: z.boolean().describe('True when this write operation was simulated during an automation preview; false when it ran in a live or trial run.'),
  result: jsonRecord.nullable().describe('Result recorded in the operation history (a failed operation may record its last response details), or null when none was recorded. Some fields returned to the caller may be omitted or summarized here.'),
  code: operationRecordCode.nullable().describe('Failure code when outcome is "failed", or null otherwise.'),
  usage: operationUsage.nullable().describe('AI usage for an agent.run or coordinator.run operation, or null for other operations.'),
  outcome: z.enum(['running', 'done', 'failed']).describe('Whether the operation is still running, completed successfully, or failed.'),
});
const programErrorCode = z.enum([...operationRecordCode.options, 'interrupted', 'program_start_failed', 'program_no_result']);
export type AutomationProgramErrorCode = z.infer<typeof programErrorCode>;
export const automationProgramErrorSchema = z.strictObject({
  code: programErrorCode.nullable().describe('Failure code recorded by the runtime, or null when the error is a plain message.'),
  message: z.string().nullable().describe('Redacted error message when code is null, or null when code is set.'),
  file: z.string().nullable().describe('Bundle-relative source file where the error occurred, or null when unknown.'),
  line: positive.nullable().describe('Line number in file where the error occurred, or null when unknown.'),
}).refine(({ code, message }) => (code === null) !== (message === null), 'Return a system code or a program message')
  .describe('Failure details recorded by the automation runtime.');
export type AutomationProgramError = z.infer<typeof automationProgramErrorSchema>;
export const automationProgramOutcomeSchema = z.strictObject({
  state: z.enum(['done', 'skipped', 'stopped', 'failed']).describe('Outcome state of the run or preview.'),
  summary: z.string().nullable().describe('Short summary returned by run(), or null when none was recorded.'),
  report: z.string().nullable().describe('Detailed report text returned by run(), or null when none was recorded.'),
  notify: z.boolean().describe('Whether run() marked its result as urgent.'),
  error: automationProgramErrorSchema.nullable().describe('Failure details when the outcome failed, or null otherwise.'),
});
export const automationProgramPreviewSchema = z.strictObject({
  hash: digestSchema, at: date, by: z.unknown(),
  trial: z.literal(true).optional(),
  event: automationEventReferenceSchema, ran: z.boolean(),
  condition: automationConditionResultSchema.omit({ data: true }).nullable(),
  operations: z.array(automationPreviewOperationSchema), outcome: automationProgramOutcomeSchema,
});
const automationPreviewIntentSchema = automationPreviewOperationSchema.pick({ name: true, code: true, outcome: true }).extend({
  target: z.strictObject({ task: z.string().nullable(), name: z.string().nullable(), host: z.string().nullable() }).nullable(),
  input: z.strictObject({
    title: z.string().nullable(),
    instruction: z.string().nullable(),
    ai: z.union([z.string(), z.array(z.string())]).nullable(),
  }),
  httpStatus: z.number().nullable(),
});
export const automationSavedPreviewSchema = z.strictObject({ intents: z.array(automationPreviewIntentSchema) });
export const automationTrialPreviewSchema = automationProgramPreviewSchema.pick({ hash: true, ran: true, condition: true }).extend({
  intents: z.array(automationPreviewIntentSchema.extend({ request: z.boolean().nullable() })),
  judgments: z.array(automationPreviewOperationSchema.pick({ result: true, usage: true }).extend({ durationMs: count.nullable() })),
  outcome: automationProgramOutcomeSchema.pick({ state: true, summary: true }).extend({
    error: z.strictObject({ code: programErrorCode.nullable(), message: z.string().nullable() }).nullable(),
  }),
});
export type AutomationProgramPreview = z.infer<typeof automationProgramPreviewSchema>;
export type AutomationTrialPreview = z.infer<typeof automationTrialPreviewSchema>;
export const automationVersionSchema = z.strictObject({
  digest: digestSchema.describe('Digest of the saved version.'),
  contractVersion: positive.describe('SDK contract version used to save the version.'),
  savedAt: date.describe('ISO 8601 UTC timestamp when the version was saved.'),
  savedBy: z.unknown().describe('Actor that saved the version (person, coordinator, agent, or system).'),
  files: z.array(z.strictObject({
    path: z.string().describe('Bundle-relative file path.'),
    bytes: count.describe('Source size in bytes.'),
  })).describe('Saved bundle files.'),
  facts: automationProgramFactsSchema.describe('Facts extracted from the saved version.'),
  docs: automationProgramDocsSchema.describe('JSDoc summaries extracted from the saved version.'),
  parts: z.array(z.string()).describe('Node.js built-in modules imported by the saved version.'),
  outsideEffects: z.array(z.strictObject({
    kind: automationOutsideEffectKindSchema.describe('Kind of outside effect.'),
    text: z.string().describe('Part that declares the effect.'),
  })).describe('Effects outside the automation context declared by the saved version.'),
  sourceRequest: z.strictObject({
    id: z.string().describe('Source request ID.'),
    text: z.string().describe('Source request text.'),
  }).nullable().describe('Request that supplied the version, or null if none.'),
  missingDestinations: z.array(name).describe('Declared destination names that are not configured yet.'),
  preview: automationSavedPreviewSchema.nullable().describe('Latest saved preview intent summary, or null if none.'),
}).describe('One saved automation version.');
export const automationVersionsResultSchema = z.strictObject({ versions: z.array(
  automationVersionSchema.pick({ digest: true, savedAt: true, savedBy: true }).extend({ number: positive, timeoutMinutes: positive }),
) });
export type AutomationVersion = z.infer<typeof automationVersionSchema>;

export function isAutomationDeclarationPath(path: string): boolean {
  return AUTOMATION_DECLARATION_PATHS.some(declaration => declaration === path);
}
const generatedDeclaration = <Path extends typeof AUTOMATION_DECLARATION_PATHS[number]>(path: Path) =>
  z.strictObject({ path: z.literal(path), source: z.string() });
export const automationDeclarationsSchema = z.tuple([
  generatedDeclaration(AUTOMATION_DECLARATION_PATHS[0]), generatedDeclaration(AUTOMATION_DECLARATION_PATHS[1]),
]);
export type AutomationDeclarations = z.infer<typeof automationDeclarationsSchema>;
export const automationPullResultSchema = z.strictObject({
  digest: digestSchema, files: automationBundleSchema, declarations: automationDeclarationsSchema,
});

/** Paths are portable and relative to the bundle root. Generated declarations are separate from source. */
export function isAutomationBundlePath(path: string): boolean {
  if (path.length > 1024 || isAutomationDeclarationPath(path) || /[\\\x00-\x1f\x7f:%?#]/.test(path)) return false;
  const segments = path.split('/');
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..' || segment.toLowerCase() === 'package.json')) return false;
  const filename = segments.at(-1)!;
  const dot = filename.lastIndexOf('.');
  return dot > 0 && (AUTOMATION_BUNDLE_EXTENSIONS as readonly string[]).includes(filename.slice(dot));
}

export const automationRunDeliverySchema = z.enum(['list', 'urgent', 'task']);
export type AutomationRunDelivery = z.infer<typeof automationRunDeliverySchema>;
export const automationResultChoiceSchema = z.enum(['urgent', 'list', 'history']);
export type AutomationResultChoice = z.infer<typeof automationResultChoiceSchema>;
export const automationProgramRunSchema = z.strictObject({
  number: positive.describe('Run number within its automation (starting at 1).'),
  version: positive.describe('Run record version; pass this as expectedRunVersion to automations.runs.stop.'),
  digest: digestSchema.describe('Digest of the saved automation version this run executes.'),
  activationRevision: positive.nullable().describe('Activation revision that admitted this run, or null if not activated.'),
  event: automationEventReferenceSchema,
  mode: z.enum(['live','trial']).describe('Run mode: live for a real automatic or manual run; trial for a test run that performs the automation operations for real. A preview simulates writes without saving or sending and is not a run mode.'),
  state: z.enum(['waiting','running','done','skipped','failed','stopped']).describe('Current lifecycle state of this run.'),
  phase: z.enum(['condition','run','stopping']).nullable()
    .describe('Active phase of a running automation (condition, run, or stopping), or null when waiting or finished.'),
  at: date.describe('ISO 8601 UTC timestamp when the run was created.'),
  lastAt: date.describe('ISO 8601 UTC timestamp of the latest recorded activity for this run.'),
  startedAt: date.nullable().describe('ISO 8601 UTC timestamp when execution was first claimed, or null if not started.'),
  phaseStartedAt: date.nullable().describe('ISO 8601 UTC timestamp when the current phase started, or null if none.'),
  runStartedAt: date.nullable().describe('ISO 8601 UTC timestamp when the run phase started after the condition passed, or null if it did not.'),
  finishedAt: date.nullable().describe('ISO 8601 UTC timestamp when the run finished, or null while waiting or running.'),
  count: positive.describe('Number of occurrences represented by this run; coalesced signals and folded skipped runs increase it.'),
  reasonKind: z.string().nullable().describe('Machine-readable reason code for a skipped, stopped, or failed run, or null if none.'),
  reason: z.string().nullable().describe('Human-readable reason recorded for the run outcome, or null if none.'),
  condition: automationConditionResultSchema.omit({ data: true }).nullable()
    .describe('Condition decision recorded for this run, or null when no decision was recorded.'),
  summary: z.string().nullable().describe('Single-line summary returned by run(), or null when none was recorded.'),
  report: z.string().nullable().describe('Detailed report text returned by run(), or null when none was recorded.'),
  notify: z.boolean().describe('Whether run() marked its result as urgent; always false for trials.'),
  delivery: automationRunDeliverySchema.nullable()
    .describe('How the result reaches the user: list (in the automations tab), urgent (there, with a notification), task (its task awaiting review tells them), or null when it stays in the run history.'),
  error: automationProgramErrorSchema.nullable().describe('Failure details when the run failed, or null otherwise.'),
  operations: z.array(automationPreviewOperationSchema.extend({
    ordinal: positive.describe('1-based order of this operation within the run.'),
    at: date.describe('ISO 8601 UTC timestamp when the operation started.'),
    durationMs: count.nullable().describe('Duration of the operation in milliseconds, or null while it is still running.'),
    taskState: taskStateSchema.nullable().describe('Task state (including `held`) of the task touched by the operation, or null when not applicable.'),
    usage: z.strictObject({
      model: z.string().nullable().describe('Model name used for the AI call, or null if not recorded.'),
      costUsd: z.number().nonnegative().nullable().describe('Estimated cost of the call in USD, or null if not recorded.'),
      inputTokens: count.nullable().describe('Input token count, or null if not recorded.'),
      outputTokens: count.nullable().describe('Output token count, or null if not recorded.'),
    }).nullable().describe('AI usage recorded for this operation, or null for non-AI operations and previews.'),
  }).describe('Operation recorded by a run, in order.')).describe('Operations executed by this run, in order.'),
  output: z.array(z.strictObject({
    stream: z.enum(['stdout','stderr']).describe('Captured output stream.'),
    text: z.string().describe('Text captured from the stream.'),
  })).describe('Captured standard output and error chunks from the run.'),
}).describe('One run of an automation.');
export type AutomationProgramRun = z.infer<typeof automationProgramRunSchema>;
const automationRunTaskSchema = z.strictObject({
  id: taskIdSchema.describe('Task ID (for example, T12).'),
  title: z.string().describe('Current task title.'),
  state: taskStateSchema.nullable().describe('Current task state (including `held`), or null if unavailable.'),
});
const runListExtras = {
  tasks: z.array(automationRunTaskSchema).describe('Tasks created or requested by this run.'),
  httpStatus: z.number().nullable().describe('HTTP status from a destination operation recorded as failed in this run, or null if none.'),
};
export const automationRunSummarySchema = automationProgramRunSchema.omit({ report: true, output: true, operations: true })
  .extend(runListExtras).describe('One row of automation run list: a run without its report, operations and output.');
export type AutomationRunSummary = z.infer<typeof automationRunSummarySchema>;
const lastRunSchema = automationRunSummarySchema.pick({ number: true, state: true, at: true, lastAt: true, httpStatus: true })
  .extend({ tasks: z.array(automationRunTaskSchema.omit({ state: true }).describe('Task involved in the run.')).describe('Tasks involved in the last run.') })
  .describe('Summary of the latest run shown on an automation.');
export const automationResultsSchema = z.strictObject({
  choice: automationResultChoiceSchema.describe('How the user chose to be told: urgent (list results, notify urgent ones), list (list only), or history (run history only).'),
  unread: count.describe('Number of results the user has not opened.'),
  latest: z.strictObject({
    run: positive.describe('Run number of the latest result.'),
    at: date.describe('ISO 8601 UTC timestamp when the run finished.'),
    summary: z.string().nullable().describe('One-line summary returned by run(), or null.'),
    tasks: z.array(automationRunTaskSchema).describe('Tasks created or requested by the run.'),
  }).nullable().describe('Latest result listed in the automations tab, or null if none.'),
}).describe('Results shown in the automations tab.');
export type AutomationResults = z.infer<typeof automationResultsSchema>;
export const automationAttentionSchema = z.array(z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('failed').describe('A failed run needing attention.'),
    at: date.describe('ISO 8601 UTC timestamp when the failed run finished.'),
    run: positive.describe('Run number that failed.'),
    reason: z.string().nullable().describe('Failure reason text, or null if none.'),
    reasonKind: z.string().nullable().describe('Failure reason code, or null if none.'),
  }),
  z.strictObject({
    kind: z.enum(['disabled','awaiting_enable','stopping']).describe('Automation state needing attention (disabled, awaiting enable, or stopping).'),
    at: date.describe('ISO 8601 UTC timestamp when the state was recorded.'),
  }),
])).describe('Current attention items for this automation.');
export const automationWeekSchema = z.strictObject({
  matched: count.describe('Number of matched events in the recent week.'),
  started: count.describe('Number of runs started in the recent week.'),
  done: count.describe('Number of runs completed successfully in the recent week.'),
  skipped: count.describe('Number of runs skipped in the recent week.'),
  failed: count.describe('Number of runs failed in the recent week.'),
  stopped: count.describe('Number of runs stopped in the recent week.'),
  busiestDay: count.describe('Highest number of runs started on one day in the recent week.'),
  skippedBy: z.array(z.strictObject({
    reason: z.string().describe('Machine-readable skip reason code.'),
    count: count.describe('Number of skipped runs with this reason.'),
  })).describe('Skipped runs grouped by reason in the recent week.'),
  operations: z.array(z.enum(["report", "tasks.comment"])).describe('What the automation told the user in the recent week: report (a result in the automations tab) or tasks.comment.'),
});
export const automationDaySchema = z.strictObject({
  arrivals: count.describe('Number of signal deliveries today.'),
  done: count.describe('Number of runs completed today.'),
  failed: count.describe('Number of runs failed today.'),
  skipped: count.describe('Number of runs skipped today.'),
  tasks: count.describe('Number of tasks created today.'),
});
export const automationStatsSchema = z.strictObject({
  calls: count.describe('Total number of runs.'),
  durationMs: count.describe('Total run duration in milliseconds.'),
  tokens: count.describe('Total tokens used by AI operations.'),
});
/** One enum for every scope: the workspace's and a project's value live in scoped-settings, an automation's own here. */
export const automationEditApprovalSchema = scopedEditApprovalSchema;
export type AutomationEditApproval = z.infer<typeof automationEditApprovalSchema>;
export const automationApprovalSettingInputSchema = z.enum(['manual', 'auto', 'inherit']);
export type AutomationApprovalSettingInput = z.infer<typeof automationApprovalSettingInputSchema>;
export const automationApprovalInheritedSourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('global') }),
  z.strictObject({ kind: z.literal('project'), project: project }),
]).describe('Ancestor scope that supplies an inherited edit approval mode.');
export const automationApprovalSourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('global') }),
  z.strictObject({ kind: z.literal('project'), project: project }),
  z.strictObject({ kind: z.literal('automation') }),
]).describe('Scope that determines the effective edit approval mode.');
export type AutomationApprovalSource = z.infer<typeof automationApprovalSourceSchema>;
export const automationInheritedApprovalSchema = z.strictObject({
  value: automationEditApprovalSchema.describe('Edit approval mode inherited when this scope does not override it.'),
  source: automationApprovalInheritedSourceSchema,
}).describe('Edit approval mode inherited from ancestor scopes.');
export type AutomationInheritedApproval = z.infer<typeof automationInheritedApprovalSchema>;
export const automationApprovalPolicySchema = z.strictObject({
  setting: automationEditApprovalSchema.nullable().describe('Explicit setting at this scope, or null when inheriting from an ancestor scope.'),
  effective: automationEditApprovalSchema.describe('Effective edit approval mode at this scope: manual (a person enables saved edits) or auto (saved edits apply automatically while running unless permissions or destinations are added).'),
  source: automationApprovalSourceSchema,
  inherited: automationInheritedApprovalSchema.nullable().describe('Inherited edit approval mode from ancestor scopes, or null for the global scope.'),
}).describe('Resolved edit approval setting and inheritance details.');
export type AutomationApprovalPolicy = z.infer<typeof automationApprovalPolicySchema>;
export const automationEditStatusSchema = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('applied'),
    by: z.enum(['auto', 'person', 'system']).describe('What enabled the latest version: automatic application on save, a person, or the system.'),
  }),
  z.strictObject({
    state: z.literal('awaiting'),
    reason: z.enum(['manual', 'permission_change', 'not_running', 'unapplied'])
      .describe('Why the latest edit version needs a person instead of automatic application.'),
  }),
]).describe('How the latest edit version stands relative to the live version.');
export type AutomationEditStatus = z.infer<typeof automationEditStatusSchema>;
export const automationProgramViewSchema = z.strictObject({
  builtin: name.nullable().describe('Built-in automation identifier, or null for user automations.'),
  id: automationIdSchema.describe('Automation ID (for example, A1).'),
  project: taskIdSchema.nullable().describe('Project ID that owns this automation, or null for a project-less automation.'),
  name: name.describe('Display name of the automation.'),
  hash: digestSchema.describe('Current automation record hash; pass it as expectedHash to automation write operations.'),
  editApproval: automationApprovalPolicySchema,
  editStatus: automationEditStatusSchema.describe('How the latest edit version is being applied.'),
  enabled: z.boolean().describe('Whether the automation has an enabled live version.'),
  disabledReason: z.string().nullable().describe('Reason the automation was automatically disabled, or null if none.'),
  latest: automationVersionSchema.describe('Latest saved version.'),
  live: automationVersionSchema.nullable().describe('Currently enabled version, or null when not enabled.'),
  lastEnabledDigest: digestSchema.nullable().describe('Digest of the most recently enabled version, or null when never enabled.'),
  awaitingEnable: z.boolean().describe('Whether a newer saved version is waiting to be enabled.'),
  everEnabled: z.boolean().describe('Whether the automation has ever been enabled.'),
  needsBeforeEnable: z.boolean().describe('Whether enabling the latest saved version requires the before-enable confirmation band.'),
  nextAt: date.nullable().describe('Next scheduled run time, or null when none is scheduled.'),
  day: automationDaySchema.describe('Today’s run counts in the automation timezone.'),
  week: automationWeekSchema.describe('Recent 7-day run counts and operations.'),
  stats: automationStatsSchema.nullable().describe('Aggregated usage statistics, or null when unavailable.'),
  hook: z.strictObject({ exists: z.boolean().describe('Whether an HTTP hook is configured.') }).describe('HTTP hook state.'),
  pendingSignal: z.strictObject({
    count: positive.describe('Number of pending signals.'),
    firstAt: date.describe('ISO 8601 UTC timestamp of the earliest pending signal.'),
    lastAt: date.describe('ISO 8601 UTC timestamp of the latest pending signal.'),
  }).nullable().describe('Pending signal batch, or null when none is waiting.'),
  lastRun: lastRunSchema.extend({ event: automationEventReferenceSchema }).nullable()
    .describe('Latest run summary, or null if the automation has not run.'),
  attention: automationAttentionSchema,
  results: automationResultsSchema,
  failureDetails: z.strictObject({
    digest: digestSchema.describe('Digest of the failed version.'),
    error: automationProgramErrorSchema.nullable().describe('Failure details, or null when unavailable.'),
    httpStatus: z.number().nullable().describe('HTTP status from the failed destination operation, or null.'),
    destinationFailed: z.boolean().describe('Whether a destination operation failed.'),
    aiAlias: z.string().nullable().describe('AI alias associated with the failure, or null.'),
  }).nullable().describe('Details of the currently unresolved failure, or null if none.'),
}).describe('Automation details including components, versions, statistics, and current attention.');
export type AutomationProgramView = z.infer<typeof automationProgramViewSchema>;
export const automationProgramViewResultSchema = z.strictObject({
  automation: automationProgramViewSchema.describe('The requested automation.'),
}).describe('Result returned by automation/get.');
export const automationProgramSaveResultSchema = automationProgramViewResultSchema.extend({
  saved: automationVersionSchema.describe('The version saved by this operation.'),
}).describe('Automation and saved version returned by automation/new and automation/save.');
const listedVersion = z.strictObject({
  when: automationProgramFactsSchema.shape.when.describe('Trigger event and filter declared by this version.'),
  timezone: z.string().describe('IANA timezone used for schedules and daily counts.'),
  hasTasks: z.boolean().describe('Whether this version may create or request tasks.'),
  hasAi: z.boolean().describe('Whether this version declares any AI.'),
  hasDestinations: z.boolean().describe('Whether this version declares any HTTP destination.'),
  hasCondition: z.boolean().describe('Whether this version exports a condition().'),
}).describe('Summary of a saved automation version.');
export const automationApprovalSetResultSchema = z.strictObject({
  project: project.nullable().describe('Project ID that owns the automation, or null for a project-less automation.'),
  editApproval: automationApprovalPolicySchema,
  automation: automationProgramViewSchema.describe('The updated automation.'),
}).describe('Result returned by automation/approval/set.');
export const automationListEntrySchema = automationProgramViewSchema.pick({
  builtin: true, id: true, project: true, name: true, hash: true, enabled: true, disabledReason: true,
  awaitingEnable: true, everEnabled: true, needsBeforeEnable: true, nextAt: true, day: true, stats: true, hook: true, pendingSignal: true, attention: true, results: true,
}).extend({
  latest: listedVersion.describe('Summary of the latest saved version.'),
  live: listedVersion.nullable().describe('Summary of the enabled version, or null when not enabled.'),
  lastRun: lastRunSchema.nullable().describe('Latest run summary, or null if the automation has not run.'),
  week: automationWeekSchema.pick({ operations: true }).describe('Notifiable operations used in the recent week.'),
}).describe('One automation row returned by automation/list.');
export type AutomationListEntry = z.infer<typeof automationListEntrySchema>;
export const automationProgramListResultSchema = z.strictObject({
  automations: z.array(automationListEntrySchema).describe('Automations matching the filters.'),
  aiLimit: z.strictObject({
    calls: positive.describe('AI calls a day allowed for all automations together.'),
    until: date.describe('ISO 8601 UTC timestamp when AI calls are allowed again.'),
  }).nullable().describe('The workspace’s daily AI call limit while it is reached, or null.'),
  removed: z.array(automationIdSchema).optional().describe('Automation IDs removed since the cursor snapshot.'),
  cursor: z.string().optional().describe('Opaque cursor for the next list page.'),
  counts: z.strictObject({
    enabled: count.describe('Number of enabled automations.'),
    draft: count.describe('Number of draft automations.'),
    stopped: count.describe('Number of stopped automations.'),
  }).optional().describe('Automation counts when included.'),
  today: z.strictObject({
    aiCalls: count.describe('Live AI calls today.'),
    outside: count.describe('Live outside operations today.'),
  }).optional().describe('Today’s usage counts when included.'),
}).describe('Automations and optional pagination metadata returned by automation/list.');
export const automationProgramEventInput = z.strictObject({ event: text(256).optional(), syntheticEvent: automationEventInputSchema.optional() })
  .refine(input => input.event === undefined || input.syntheticEvent === undefined, 'Select an event or supply an event file');

const selection = z.strictObject({ automation: automationIdSchema });
const expected = selection.extend({ expectedHash: digestSchema });
const changeReason = changeReasonInputSchema.describe('Why this setting is changed. Required for AI and program callers.');
const versionReference = selection.extend({ version: digestSchema });
const sourceRequest = text(256).optional();
const optionalEvent = automationProgramEventInput.shape;
const eventChoice = <T extends z.ZodRawShape>(shape: T) => z.strictObject({ ...optionalEvent, ...shape })
  .refine(input => !('event' in input && input.event !== undefined && 'syntheticEvent' in input && input.syntheticEvent !== undefined),
    'Select an event or supply an event file');
const runCursor = z.string().min(1).max(256).regex(/^[A-Za-z0-9_-]+$/);
export const automationProgramRunCursorSchema = z.tuple([date, positive.max(Number.MAX_SAFE_INTEGER), positive.max(Number.MAX_SAFE_INTEGER)]);
export const automationCalendarSchema = z.strictObject({
  entries: z.array(z.strictObject({
    automationId: automationIdSchema, name, at: date, state: z.enum(['scheduled', 'done', 'failed']),
  })),
  truncated: z.boolean(),
});
export const automationProgramInputs = {
  calendar: z.strictObject({ under: project.optional(), start: date, end: date }).refine(({ start, end }) => {
    const duration = Date.parse(end) - Date.parse(start);
    // The month grid spans up to six weeks, including a possible daylight-saving transition.
    return duration > 0 && duration <= 43 * 86_400_000;
  }, 'Choose a calendar range of up to 43 days'),
  runs: z.strictObject({ automation: automationIdSchema.optional(), task: taskIdSchema.optional(), under: project.optional(),
    taskTree: taskIdSchema.optional(),
    ids: z.string().max(16_384).regex(/^A[1-9]\d{0,8}(,A[1-9]\d{0,8})*$/).optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(), latest: z.coerce.number().int().min(1).max(200).optional(),
    before: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(), cursor: runCursor.optional() })
    .refine(input => input.before === undefined || input.automation !== undefined && input.cursor === undefined,
      'Use before only with one automation and without a cursor')
    .refine(input => input.latest === undefined || input.limit === undefined && input.before === undefined && input.cursor === undefined,
      'Use latest without a page'),
  operate: z.strictObject({
    operation: z.enum(Object.keys(automationOperations) as [keyof typeof automationOperations, ...Array<keyof typeof automationOperations>]),
    input: jsonInput,
    timeoutMs: z.number().finite().positive().optional(),
  }),
  // Change reasons are optional for people and required for AI and program callers.
  new: z.strictObject({ under: project.optional(), name, files: automationBundleSchema, sourceRequest, reason: changeReason }),
  save: expected.extend({ files: automationBundleSchema, sourceRequest, reason: changeReason }),
  pull: selection.extend({ version: digestSchema.optional() }),
  enable: expected.extend({ reason: changeReason }),
  approvalSet: z.strictObject({
    automation: automationIdSchema, expectedHash: digestSchema,
    approval: automationApprovalSettingInputSchema, reason: changeReason,
  }),
  resultSet: z.strictObject({ automation: automationIdSchema, choice: automationResultChoiceSchema }),
  resultRead: z.strictObject({ automation: automationIdSchema, number: positive }),
  disable: z.strictObject({ automation: automationIdSchema, reason: changeReason }),
  rename: expected.extend({ name, reason: changeReason }),
  restore: expected.extend({ version: digestSchema, reason: changeReason }),
  delete: z.strictObject({ automation: automationIdSchema, expectedHash: digestSchema, reason: changeReason }),
  version: expected,
  trialCandidates: versionReference,
  trialCandidateDetail: versionReference.extend({ event: text(256) }),
  preview: eventChoice({ automation: automationIdSchema.optional(), under: project.optional(), files: automationBundleSchema.optional(),
    run: z.boolean().optional(), trial: z.literal(true).optional(), version: digestSchema.optional() })
    .refine(value => value.trial
      ? !!value.automation && !!value.version && value.under === undefined && value.files === undefined && value.run === undefined
      : value.version === undefined && (value.automation ? value.under === undefined : !!value.files),
    'Choose an automation or provide files. A trial requires the saved version.'),
  try: eventChoice({ ...selection.shape, previewHash: digestSchema, receipt: z.literal('start').optional() }),
  runNow: eventChoice(selection.shape),
  destination: z.strictObject({ under: project, name,
    url: text(AUTOMATION_DESTINATION_MAX_CHARS).optional(), header: text(AUTOMATION_DESTINATION_MAX_CHARS).optional(),
    signingKey: text(128).optional(), sourceRequest }).refine(value => (value.url === undefined) !== (value.sourceRequest === undefined),
    'Provide a URL or a delivered message'),
  destinations: z.strictObject({ under: project }),
};
export const automationProgramRunViewSchema = z.strictObject({
  run: automationProgramRunSchema.describe('The requested automation run.'),
  event: automationEventSchema.nullable().describe('Retained full event data when available, or null when the event was not retained; run.event is always the compact reference.'),
}).describe('Result returned by automation/run/get.');
export const automationProgramRunsViewSchema = z.strictObject({
  runs: z.array(automationRunSummarySchema.extend({ automationId: automationIdSchema.describe('ID of the automation that owns this run.') }))
    .describe('Matching automation runs, newest first.'),
  nextCursor: runCursor.nullable().describe('Opaque cursor for the next page, or null when there are no more runs.'),
  ranLast: z.array(automationIdSchema).optional()
    .describe('With latest: every automation with a matching run, the one that ran last first.'),
}).describe('Result returned by automation/run/list.');
export const automationProgramRunReceiptSchema = z.strictObject({
  automation: z.strictObject({
    id: automationIdSchema.describe('Automation ID (for example, A1).'),
    project: project.nullable().describe('Project ID that owns the automation, or null for a project-less automation.'),
  }).describe('Automation that owns the run.'),
  run: automationProgramRunSchema.describe('The run after admission or stop request.'),
}).describe('Automation and run returned by automation/run/now, automation/try, and automation/run/stop.');
export const automationDestinationListSchema = z.strictObject({
  destinations: z.array(z.strictObject({ name, host: z.string(), ready: z.boolean(), usedBy: z.array(z.strictObject({ id: automationIdSchema, name })) })),
});
export const automationProgramPreviewResultSchema = z.strictObject({ preview: automationProgramPreviewSchema.nullable(),
  events: z.array(automationEventSchema) });
const automationTrialLimitsSchema = z.strictObject({ dailyLimit: z.boolean().optional(), directEffects: z.boolean() });
export const automationTrialCandidateDisplaySchema = z.strictObject({
  title: z.string().nullable(), fields: z.array(z.tuple([z.string(), z.string()])),
});
export const automationTrialCandidateSchema = eventBase.pick({ ref: true, at: true }).extend({
  ...automationTrialCandidateDisplaySchema.shape, kind: automationEventKindSchema, hasMore: z.boolean(),
});
export const automationTrialReceiptSchema = z.strictObject({ number: positive });
export const automationTrialExpiredDetailSchema = z.strictObject({ kind: z.literal('automation_preview_expired') });
export type AutomationTrialCandidate = z.infer<typeof automationTrialCandidateSchema>;
export const automationTrialCandidatesResultSchema = z.strictObject({
  candidates: z.array(automationTrialCandidateSchema).max(5), example: jsonRecord.nullable(),
  trial: automationTrialLimitsSchema,
});
export const automationTrialPreviewResultSchema = z.strictObject({
  preview: automationTrialPreviewSchema.nullable(),
  trial: automationTrialLimitsSchema,
});
