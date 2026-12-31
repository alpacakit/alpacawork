import { scopedEditApprovalSchema } from './scoped-settings.js';
import { z } from 'zod';
import { automationIdSchema } from '@alpacawork/raw/automation';
import { MAX_INSTRUCTION_BYTES, MAX_TITLE_LENGTH } from '@alpacawork/raw/values';
import { ANSWER_DECISIONS } from '@alpacawork/raw/reasons';
import { TASK_BASE_STATES, type TaskBaseState } from '@alpacawork/raw/task-enums';
import { AUTOMATION_SIGNAL_DATA_BYTES, automationAiRoleSchema, automationPassOutcomeSchema, signalSenderSchema } from './automation.js';
import { changeReasonInputSchema } from './change-reason.js';
import { deliverableId } from './deliverables.js';
import { zonedTimes } from './zoned-time.js';
import { mayChangeTaskBaseState } from './task-policy.js';
import { runUsageNameSchema } from './usage-name.js';
import { automationSdkRunKindSchema, RUN_STATE_REASONS, runResultStateSchema } from './run-contract.js';
import { QUESTION_KINDS } from './task-schema.js';
import { digestSchema, projectIdSchema, runIdSchema, taskIdSchema, taskStateSchema } from './fields.js';
import { uiLocales } from '@alpacawork/core/ui-language';
import { canonicalTimeZone } from './personal-settings.js';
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

export const AUTOMATION_SDK_CONTRACT_VERSION = 5;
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
/** A time a caller names, often one it read in the workspace's time zone. */
const givenTime = z.iso.datetime({ offset: true });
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
  projectId: taskIdSchema.describe('ID of the project the task is in when the event is read (for example, P1).'),
  parentId: taskIdSchema.nullable().describe('ID of the parent task when the event is read, or null when directly under the project.'),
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
const eventFilters = ['to', 'askedTo', 'role', 'from', 'skills'] as const;
type EventRow = { by: readonly ProgramEventActor['kind'][]; filters?: readonly (typeof eventFilters)[number][] };
const anyone = ['user', 'coordinator', 'ai', 'automation'] as const;
const people = ['user', 'coordinator'] as const;
const speakers = [...people, 'ai'] as const;
const stateFilters = ['from', 'skills'] as const;
/**
 * Everything that can happen to a task: what (event), what became of it (action), who can cause it, and the filters
 * that apply. The declared types, the save-time checks, the matching and the screen all read these rows.
 */
export const automationTaskEvents = {
  request: { sent: { by: anyone, filters: ['to'] } },
  question: {
    asked: { by: ['ai'], filters: ['askedTo'] },
    answered: { by: speakers, filters: ['askedTo'] },
    closed: { by: anyone, filters: ['askedTo'] },
  },
  report: { progress: { by: ['ai'] }, done: { by: ['ai'] }, accepted: { by: people }, sent_back: { by: people } },
  comment: { added: { by: anyone, filters: ['role'] } },
  run: {
    started: { by: ['ai'], filters: ['role'] },
    succeeded: { by: ['ai'], filters: ['role'] },
    failed: { by: ['ai'], filters: ['role'] },
    stopped: { by: ['ai'], filters: ['role'] },
  },
  task: {
    created: { by: anyone },
    doing: { by: anyone, filters: stateFilters },
    waiting: { by: speakers, filters: stateFilters },
    done: { by: speakers, filters: stateFilters },
    error: { by: ['ai'], filters: stateFilters },
    stopped: { by: anyone, filters: stateFilters },
    held: { by: people },
    unheld: { by: speakers },
    archived: { by: people },
    restored: { by: people },
  },
} as const satisfies Record<string, Record<string, EventRow>>;
export type TaskEventKind = keyof typeof automationTaskEvents;
/**
 * Everything an automation can change on its way (config.on.before), in the same words as the events: what the text is
 * (kind and action), who can write it, the filters that apply, and the shape of the value run() receives and returns.
 */
export const automationBeforeEvents = {
  request: { sent: { by: anyone, filters: ['to'], value: 'text' } },
  question: {
    asked: { by: ['ai'], filters: ['askedTo'], value: 'question' },
    answered: { by: speakers, filters: ['askedTo'], value: 'text' },
  },
  report: {
    progress: { by: ['ai'], value: 'entry' },
    done: { by: ['ai'], value: 'entry' },
    sent_back: { by: people, value: 'text' },
  },
  comment: { added: { by: anyone, filters: ['role'], value: 'entry' } },
  reply: { sent: { by: ['coordinator', 'ai'], filters: ['role'], value: 'text' } },
} as const satisfies Record<string, Record<string, EventRow & { value: 'text' | 'entry' | 'question' }>>;
export type BeforeKind = keyof typeof automationBeforeEvents;
type EventRows = Record<string, EventRow>;
type ActionOf<R extends EventRows> = Extract<keyof R, string>;
const actionsOf = <const R extends EventRows>(rows: R) => Object.keys(rows) as [ActionOf<R>, ...ActionOf<R>[]];
type EventAction<K extends TaskEventKind> = ActionOf<(typeof automationTaskEvents)[K]>;
const eventRow = (kind: TaskEventKind, action: string) => (automationTaskEvents[kind] as EventRows)[action]!;

const aiRole = namedSchema('AiRole', automationAiRoleSchema
  .describe('Role of an AI on its own task when the event happened: its owner, or a member the owner placed.'), 'output');
const aiActor = z.strictObject({
  kind: z.literal('ai').describe('An AI working on a task.'),
  role: aiRole.describe('Role the AI had on its own task when the event happened.'),
  taskId: taskIdSchema.describe('ID of the task the AI belongs to, which can differ from the task the event is about.'),
}).describe('AI that caused an event.');
const eventActor = namedSchema('EventActor', z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('user').describe('The user, on the screen or in a terminal.') }),
  z.strictObject({ kind: z.literal('coordinator').describe('The coordinator AI, acting for the user.') }),
  aiActor,
  z.strictObject({
    kind: z.literal('automation').describe('An automation.'),
    automationId: automationIdSchema.describe('ID of the automation.'),
  }),
]).describe('Who caused an event.'), 'output');
export type ProgramEventActor = z.infer<typeof eventActor>;
const words = {
  by: eventActor.describe('Who caused the event.'),
  task: task.describe('Task metadata for the event.'),
  title: z.string().describe('Log entry title, falling back to the task title when absent.'),
  description: bytes(AUTOMATION_MAX_BYTES).describe('Event description text, truncated to 65,536 UTF-8 bytes.'),
  descriptionTruncated: z.boolean().describe('Whether description was truncated at 65,536 UTF-8 bytes.'),
};
const runFailureReason = namedSchema('RunFailureReason', z.enum(RUN_STATE_REASONS.failed)
  .describe('Failure cause recorded when a run fails.'), 'output');
const run = namedSchema('TaskRun', z.strictObject({
  id: runIdSchema.describe('Run ID of the first attempt for the request (for example, R1).'),
  role: aiRole.describe('Role of the AI that ran (owner or member).'),
  agent: name.describe('Configured agent name used for the attempt.'),
  model: name.nullable().describe('Model name selected for the attempt, or null if not set.'),
  effort: name.nullable().describe('Effort level selected for the attempt, or null if not set.'),
  reason: runFailureReason.nullable().describe('Failure reason when action is "failed", or null otherwise.'),
  startedAt: date.nullable().describe('ISO 8601 UTC start time of the attempt, or null if it never started.'),
  endedAt: date.nullable().describe('ISO 8601 UTC end time of the attempt, or null while running or if unrecorded.'),
}).describe('Details of the AI run attempt a run event is about (id is the first attempt ID for the request).'), 'output');

function oneOrMoreSchema<const T extends z.ZodEnum>(item: T, error?: string) {
  return z.union([item, z.array(item).min(1).max(item.options.length)
    .refine(values => new Set(values).size === values.length, 'Choose each value once')], { error });
}
const anyOf = <T>(expected: OneOrMore<T> | undefined, actual: T) => expected === undefined || list(expected).includes(actual);
/** What the event itself leaves out: its description before the cut at 65,536 bytes. */
type MatchEvidence = { description?: string };

type EventFilters = {
  action?: OneOrMore<string>; by?: OneOrMore<ProgramEventActor['kind']>;
  to?: OneOrMore<Speaker>; askedTo?: OneOrMore<'user' | 'task'>; role?: OneOrMore<Speaker>;
  from?: OneOrMore<TaskBaseState>; skills?: readonly string[];
  userRequestedOnly?: boolean; includeAutomated?: boolean; contains?: string;
};
type OneOrMore<T> = T | readonly T[];
type AiRole = z.infer<typeof aiRole>;
type Speaker = AiRole | 'coordinator';
type EventFacts = {
  kind: string; action: string; by: ProgramEventActor; task: z.infer<typeof task> | null; title: string; description: string;
  request?: { to: Speaker }; question?: { askedTo: { kind: 'user' | 'task' } }; change?: { from: TaskBaseState } | null;
};
const list = <T>(value: OneOrMore<T> | undefined): readonly T[] => value === undefined ? [] : [value].flat() as T[];
const sharedFilters = {
  userRequestedOnly: z.boolean().optional().describe('Match only tasks requested directly by the user (defaults to false).'),
  includeAutomated: z.boolean().optional()
    .describe('Also match events caused by automations and events on tasks created by automations (defaults to false).'),
  contains: nonblank(500).optional()
    .describe('Case-sensitive substring that must appear in the title or untruncated description (defaults to no text filter).'),
};
const roleFilter = oneOrMoreSchema(aiRole).optional()
  .describe('Role(s) the AI had on its own task when the event happened; matches AIs only (defaults to no role filter).');
const actionFilter = <const R extends EventRows>(rows: R) =>
  oneOrMoreSchema(z.enum(actionsOf(rows)), `Use one or more of: ${actionsOf(rows).join(', ')}`);
/** Filters of one event. Its rows decide which of them fit the chosen actions, so a filter that can never match is refused. */
function taskWhere<const S extends z.ZodRawShape>(kind: string, rows: EventRows, shape: S) {
  const actions = actionsOf(rows);
  const senders = anyone.filter(actor => actions.some(action => rows[action]!.by.includes(actor)));
  const fields = {
    by: oneOrMoreSchema(z.enum(senders as ['ai', ...typeof senders]), `Use one or more of: ${senders.join(', ')}`).optional()
      .describe('Who caused the event (defaults to anyone but an automation, or to anyone with includeAutomated).'),
    ...sharedFilters,
  };
  const names = [...Object.keys(shape), ...Object.keys(fields)];
  return z.strictObject({ ...shape, ...fields }, {
    error: issue => issue.code === 'unrecognized_keys' ? `Use only these filters for "${kind}": ${names.join(', ')}`
      : issue.input === undefined ? `Choose where.action: ${actions.join(', ')}` : undefined,
  }).superRefine((value, context) => {
    const where = value as EventFilters;
    const chosen = where.action === undefined ? actions : list(where.action) as typeof actions;
    const refuse = (path: string, message: string) => context.addIssue({ code: 'custom', path: [path], message });
    for (const filter of eventFilters) {
      const unfit = where[filter] === undefined ? [] : chosen.filter(action => !rows[action]!.filters?.includes(filter));
      if (!unfit.length) continue;
      const usable = Object.keys(shape).filter(name => name === 'action' || chosen.every(action =>
        rows[action]!.filters?.includes(name as typeof filter)));
      refuse(filter, `"${filter}" does not apply to ${unfit.join(', ')}. Filters for this choice: ${[...usable, ...Object.keys(fields)].join(', ')}`);
    }
    const by = list(where.by);
    const roles = list(where.role).map(role => role === 'coordinator' ? role : 'ai');
    if (roles.length && by.some(actor => !(roles as string[]).includes(actor)))
      refuse('role', `"role" matches ${roles.includes('coordinator') ? 'the coordinator and AIs' : 'AIs'} only. Write by: "${roles[0]}", or leave out by`);
    if (by.includes('automation') && !where.includeAutomated) refuse('by', 'by: "automation" needs includeAutomated: true');
    const possible = new Set(chosen.flatMap(action => rows[action]!.by));
    const idle = by.length ? chosen.filter(action => !by.some(actor => rows[action]!.by.includes(actor))) : [];
    if (by.some(actor => !possible.has(actor)) || idle.length)
      refuse('by', `Nothing would match. Who can cause it: ${chosen.map(action => `${action} (${rows[action]!.by.join(', ')})`).join(', ')}`);
    if (where.from !== undefined && chosen.every(action => rows[action]!.filters?.includes('from'))) {
      const before = (action: string) => TASK_BASE_STATES.filter(state =>
        (TASK_BASE_STATES as readonly string[]).includes(action) && mayChangeTaskBaseState(state, action as TaskBaseState, where.userRequestedOnly));
      const from = list(where.from), reachable = new Set(chosen.flatMap(before));
      if (from.some(state => !reachable.has(state)) || chosen.some(action => !before(action).some(state => from.includes(state))))
        refuse('from', `A task cannot make this change. Possible "from": ${chosen.map(action => `${action} (${before(action).join(', ')})`).join(', ')}`);
    }
  });
}

function taskEventMatches(where: EventFilters | undefined, event: EventFacts, evidence?: MatchEvidence): boolean {
  const { action, by, to, askedTo, role, from, userRequestedOnly, includeAutomated, contains } = where ?? {};
  return (includeAutomated || event.by.kind !== 'automation' && !event.task?.origin)
    && anyOf(action, event.action) && anyOf(by, event.by.kind)
    && (role === undefined || event.by.kind === 'ai' && anyOf(role, event.by.role) || event.by.kind === 'coordinator' && anyOf(role, 'coordinator'))
    && (to === undefined || !!event.request && anyOf(to, event.request.to))
    && (askedTo === undefined || !!event.question && anyOf(askedTo, event.question.askedTo.kind))
    && (from === undefined || !!event.change && anyOf(from, event.change.from))
    && (!userRequestedOnly || !event.task || event.task.userRequested)
    && (contains === undefined || event.title.includes(contains) || (evidence?.description ?? event.description).includes(contains));
}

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
/** One sample event of a trigger, for writing a test event by hand. */
function taskExample(rows: EventRows, where: EventFilters | undefined) {
  const action = list(where?.action)[0] ?? actionsOf(rows)[0]!;
  const role = list(where?.role)[0];
  const actor = role !== undefined ? role === 'coordinator' ? role : 'ai'
    : list(where?.by).find(actor => rows[action]!.by.includes(actor)) ?? rows[action]!.by[0]!;
  return {
    action,
    by: actor === 'ai' ? { kind: actor, role: role ?? 'owner', taskId: 'T1' }
      : actor === 'automation' ? { kind: actor, automationId: 'A1' } : { kind: actor },
    task: { id: 'T1', title: '', state: 'waiting', userRequested: true, origin: null, projectId: 'P1', parentId: null },
    title: '', description: '', descriptionTruncated: false,
  };
}

type EventDefinition<W extends z.ZodType, E extends z.core.$ZodTypeDiscriminable> = {
  source: 'schedule' | 'task_event' | 'signal' | 'reply' | 'value'; coalesce?: boolean; candidates: 'next' | 'task' | 'words' | 'retained';
  onDescription: string;
  whereDescription: string;
  matches: (where: z.output<W>, event: z.output<E>, evidence?: MatchEvidence) => boolean;
  example: (at: string, where?: z.output<W>) => object;
  written?: (at: string, input: unknown) => object;
  manual?: (at: string) => z.output<E>;
  display: (event: z.output<E>) => EventDisplay;
};
function eventDefinition<const K extends string, W extends z.ZodType, E extends z.core.$ZodTypeDiscriminable,
  const D extends EventDefinition<W, E>>(kind: K, where: W, event: E, definition: D & EventDefinition<W, E>) {
  return { ...definition as EventDefinition<W, E> & Pick<D, 'source'>, kind, where, event,
    on: z.strictObject({ event: z.literal(kind).describe(definition.onDescription), where: where.describe(definition.whereDescription) }) };
}
/** The parts every event about a task shares; `fields` are its own. */
const taskEventObject = <const K extends TaskEventKind, const A extends EventAction<K>, F extends z.ZodRawShape>(
  kind: K, actions: readonly A[], description: string, fields: F) => eventBase.extend({
    ref: text(256).describe('Task log entry ID that recorded the event.'),
    at: date.describe('ISO 8601 UTC timestamp when the event was recorded.'),
    kind: z.literal(kind).describe('What the event is about (the event name in config.on).'),
    action: z.enum(actions as [A, ...A[]]).describe('What happened.'),
    ...{ ...words, ...fields } as Omit<typeof words, keyof F> & F,
  }).describe(description);
const taskEvent = <const K extends TaskEventKind, W extends z.ZodType, E extends z.core.$ZodTypeDiscriminable>(
  kind: K, where: W, event: E, onDescription: string, details: (event: z.output<E>) => EventDisplay['fields'] = () => []) =>
  eventDefinition(kind, where, event, {
    source: 'task_event', candidates: 'task', onDescription, whereDescription: `Filters for "${kind}" events.`,
    matches: (where, event, evidence) => taskEventMatches(where as EventFilters | undefined, event as EventFacts, evidence),
    example: (_at, where) => ({ ...taskExample(automationTaskEvents[kind], where as EventFilters | undefined), ...eventExamples[kind](where as EventFilters | undefined) }),
    display: event => {
      const { task, title, action, by } = event as EventFacts;
      return { title: `${task!.id} ${title || task!.title}`, fields: [['task', task!.id], ['action', action],
        ['by', by.kind === 'ai' ? by.role : by.kind], ...details(event)] };
    },
  });
const eventExamples: Record<TaskEventKind, (where: EventFilters | undefined) => object> = {
  request: where => ({ request: { to: list(where?.to)[0] ?? 'owner' } }),
  question: where => ({ question: { id: 'L1', title: '', askedTo: list(where?.askedTo)[0] === 'task' ? { kind: 'task', taskId: 'T2' } : { kind: 'user' },
    state: ({ asked: 'open', answered: 'answered' } as Record<string, string>)[list(where?.action)[0] ?? 'asked'] ?? 'withdrawn', decision: null, items: [] } }),
  report: () => ({}),
  comment: () => ({}),
  run: where => {
    const action = list(where?.action)[0] ?? 'started';
    return { run: { id: 'R1', role: list(where?.role)[0] ?? 'owner', agent: 'claude', model: 'haiku', effort: 'low',
      reason: action === 'failed' ? 'exit' : null, startedAt: null, endedAt: null } };
  },
  task: where => {
    const action = list(where?.action)[0] ?? 'created';
    const from = list(where?.from)[0] ?? TASK_BASE_STATES.find(state => mayChangeTaskBaseState(state, action as TaskBaseState, where?.userRequestedOnly));
    return { change: (TASK_BASE_STATES as readonly string[]).includes(action) ? { from, to: action } : null };
  },
};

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

const askedTo = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('user').describe('The user must answer.') }),
  z.strictObject({
    kind: z.literal('task').describe('The owner AI of another task must answer.'),
    taskId: taskIdSchema.describe('ID of the task whose owner must answer.'),
  }),
]).describe('Who must answer a question.');
const eventQuestion = namedSchema('EventQuestion', z.strictObject({
  id: z.string().describe('Question ID, the same on every event about the question.'),
  title: z.string().describe('Question title.'),
  askedTo: askedTo.describe('Who must answer.'),
  state: z.enum(['open', 'answered', 'withdrawn', 'expired']).describe('State of the question once this event was recorded.'),
  decision: z.enum(ANSWER_DECISIONS).nullable()
    .describe('Verdict on the result when the answer to a question asking to accept a result recorded one, or null otherwise (read items[].answer then).'),
  items: z.array(namedSchema('EventQuestionItem', questionItem.extend({
    answer: questionAnswer.nullable().describe('How this item was answered, or null unless state is "answered".'),
  }).describe('One item of the question and its answer.'), 'output')).describe('Question items in the order asked.'),
}).describe('Question an event is about.'), 'output');
const stateActions = ['doing', 'waiting', 'done', 'error', 'stopped'] as const;
const otherTaskActions = ['created', 'held', 'unheld', 'archived', 'restored'] as const;
const speaker = namedSchema('Speaker', z.enum(['coordinator', ...automationAiRoleSchema.options])
  .describe('The coordinator, or the role an AI has on its own task: its owner, or a member the owner placed.'), 'output');
const speakerFilter = oneOrMoreSchema(speaker).optional();
const replyWhere = taskWhere('reply', automationBeforeEvents.reply, {
  action: actionFilter(automationBeforeEvents.reply).optional().describe('Always "sent"; may be left out.'),
  role: oneOrMoreSchema(z.enum(['coordinator', 'member'])).optional()
    .describe('Whose reply: "coordinator" for its reply in the chat, or "member" for the result a member returns to the owner (defaults to either).'),
}).optional();
/** What a reply and a value on its way are listed as: their Task, when they have one, and their first words. */
const wordsDisplay = ({ task, action, by, title, description }: EventFacts): EventDisplay => {
  const words = title || description.trim().split('\n', 1)[0]!.slice(0, 120);
  return { title: task ? `${task.id} ${words}` : words, fields: [...task ? [['task', task.id] as [string, string]] : [],
    ['action', action], ['by', by.kind === 'ai' ? by.role : by.kind]] };
};
export const automationEvents = {
  request: taskEvent(
    'request',
    taskWhere('request', automationTaskEvents.request, {
      action: actionFilter(automationTaskEvents.request).optional().describe('Always "sent"; may be left out.'),
      to: oneOrMoreSchema(aiRole).optional().describe('Role(s) of the AI the request goes to (defaults to any role).'),
    }).optional(),
    taskEventObject('request', actionsOf(automationTaskEvents.request),
      'Occurs when an AI is asked to work (continuations alpacawork starts by itself, and sending a result back for review, do not fire this event).', {
        description: bytes(AUTOMATION_MAX_BYTES).describe('Text of the request, truncated to 65,536 UTF-8 bytes.'),
        request: z.strictObject({ to: aiRole.describe('Role the receiving AI had when the request was sent.') }).describe('Where the request goes.'),
      }),
    'Run when an AI is asked to work.', event => [['requestTo', event.request.to]],
  ),
  question: taskEvent(
    'question',
    taskWhere('question', automationTaskEvents.question, {
      action: actionFilter(automationTaskEvents.question).describe('What happened to the question: asked, answered, or closed without an answer.'),
      askedTo: oneOrMoreSchema(z.enum(['user', 'task'])).optional()
        .describe('Who must answer: the user ("user") or the owner AI of another task ("task") (defaults to either).'),
    }),
    taskEventObject('question', actionsOf(automationTaskEvents.question), 'Occurs when an AI asks a question, and when it is answered or closed without an answer.', {
      by: eventActor.describe('Who asked, answered or closed the question.'),
      description: bytes(AUTOMATION_MAX_BYTES).describe('The question with its choices, or the text of the answer, truncated to 65,536 UTF-8 bytes.'),
      question: eventQuestion.describe('The question.'),
    }),
    'Run when an AI asks a question, or its question is answered or closed.', event => [['askedTo', event.question.askedTo.kind]],
  ),
  report: taskEvent(
    'report',
    taskWhere('report', automationTaskEvents.report, { action: actionFilter(automationTaskEvents.report).describe('Progress report, completion report, or the verdict on a result: accepted or sent back.') }),
    taskEventObject('report', actionsOf(automationTaskEvents.report), 'Occurs when an owner AI reports progress or completion, and when the reported result is accepted or sent back.', {}),
    'Run when an AI reports, or its result is accepted or sent back.',
  ),
  comment: taskEvent(
    'comment',
    taskWhere('comment', automationTaskEvents.comment, { action: actionFilter(automationTaskEvents.comment).optional().describe('Always "added"; may be left out.'), role: roleFilter }).optional(),
    taskEventObject('comment', actionsOf(automationTaskEvents.comment), 'Occurs when a comment is added to a task.', {}),
    'Run when a comment is added to a task.',
  ),
  run: taskEvent(
    'run',
    taskWhere('run', automationTaskEvents.run, { action: actionFilter(automationTaskEvents.run).describe('How the AI run changed.'), role: roleFilter }),
    taskEventObject('run', actionsOf(automationTaskEvents.run),
      'Occurs when an AI run on a task first starts (not on a fallback retry) or ends (needs_review does not fire this event).', {
        ref: text(256).describe('Run event ID in "<runId>.<state>" form (for example, R1.failed).'),
        by: aiActor.describe('AI that ran, also when someone else stopped the run.'),
        title: z.string().describe('Instruction title (or first line of the request body up to 120 characters) when started, or the first line of the final reply (up to 120 characters, empty if absent) when ended.'),
        description: bytes(AUTOMATION_MAX_BYTES)
          .describe('Request body when started, or the final reply text when ended (empty if unavailable), truncated to 65,536 UTF-8 bytes.'),
        run: run.describe('Details of the run attempt.'),
      }),
    'Run when an AI run starts or ends.', event => [['run', event.run.id]],
  ),
  task: taskEvent(
    'task',
    taskWhere('task', automationTaskEvents.task, {
      action: actionFilter(automationTaskEvents.task).describe('What the task became.'),
      from: oneOrMoreSchema(state).optional().describe('Base state(s) before the change (defaults to any; only for doing, waiting, done, error and stopped).'),
      skills: z.array(runUsageNameSchema).min(1).refine(values => new Set(values).size === values.length, 'Choose each skill once').optional()
        .describe('Match only tasks that used at least one of these skill names (defaults to no skill filter; only for doing, waiting, done, error and stopped).'),
    }),
    z.discriminatedUnion('action', [
      taskEventObject('task', stateActions, 'A change of the base state.', {
        change: z.strictObject({ from: state.describe('Base state before.'), to: state.describe('Base state after.') }).describe('The change of the base state.'),
      }),
      taskEventObject('task', otherTaskActions, 'A change that keeps the base state.', {
        change: z.null().describe('Always null: the base state did not change.'),
      }),
    ]).describe('Occurs when a task is created, changes its base state, is put on hold or taken off it, or is archived or restored.'),
    'Run when a task is created, changes state, is held, archived or restored.',
    event => event.change ? [['from', event.change.from], ['to', event.change.to]] : [],
  ),
  reply: eventDefinition(
    'reply',
    replyWhere,
    eventBase.extend({
      ref: text(256).describe('Run ID of the reply (for example, R1).'),
      at: date.describe('ISO 8601 UTC timestamp when the reply arrived.'),
      kind: z.literal('reply').describe('What the event is about (the event name in config.on).'),
      action: z.enum(actionsOf(automationBeforeEvents.reply)).describe('What happened.'),
      by: eventActor.describe('Who replied.'),
      task: task.nullable().describe('Task the member works on, or null in the coordinator chat.'),
      description: bytes(AUTOMATION_MAX_BYTES).describe('The reply as it arrived, truncated to 65,536 UTF-8 bytes.'),
      descriptionTruncated: words.descriptionTruncated,
    }).describe('Occurs when the coordinator has replied in the chat, or a member has returned its result to the owner.'),
    {
      source: 'reply', candidates: 'words',
      onDescription: 'Run when the coordinator has replied, or a member has returned its result.', whereDescription: 'Filters for "reply" events.',
      matches: (where, event, evidence) => taskEventMatches(where as EventFilters | undefined, { ...event, title: '' }, evidence),
      example: (_at, where) => {
        const { title: _title, ...example } = taskExample(automationBeforeEvents.reply, { role: 'coordinator', ...where as EventFilters | undefined });
        return { ...example, description: 'Text', ...example.by.kind === 'coordinator' && { task: null } };
      },
      display: event => wordsDisplay({ ...event, title: '' }),
    },
  ),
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
      source: 'schedule', candidates: 'next',
      onDescription: 'Run on a recurring cron schedule.',
      whereDescription: 'Schedule expression settings.',
      matches: () => true, example: at => ({ scheduledAt: at }),
      manual: at => ({ kind: 'schedule' as const, ref: at, at, manual: true, scheduledAt: at }),
      display: event => ({ title: null, fields: [['scheduledAt', event.scheduledAt]] }),
    },
  ),
  signal: eventDefinition(
    'signal',
    z.undefined().optional(),
    signalEventSchema(signalItem),
    {
      source: 'signal', coalesce: true, candidates: 'retained',
      onDescription: 'Run when an external signal arrives via CLI or webhook.',
      whereDescription: 'Omit for signal triggers; signal accepts no filter.',
      matches: () => true, example: () => ({}),
      written: (at, data) => ({ count: 1, firstAt: at, lastAt: at, items: [{ at, by: { kind: 'user' }, key: null, data }] }),
      display: event => automationSignalDataDisplay(event.items[0]?.data),
    },
  ),
} as const;

const textValue = z.string().describe('The text. Return it, changed or as it is, and that is what goes on.');
const entryValue = namedSchema('EntryValue', z.strictObject({
  title: z.string().describe('Title of the report or comment.'),
  description: z.string().describe('Body of the report or comment.'),
}).describe('The report or comment. Return it, changed or as it is, and that is what is recorded.'), 'output');
const questionValue = namedSchema('QuestionValue', z.strictObject({
  title: z.string().describe('Title of the question.'),
  description: z.string().describe('Body of the question.'),
  items: z.array(questionItem).describe('Items in the order asked. Only their wording can change: the number of items, and the names and order of the choices, must stay as they are.'),
}).describe('The question. Return it, changed or as it is, and that is what is asked.'), 'output');
const beforeValues = { text: textValue, entry: entryValue, question: questionValue };
/** The parts every value on its way shares; `fields` are its own. */
const beforeEventObject = <const K extends BeforeKind, const A extends string, V extends z.ZodType, F extends z.ZodRawShape>(
  kind: K, actions: readonly A[], value: V, description: string, fields: F) => eventBase.extend({
    ref: text(256).describe('ID of what the value belongs to.'),
    at: date.describe('ISO 8601 UTC timestamp when the value was written.'),
    kind: z.literal(kind).describe('What the value is (the name in config.on).'),
    action: z.enum(actions as [A, ...A[]]).describe('What is about to happen.'),
    by: eventActor.describe('Who wrote the value.'),
    task: task.nullable().describe('Task the value is about, or null in the coordinator chat.'),
    value, ...fields,
  }).describe(description);
const answeredQuestion = { question: eventQuestion.describe('The question being answered.') };
const beforeExampleValues = {
  text: 'Text', entry: { title: 'Title', description: 'Text' },
  question: { title: 'Title', description: 'Text', items: [{ kind: 'choose', text: 'Question', note: null, choices: [], stop: null }] },
};
const beforeEvent = <const K extends BeforeKind, W extends z.ZodType, E extends z.core.$ZodTypeDiscriminable>(
  kind: K, where: W, event: E, onDescription: string, details: (where: EventFilters | undefined) => object = () => ({})) => {
  const rows: Record<string, EventRow & { value: keyof typeof beforeValues }> = automationBeforeEvents[kind];
  const definition: EventDefinition<W, E> = {
    source: 'value', candidates: 'words', onDescription, whereDescription: `Filters for a ${kind} on its way.`,
    matches: (where, event) => taskEventMatches(where as EventFilters | undefined, valueFacts(event as ProgramBeforeEvent)),
    example: (_at, where) => {
      const { title: _title, description: _description, descriptionTruncated: _truncated, ...example } =
        taskExample(rows, where as EventFilters | undefined);
      return { ...example, ...(example.by.kind === 'coordinator' || list((where as EventFilters | undefined)?.to)[0] === 'coordinator') && kind !== 'comment' && { task: null },
        ...details(where as EventFilters | undefined), value: beforeExampleValues[rows[example.action]!.value] };
    },
    display: event => wordsDisplay(valueFacts(event as ProgramBeforeEvent)),
  };
  return { ...definition, source: 'value' as const, kind, where, event,
    on: z.strictObject({ before: z.literal(kind).describe(onDescription), where: where.describe(definition.whereDescription) }) };
};
const answerExample = (where: EventFilters | undefined) => list(where?.action)[0] === 'answered'
  ? eventExamples.question(where) : { question: { askedTo: list(where?.askedTo)[0] === 'task' ? { kind: 'task', taskId: 'T2' } : { kind: 'user' } } };
/** What config.on.before takes: the value goes through run(), and what it returns goes on in its place. */
export const automationBefore = {
  request: beforeEvent('request',
    taskWhere('request', automationBeforeEvents.request, {
      action: actionFilter(automationBeforeEvents.request).optional().describe('Always "sent"; may be left out.'),
      to: speakerFilter.describe('Who the request goes to: "coordinator" for what the user writes in the coordinator chat, or the role of the AI (defaults to anyone).'),
    }).optional(),
    beforeEventObject('request', actionsOf(automationBeforeEvents.request), textValue,
      'What the user, the coordinator, an AI or an automation asks for, before the AI gets it.', {
        request: z.strictObject({ to: speaker.describe('Who the request goes to.') }).describe('Where the request goes.'),
      }),
    'Change a request before the AI gets it.', where => ({ request: { to: list(where?.to)[0] ?? 'owner' } })),
  question: beforeEvent('question',
    taskWhere('question', automationBeforeEvents.question, {
      action: actionFilter(automationBeforeEvents.question).describe('"asked" for the question an AI asks, or "answered" for the answer to it.'),
      askedTo: oneOrMoreSchema(z.enum(['user', 'task'])).optional()
        .describe('Who must answer: the user ("user") or the owner AI of another task ("task") (defaults to either).'),
    }),
    z.discriminatedUnion('action', [
      beforeEventObject('question', ['asked'], questionValue, 'A question an AI asks, before it is recorded.', {
        question: z.strictObject({ askedTo: askedTo.describe('Who must answer.') }).describe('Where the question goes.'),
      }),
      beforeEventObject('question', ['answered'], textValue, 'The answer to a question, before the AI gets it.', answeredQuestion),
    ]).describe('A question before it is recorded, or its answer before the AI gets it.'),
    'Change a question before it is recorded, or its answer before the AI gets it.', answerExample),
  report: beforeEvent('report',
    taskWhere('report', automationBeforeEvents.report, { action: actionFilter(automationBeforeEvents.report)
      .describe('Progress report, completion report, or the text that sends a result back.') }),
    z.discriminatedUnion('action', [
      beforeEventObject('report', ['progress', 'done'], entryValue, 'A report an owner AI writes, before it is recorded.', {}),
      beforeEventObject('report', ['sent_back'], textValue, 'The text that sends a result back, before the AI gets it.', {}),
    ]).describe('A report before it is recorded, or the text that sends a result back before the AI gets it.'),
    'Change a report before it is recorded, or the text that sends a result back before the AI gets it.'),
  comment: beforeEvent('comment',
    taskWhere('comment', automationBeforeEvents.comment, {
      action: actionFilter(automationBeforeEvents.comment).optional().describe('Always "added"; may be left out.'), role: roleFilter }).optional(),
    beforeEventObject('comment', actionsOf(automationBeforeEvents.comment), entryValue, 'A comment, before it is recorded.', {}),
    'Change a comment before it is recorded.'),
  reply: beforeEvent('reply',
    replyWhere,
    beforeEventObject('reply', actionsOf(automationBeforeEvents.reply), textValue,
      'The coordinator’s reply before it is shown as final, or a member’s result before the owner gets it.', {}),
    'Change the coordinator’s reply, or the result a member returns, before it arrives.'),
} as const;
const beforeRows = Object.values(automationBefore);
export const automationBeforeEventSchema = z.union(beforeRows.map(row => row.event) as [(typeof beforeRows)[number]['event'], ...(typeof beforeRows)[number]['event'][]])
  .describe('A value on its way, delivered to an automation that declares config.on.before.');
export type ProgramBeforeEvent = z.infer<typeof automationBeforeEventSchema>;
export type ProgramValue = ProgramBeforeEvent['value'];
export const programValueSchema = z.union([textValue, questionValue, entryValue])
  .describe('A value on its way: text, a question, or the title and body of a report or comment.');
/** One value as it was written and as the automations left it, for the screen to compare. */
export const automationPassViewSchema = z.strictObject({
  written: programValueSchema, arrived: programValueSchema,
});
const valueFacts = ({ value, ...event }: ProgramBeforeEvent): EventFacts => ({ ...event as Omit<typeof event, 'question'>,
  title: typeof value === 'string' ? '' : value.title, description: typeof value === 'string' ? value : value.description,
  ...'question' in event && { question: event.question } });
const valueShape = (event: ProgramBeforeEvent) =>
  (automationBeforeEvents[event.kind] as Record<string, { value: keyof typeof beforeValues }>)[event.action]!.value;
/** Only what an AI writes with a command can go back to it: anyone else's words were already accepted. */
export const automationValueRejectable = (event: ProgramBeforeEvent): boolean => event.by.kind === 'ai' && valueShape(event) !== 'text';
const frameOf = (value: z.infer<typeof questionValue>) => JSON.stringify(value.items.map(({ kind, choices, stop }) =>
  [kind, choices.map(({ name, recommended }) => [name, recommended !== null]), stop !== null]));
export const AUTOMATION_REJECT_REASON_CHARS = 300;
/** What run() returned as the value that goes on, or why it cannot. */
export function automationReturnedValue(event: ProgramBeforeEvent, returned: unknown): { value: ProgramValue } | { problem: string } {
  if (returned === undefined || returned === null) return { problem: 'run() returned no value. Return event.value to pass it on as it is' };
  const shape = valueShape(event), parsed = beforeValues[shape].safeParse(returned);
  if (!parsed.success) {
    const { path, message } = closestIssues(parsed.error.issues)[0]!;
    return { problem: `run() returned a value of another shape: ${path.length ? path.join('.') + ': ' : ''}${message}` };
  }
  const value = parsed.data as ProgramValue;
  const emptied = (part: 'title' | 'description') => typeof value !== 'string' && !value[part].trim() && !!(event.value as typeof value)[part].trim();
  if (typeof value === 'string' ? !value.trim() : emptied('title') || emptied('description'))
    return { problem: 'run() returned an empty value' };
  if (shape === 'question' && frameOf(value as z.infer<typeof questionValue>) !== frameOf(event.value as z.infer<typeof questionValue>))
    return { problem: 'run() changed the items or the choices of the question. Change only their wording' };
  return { value };
}

const eventRows = Object.values(automationEvents);
const taskEventRows = eventRows.filter(row => row.source === 'task_event') as (typeof automationEvents)[TaskEventKind][];
const eventUnion = <const R extends { event: z.core.$ZodTypeDiscriminable }>(rows: readonly R[]) =>
  z.discriminatedUnion('kind', rows.map(row => row.event) as [R['event'], ...R['event'][]]);
/** Names the two parts when they were written as one word, such as "report.done". */
const wrongEvent = (names: readonly string[], note = '') => (issue: { input?: unknown }) => {
  const input = issue.input && typeof issue.input === 'object' ? (issue.input as { event?: unknown }).event : undefined;
  const [kind, action] = typeof input === 'string' ? input.split('.', 2) as [string, string?] : [''];
  if (Object.hasOwn(automationTaskEvents, kind) && action && eventRow(kind as TaskEventKind, action))
    return `Write the event and its action separately: { event: '${kind}', where: { action: '${action}' } }`;
  return `${note}Use one of: ${names.join(', ')}`;
};
const triggerUnion = <const R extends { kind: string; on: z.ZodObject }>(rows: readonly R[], note?: string) =>
  z.discriminatedUnion('event', rows.map(row => row.on) as [R['on'], ...R['on'][]], { error: wrongEvent(rows.map(row => row.kind), note) });
const beforeUnion = z.discriminatedUnion('before', beforeRows.map(row => row.on) as [(typeof beforeRows)[number]['on'], ...(typeof beforeRows)[number]['on'][]],
  { error: () => `Nothing to change there. Use one of: ${beforeRows.map(row => row.kind).join(', ')}` });
const beforeTrigger = beforeUnion.describe('One kind of value on its way, and the filters that narrow it.');
const trigger = triggerUnion(eventRows).describe('One event and the filters that narrow it.');
const taskTrigger = triggerUnion(taskEventRows, 'A list takes task events only. ').describe('One task event and the filters that narrow it.');
export const automationOnSchema = namedSchema('AutomationTrigger', z.union([
  trigger,
  z.array(taskTrigger).min(1).describe('Several task events: any of them starts a run. One record starts at most one run, for the first event listed that matches.'),
  beforeTrigger,
  z.array(beforeTrigger).min(1).describe('Several kinds of values: any of them goes through run().'),
]).describe('What starts the automation: one event or a list of task events after they happen (event), or one or more kinds of values on their way (before).'), 'input');
export const automationEventSchema = z.union([eventUnion(eventRows), automationBeforeEventSchema]).describe('Trigger event delivered to an automation.');
export const automationEventInputSchema = z.preprocess(
  // An agent hands back the event it read, whose times it was given in the workspace's time zone.
  value => value && typeof value === 'object' && !Array.isArray(value) ? { ...zonedTimes(value, 'UTC') as object, manual: true } : value,
  z.union([eventUnion([...taskEventRows, automationEvents.reply, automationEvents.schedule, { event: signalEventSchema(signalItemInput) }]), automationBeforeEventSchema])
    .describe('Hand-supplied trigger event input.'),
);
export type ProgramAutomationEvent = z.infer<typeof automationEventSchema>;
export type ProgramAutomationOn = z.infer<typeof automationOnSchema>;
export type ProgramTrigger = z.infer<typeof trigger> | z.infer<typeof beforeTrigger>;
export type AutomationEventKind = keyof typeof automationEvents | BeforeKind;
export const automationEventKindSchema = z.enum([...new Set([...Object.keys(automationEvents), ...Object.keys(automationBefore)])] as [AutomationEventKind, ...AutomationEventKind[]])
  .describe('Trigger event kind identifier.');
/** Whether the event carries a value the automation returns, rather than something that already happened. */
export const isBeforeEvent = (event: ProgramAutomationEvent): event is ProgramBeforeEvent => 'value' in event;
type EventDefinitionRow = (typeof automationEvents)[keyof typeof automationEvents] | (typeof automationBefore)[BeforeKind];
/** The task the event is about; null for a schedule, a signal, or the coordinator chat. */
export const automationEventTaskId = (event: ProgramAutomationEvent): string | null => 'task' in event ? event.task?.id ?? null : null;
export const automationTriggerKind = (trigger: ProgramTrigger): AutomationEventKind => 'before' in trigger ? trigger.before : trigger.event;
const triggerRow = (trigger: ProgramTrigger): EventDefinitionRow =>
  'before' in trigger ? automationBefore[trigger.before] : automationEvents[trigger.event];
export const automationEventRow = (event: ProgramAutomationEvent): EventDefinitionRow =>
  isBeforeEvent(event) ? automationBefore[event.kind] : automationEvents[event.kind];
/** The events of `config.on` in the order written, whether it holds one or a list. */
export const automationTriggers = (on: ProgramAutomationOn): readonly ProgramTrigger[] => [on].flat() as ProgramTrigger[];
/** Issues with the paths and messages of the union branch the input came closest to, for unions without a message of their own. */
export const closestIssues = (issues: readonly z.core.$ZodIssue[]): z.core.$ZodIssue[] => issues.flatMap(issue => {
  if (issue.code !== 'invalid_union' || !issue.errors.length || issue.message !== 'Invalid input') return [issue];
  const depth = (branch: readonly z.core.$ZodIssue[]) => Math.max(...branch.map(({ path }) => path.length));
  const closest = issue.errors.reduce((best, branch) => depth(branch) > depth(best) ? branch : best);
  return closestIssues(closest).map(inner => ({ ...inner, path: [...issue.path, ...inner.path] }));
});
/** How the events of `config.on` arrive. A list holds task events only, so its first entry speaks for all. */
export const automationOnEvent = (on: ProgramAutomationOn) => triggerRow(automationTriggers(on)[0]!);
/** Whether the automation returns the values it receives (config.on.before). */
export const automationRunsBefore = (on: ProgramAutomationOn): boolean => 'before' in automationTriggers(on)[0]!;
export const automationTriggerExample = (trigger: { event: AutomationEventKind; before: boolean; where: unknown }, at: string): object =>
  (trigger.before ? automationBefore[trigger.event as BeforeKind] : automationEvents[trigger.event as keyof typeof automationEvents]).example(at, trigger.where as never);
export const automationEventReferenceSchema = eventBase.pick({ ref: true, manual: true }).extend({
  kind: automationEventKindSchema,
  action: z.string().nullable().describe('What happened (for example, "asked" for a question), or null for a schedule or signal.'),
}).describe('Compact reference to the trigger event that started a run; retained full event data is returned separately as the outer event field of the run view.');

/** Whether this one event and its filters take the event. Skills are read from run records, so the server checks them. */
export function automationTriggerMatches(trigger: ProgramTrigger, event: ProgramAutomationEvent, evidence?: MatchEvidence): boolean {
  // The shared discriminator ties each event's shape to that row's where filter.
  return triggerRow(trigger) === automationEventRow(event) && triggerRow(trigger).matches(trigger.where as never, event as never, evidence);
}

/** Whether `config.on` names this event, so that a program receives only what its event type declares. */
export const automationOnDeclares = (on: ProgramAutomationOn, event: ProgramAutomationEvent): boolean => automationTriggers(on).some(trigger =>
  triggerRow(trigger) === automationEventRow(event) && (!('action' in event) || anyOf((trigger.where as EventFilters | undefined)?.action, event.action)));

export function automationEventDisplay(event: ProgramAutomationEvent): EventDisplay {
  return automationEventRow(event).display(event as never);
}

export function automationWrittenEvent(kind: AutomationEventKind, at: string, value: unknown) {
  const { written } = automationEvents[kind as keyof typeof automationEvents] as EventDefinition<z.ZodType, z.core.$ZodTypeDiscriminable> ?? {};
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
const AUTOMATION_EVENT_PER_DAY = 200, AUTOMATION_BEFORE_PER_DAY = 5000;
/** How long a value waits for one automation unless its config says otherwise. */
export const AUTOMATION_VALUE_SECONDS = 30;
const automationLimitsSchema = namedSchema('AutomationLimits', z.strictObject({
  perDay: z.number().int().min(1).max(AUTOMATION_BEFORE_PER_DAY)
    .describe(`Maximum live runs per day in the automation timezone (1 to ${AUTOMATION_EVENT_PER_DAY}, or to ${AUTOMATION_BEFORE_PER_DAY} with on.before).`),
  cooldownMinutes: z.number().int().min(0).max(1440).optional()
    .describe('Minimum minutes between live runs (0 to 1440; defaults to 0; not with on.before).'),
  waitForPrevious: z.boolean().optional()
    .describe('Whether to skip a run while a task requested by the last live run that requested any is not over: held, in todo, doing, or error, or with its owner still working (defaults to true; tasks awaiting review do not block; signals wait instead; not with on.before).'),
  valueWithinSeconds: z.number().int().min(1).max(300).optional()
    .describe(`With on.before, how many seconds run() may take to return the value, waiting for a free slot or an AI included (1 to 300; defaults to ${AUTOMATION_VALUE_SECONDS}). Past it, the value goes on without this automation.`),
  until: z.iso.date().optional()
    .describe('Inclusive stop date in YYYY-MM-DD evaluated in the automation timezone (defaults to no end date).'),
  timeoutMinutes: z.number().int().min(1).max(AUTOMATION_MAX_PHASE_MINUTES).optional()
    .describe('Maximum minutes allowed for run() and the work it leaves going on (1 to 60; defaults to 10; condition() always has 60 seconds).'),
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
/** Whether automated events start the automation, for any event or for one. Such an automation could keep starting itself. */
export const automationIncludesAutomated = (on: ProgramAutomationOn, event?: AutomationEventKind): boolean =>
  automationTriggers(on).some(trigger => (event === undefined || automationTriggerKind(trigger) === event) && !!(trigger.where as EventFilters | undefined)?.includeAutomated);
export const automationConfigSchema = z.strictObject({
  on: automationOnSchema.describe('Trigger event and filter conditions.'),
  timezone: text(128).optional()
    .describe('IANA timezone for cron, limits.until, and daily counts (defaults to the workspace timezone setting, read each time the automation runs).'),
  limits: automationLimitsSchema.describe('Daily run cap, cooldown, timeout, and creation limits.'),
  uses: automationUsesSchema.optional()
    .describe('AI models, HTTP destinations, and coordinator access declared for this automation (defaults to none).'),
}).describe('Top-level configuration exported as config from main.ts.')
  .refine(({ on, limits }) => !(automationIncludesAutomated(on) && (limits.tasksPerRun ?? 0) > 0),
    { path: ['limits', 'tasksPerRun'], message: 'Automations triggered by automated tasks cannot create tasks' })
  .superRefine(({ on, limits }, context) => {
    const refuse = (field: keyof typeof limits, message: string) => context.addIssue({ code: 'custom', path: ['limits', field], message });
    if (automationRunsBefore(on)) {
      for (const field of ['cooldownMinutes', 'waitForPrevious'] as const) if (limits[field] !== undefined)
        refuse(field, `Leave out ${field} with on.before: every value goes through run()`);
    } else {
      if (limits.perDay > AUTOMATION_EVENT_PER_DAY) refuse('perDay', `Use 1 to ${AUTOMATION_EVENT_PER_DAY}. Only on.before allows more`);
      if (limits.valueWithinSeconds !== undefined) refuse('valueWithinSeconds', 'Only on.before returns a value; use timeoutMinutes');
    }
  });
export type AutomationConfig = z.infer<typeof automationConfigSchema>;

export const automationTaskRecordSchema = namedSchema('TaskRecord', z.strictObject({
  at: date.describe('ISO 8601 UTC timestamp when the record was written.'),
  by: eventActor.describe('Who wrote the record.'),
  event: z.enum(['request', 'question', 'report', 'comment', 'task']).describe('What the record is about, in the words of config.on.'),
  action: z.string().describe('What happened (for example, "asked" for a question).'),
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

const sdkSettings = {
  timezone: z.string().refine(value => canonicalTimeZone(value) !== null, 'Expected an IANA timezone')
    .describe('Workspace timezone as an IANA name (for example, Asia/Tokyo): the timezone of the server computer until one is chosen.'),
  language: z.enum(uiLocales).describe('Language of the alpacawork screens.'),
};
const settingsGetOutput = z.strictObject(sdkSettings).describe('Workspace settings returned by settings.get.');
const settingsSetInput = z.strictObject(sdkSettings).partial().describe('Input for settings.set. An omitted setting stays as it is.');
/** The settings the SDK reads and changes, by their key in the personal settings. */
export type SdkSettings = z.infer<typeof settingsGetOutput>;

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
  settingsGet: z.strictObject({}),
  settingsSet: settingsSetInput,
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
  settingsGet: settingsGetOutput,
  settingsSet: z.strictObject({ ...sdkSettings, preview: sdkPreviewFalse })
    .describe('Workspace settings after the change, returned by settings.set.'),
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
  'settings.get': {
    input: z.strictObject({}),
    output: settingsGetOutput,
    phase: 'both', write: false, grant: 'self', record: recordInput,
    description: 'Read the workspace timezone and screen language. Has no input object: its first argument is options (OperationOptions).',
  },
  'settings.set': {
    input: settingsSetInput,
    output: z.strictObject({
      ...sdkSettings,
      preview: z.boolean().describe('True when simulated during preview; false when the settings were saved.'),
    }).describe('Workspace settings after the change, returned by settings.set.'),
    phase: 'run', write: true, grant: 'self', record: recordInput,
    description: 'Change the workspace timezone, the screen language, or both. A new timezone applies to every automation without config.timezone, the workspace and preview daily AI limits, and quiet hours; ' +
      'this run keeps the timezone it started with. Throws "invalid" for an unknown timezone or language.',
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

/** Shown at the end of a summary or a report that was longer than its limit. */
const CUT_MARK = '…';
function cutText(value: string, fits: (text: string) => boolean): string {
  if (fits(value)) return value;
  const characters = [...value];
  let low = 0, high = characters.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(characters.slice(0, middle).join('') + CUT_MARK)) low = middle; else high = middle - 1;
  }
  return characters.slice(0, low).join('') + CUT_MARK;
}
const { summary: resultSummary, report: resultReport } = automationRunResultSchema.shape;
/**
 * What run() returned as the result the run history keeps. Text is a result by itself: one line is the summary, and
 * more lines are a report headed by the first one. Text over a limit is cut with a mark, since the run has already done its work.
 */
export function automationRunResult(returned: unknown): z.ZodSafeParseResult<AutomationRunResult> {
  if (returned === undefined || returned === null) return { success: true, data: {} };
  if (typeof returned !== 'string') return automationRunResultSchema.safeParse(returned);
  const text = returned.trim();
  if (!text) return { success: true, data: {} };
  const summary = cutText(text.split(/\r?\n|\r/, 1)[0]!.trim(), value => resultSummary.safeParse(value).success);
  if (summary === text) return { success: true, data: { summary } };
  return { success: true, data: { summary, report: cutText(text, value => resultReport.safeParse(value).success) } };
}
export type AutomationRunResult = Partial<z.infer<typeof automationRunResultSchema>>;

export const automationDeclarationDocs = {
  AutomationEvent: 'Union of all automation trigger events.',
  AutomationValueEvent: 'Union of all values on their way that an automation can change (config.on.before).',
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
  EventFor: 'Trigger event type narrowed to the events and actions declared in config.on.',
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
        settings: 'Read the workspace settings.',
      },
      run: {
        tasks: 'Task read and write operations.',
        runs: 'Read-only AI run operations.',
        agent: 'Answer-only AI run operations.',
        folder: 'Read and write this automation’s project folder.',
        destinations: 'HTTP destination read and write operations.',
        coordinator: 'Coordinator operations.',
        automation: 'Operations on this automation itself.',
        settings: 'Read and change the workspace settings.',
      },
    },
    conditionFields: {
      abortSignal: 'AbortSignal triggered if the automation is stopped or exceeds the 60-second condition timeout.',
      preview: 'True during a preview run where write operations are simulated; false otherwise.',
    },
    runFields: {
      reject: 'With on.before on a report, a question or a comment an AI writes: return aw.reject(reason) to refuse it and give the AI the reason (up to 300 characters), so that it writes it again. For anything else, returning it fails the run.',
      conditionData: 'JSON value returned as condition().data, or null if condition() was omitted or returned no data.',
      abortSignal: 'AbortSignal triggered if the automation is stopped or exceeds limits.timeoutMinutes.',
      preview: 'True during a preview run where write operations are simulated; false otherwise.',
    },
  },
  ConditionContext: 'Read and folder operations and execution metadata passed as the second argument to condition().',
  RunContext: 'Read/write operations and execution metadata passed as the second argument to run().',
  ConditionHandler: 'Function signature for the optional condition export. Returning a value that does not match ConditionResult fails the run with AlpacaworkError code "invalid".',
  RunReturn: 'What run() may return: nothing, text, or a RunResult. One line of text becomes the summary; more lines become a report headed by the first one, and longer text is cut.',
  Rejection: 'What aw.reject() returns.',
  ReturnFor: 'What run() may return: with on.before, the value that goes on (event.value to leave it as it is); otherwise a RunReturn.',
  RunHandler: 'Function signature for the required run export. The result counts as soon as it returns; work it did not await goes on until limits.timeoutMinutes. Returning an object that does not match the declared type fails the run with AlpacaworkError code "invalid"; with on.before, the value then goes on without this automation.',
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
  waitForPrevious: z.boolean().describe('Whether a run is skipped (a signal waits) while a task requested by the last live run that requested any is not over.'),
  until: z.iso.date().nullable().describe('Inclusive last date for live runs, or null if none.'),
  timeoutMinutes: positive.describe('Maximum minutes allowed for run().'),
  valueWithinSeconds: positive.nullable().describe('How many seconds a value waits for this automation, or null when it runs after its events.'),
  aiCallsPerDay: positive.describe('Maximum live agent.run and coordinator.run calls per day.'),
  tasksPerRun: count.describe('Maximum distinct tasks created or requested per run.'),
  timezone: z.string().describe('IANA timezone used for schedules and daily counts.'),
}).describe('Execution limits of a saved automation version.');
export const automationProgramFactsSchema = z.strictObject({
  when: z.strictObject({
    on: z.array(z.strictObject({
      event: automationEventKindSchema,
      before: z.boolean().describe('Whether run() receives the value on its way and returns what goes on (config.on.before), rather than running after the event.'),
      where: jsonRecord.nullable().describe('Filters the version declares for the event, or null.'),
    }).describe('One event that starts the automation.')).min(1).describe('Events that start the automation, in the order written.'),
    filter: z.string().nullable().describe('First line of the description of condition(), or null.'),
  }),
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
const rejectedValue = z.strictObject({ rejected: z.string().describe('Reason given to aw.reject().') }).describe('The value went back to the AI that wrote it.');
const automationReturnedSchema = z.union([...programValueSchema.options, rejectedValue]).optional()
  .describe('With on.before, the value run() returned, or { rejected } with the reason given to aw.reject(). Left out when it returned none that can go on.');
export const automationProgramOutcomeSchema = z.strictObject({
  state: z.enum(['done', 'skipped', 'stopped', 'failed']).describe('Outcome state of the run or preview.'),
  summary: z.string().nullable().describe('Short summary returned by run(), or null when none was recorded.'),
  report: z.string().nullable().describe('Detailed report text returned by run(), or null when none was recorded.'),
  notify: z.boolean().describe('Whether run() marked its result as urgent.'),
  returned: automationReturnedSchema,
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
  received: programValueSchema.optional().describe('With on.before, the value given to run() as event.value.'),
  intents: z.array(automationPreviewIntentSchema.extend({ request: z.boolean().nullable() })),
  judgments: z.array(automationPreviewOperationSchema.pick({ result: true, usage: true }).extend({ durationMs: count.nullable() })),
  outcome: automationProgramOutcomeSchema.pick({ state: true, summary: true }).extend({
    error: z.strictObject({ code: programErrorCode.nullable(), message: z.string().nullable() }).nullable(),
    returned: automationReturnedSchema,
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
export const automationRunStarterSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('user').describe('Started by the user.') }),
  z.strictObject({
    kind: z.literal('coordinator').describe('Started by the coordinator.'),
    runId: runIdSchema.nullable().describe('Run ID of the coordinator’s reply on the screen, or null in an outside conversation.'),
  }),
  z.strictObject({
    kind: z.literal('ai').describe('Started by an AI working on a task.'),
    runId: runIdSchema.describe('Run ID the AI was working in.'),
    taskId: taskIdSchema.describe('ID of the task the AI was working on.'),
    role: automationAiRoleSchema.describe('Role the AI had on that task.'),
  }),
]).describe('Who started a run by hand.');
export const automationProgramRunSchema = z.strictObject({
  number: positive.describe('Run number within its automation (starting at 1).'),
  version: positive.describe('Run record version; pass this as expectedRunVersion to automations.runs.stop.'),
  digest: digestSchema.describe('Digest of the saved automation version this run executes.'),
  activationRevision: positive.nullable().describe('Activation revision that admitted this run, or null if not activated.'),
  event: automationEventReferenceSchema,
  startedBy: automationRunStarterSchema.nullable().describe('Who started this run by hand (a test run or a run now), or null when its trigger started it.'),
  mode: z.enum(['live','trial']).describe('Run mode: live for a real automatic or manual run; trial for a test run that performs the automation operations for real. A preview simulates writes without saving or sending and is not a run mode.'),
  state: z.enum(['waiting','running','done','skipped','failed','stopped']).describe('Current lifecycle state of this run.'),
  phase: z.enum(['condition','run','background','stopping']).nullable()
    .describe('What the program is doing: condition, run, background (its result is recorded and work it did not await goes on), or stopping. Null when waiting or ended.'),
  at: date.describe('ISO 8601 UTC timestamp when the run was created.'),
  lastAt: date.describe('ISO 8601 UTC timestamp of the latest recorded activity for this run.'),
  startedAt: date.nullable().describe('ISO 8601 UTC timestamp when execution was first claimed, or null if not started.'),
  phaseStartedAt: date.nullable().describe('ISO 8601 UTC timestamp when the current phase started, or null if none.'),
  runStartedAt: date.nullable().describe('ISO 8601 UTC timestamp when the run phase started after the condition passed, or null if it did not.'),
  finishedAt: date.nullable().describe('ISO 8601 UTC timestamp when the result was recorded, or null while waiting or running.'),
  count: positive.describe('Number of occurrences represented by this run; coalesced signals and folded skipped runs increase it.'),
  reasonKind: z.string().nullable().describe('Machine-readable reason code for a skipped, stopped, or failed run, or for background work that did not end by itself after the result was recorded (background_*), or null if none.'),
  reason: z.string().nullable().describe('Human-readable reason recorded for the run outcome, or null if none.'),
  triggerTask: taskIdSchema.nullable().describe('Task whose event started this run, or null when no task did.'),
  recoveredAt: date.nullable().describe('When a later run succeeded after this one failed, or null.'),
  condition: automationConditionResultSchema.omit({ data: true }).nullable()
    .describe('Condition decision recorded for this run, or null when no decision was recorded.'),
  summary: z.string().nullable().describe('Single-line summary returned by run(), or null when none was recorded.'),
  report: z.string().nullable().describe('Detailed report text returned by run(), or null when none was recorded.'),
  returned: automationReturnedSchema,
  passed: automationPassOutcomeSchema.nullable()
    .describe('What became of the value this run was given on its way: changed, unchanged, sent back (rejected), or passed on as it was (declined, skipped, failed). Null for a run that was given none, and once the record of the value is gone.'),
  notify: z.boolean().describe('Whether run() marked its result as urgent; always false for trials.'),
  delivery: automationRunDeliverySchema.nullable()
    .describe('How the result reaches the user: list (in the automations tab), urgent (there, with a notification), task (its task awaiting review tells them), or null when it stays in the run history.'),
  error: automationProgramErrorSchema.nullable().describe('Failure details when the run or its background work failed, or null otherwise.'),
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
export const automationRunSummarySchema = automationProgramRunSchema.omit({ report: true, returned: true, output: true, operations: true })
  .extend(runListExtras).describe('One row of automation run list: a run without its report, operations and output.');
export type AutomationRunSummary = z.infer<typeof automationRunSummarySchema>;
/**
 * What a run came to, as every list of runs reads it: still going (active), something came of it (result: a task, a
 * report, a send, a comment, or a value it changed or sent back), it ended with nothing to show (quiet), or it was skipped, failed or was stopped.
 */
export const automationRunOutcomeSchema = z.enum(['active', 'result', 'quiet', 'skipped', 'failed', 'stopped']);
export type AutomationRunOutcome = z.infer<typeof automationRunOutcomeSchema>;
const receivedSignals = positive.nullable().describe('Number of signals taken in by the runs the row speaks of, or null when no signal started them.');
/** One row of an automation's results: the runs that came to the same thing on a day, or on days in a row. */
export const automationResultRowSchema = z.strictObject({
  automationId: automationIdSchema.describe('ID of the automation that owns the runs.'),
  outcome: automationRunOutcomeSchema,
  run: automationRunSummarySchema.describe('The newest of the runs.'),
  runs: z.array(z.tuple([positive, date])).min(1).describe('Number and time of each run in the row, newest first.'),
  count: positive.describe('Number of times the row stands for, folded skips included.'),
  alike: z.boolean().describe('Whether every run said the very same; otherwise the row speaks of its newest run.'),
  received: receivedSignals,
  followed: z.array(taskIdSchema).describe('Tasks of the run whose state is still its result: no later run asked them for work.'),
  reported: z.string().nullable().describe('Title of what the only task followed asks now or reported at its end, or null.'),
  deliverables: z.array(name).describe('Names of the newest deliverables of the tasks followed.'),
  usualMs: z.number().nonnegative().nullable().describe('How long this automation’s work usually takes, on a row still at work, or null.'),
}).describe('Runs that came to the same result.');
export type AutomationResultRow = z.infer<typeof automationResultRowSchema>;
/** The marks beside an automation's name: how its last runs ended, or its last days with runs when it runs many times a day. */
export const automationRecentSchema = z.strictObject({
  by: z.enum(['run', 'day']).describe('What one mark stands for.'),
  marks: z.array(z.enum(['result', 'quiet', 'failed', 'recovered', 'stopped'])).max(7).describe('Up to 7 marks, oldest first; quiet where nothing came of it.'),
  running: z.boolean().describe('Whether a live run is going.'),
  asked: z.array(taskIdSchema).describe('Tasks not over yet that this automation last asked for work.'),
}).describe('How the latest live runs ended, and what is under way.');
export type AutomationRecent = z.infer<typeof automationRecentSchema>;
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
  effective: automationEditApprovalSchema.describe('Effective edit approval mode at this scope: manual (only a person enables a new version) or auto (saved edits apply automatically while running).'),
  source: automationApprovalSourceSchema,
  inherited: automationInheritedApprovalSchema.nullable().describe('Inherited edit approval mode from ancestor scopes, or null for the global scope.'),
}).describe('Resolved edit approval setting and inheritance details.');
export type AutomationApprovalPolicy = z.infer<typeof automationApprovalPolicySchema>;
export const automationEditStatusSchema = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('applied'),
    by: z.enum(['auto', 'person', 'coordinator', 'ai', 'system'])
      .describe('What enabled the latest version: automatic application on save, a person, the coordinator, an AI working on a task, or the system.'),
  }),
  z.strictObject({
    state: z.literal('awaiting'),
    reason: z.enum(['manual', 'not_running', 'unapplied'])
      .describe('Why the latest edit version is not enabled: a person has to enable it (manual), the automation is off (not_running), or it has yet to be enabled (unapplied).'),
  }),
]).describe('How the latest edit version stands relative to the live version.');
export type AutomationEditStatus = z.infer<typeof automationEditStatusSchema>;
export const automationProgramViewSchema = z.strictObject({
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
  lastEnabled: automationVersionSchema.pick({ digest: true, docs: true }).nullable()
    .describe('Most recently enabled version, also while the automation is off, or null when never enabled.'),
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
  folderProjects: z.array(taskIdSchema)
    .describe('IDs of the projects whose folder holds this automation’s files, at automations/<automation ID>/ in each.'),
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
export const automationDeleteResultSchema = z.strictObject({
  automation: z.strictObject({ id: automationIdSchema.describe('ID of the deleted automation.') }),
}).describe('Result returned by automation/delete.');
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
  id: true, project: true, name: true, hash: true, enabled: true, disabledReason: true,
  awaitingEnable: true, everEnabled: true, needsBeforeEnable: true, nextAt: true, day: true, stats: true, hook: true, pendingSignal: true, attention: true, results: true,
}).extend({
  latest: listedVersion.describe('Summary of the latest saved version.'),
  live: listedVersion.nullable().describe('Summary of the enabled version, or null when not enabled.'),
  lastRun: lastRunSchema.nullable().describe('Latest run summary, or null if the automation has not run.'),
  recent: automationRecentSchema,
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
const runIds = z.string().max(16_384).regex(/^A[1-9]\d{0,8}(,A[1-9]\d{0,8})*$/);
const runCursor = z.string().min(1).max(256).regex(/^[A-Za-z0-9_-]+$/);
export const automationProgramRunCursorSchema = z.tuple([date, positive.max(Number.MAX_SAFE_INTEGER), positive.max(Number.MAX_SAFE_INTEGER)]);
const timezone = z.string().min(1).max(64).refine(value => {
  try { return !!new Intl.DateTimeFormat('en', { timeZone: value }); } catch { return false; }
}, 'Use an IANA timezone');
const localDay = z.iso.date();
export const automationCalendarSchema = z.strictObject({
  entries: z.array(z.strictObject({
    automationId: automationIdSchema, name, at: date,
    until: date.nullable().describe('Time of the last of several runs the entry stands for, or null for one.'), count: positive,
    outcome: z.enum(['scheduled', ...automationRunOutcomeSchema.exclude(['skipped']).options]),
    followed: z.array(taskIdSchema).describe('Tasks of the run whose state is still its result.'),
    run: automationRunSummarySchema.pick({ number: true, state: true, tasks: true, recoveredAt: true, phase: true, passed: true }).nullable().describe('The newest run the entry stands for, or null for a time ahead.'),
    received: receivedSignals,
    text: z.string().nullable(),
  })).describe('Times ahead and runs so far, in time order.'),
  busyDays: z.array(z.strictObject({
    automationId: automationIdSchema, name, day: localDay, count: count.describe('Runs so far that day.'),
    failed: count, unresolved: count.describe('Failures no later run has recovered.'),
  })).describe('Automations that run many times on a day: one row a day, with only what came of it among the entries.'),
});
/** The longest stretch the calendar is read for: a month in whole weeks. */
export const CALENDAR_DAYS = 42;
export const automationProgramInputs = {
  calendar: z.strictObject({ under: project.optional(), automation: automationIdSchema.optional(), start: givenTime, end: givenTime, timezone: timezone.optional(), disabled: z.boolean().optional() }).refine(({ start, end }) => {
    const duration = Date.parse(end) - Date.parse(start);
    // A month in whole weeks, with a possible daylight-saving transition.
    return duration > 0 && duration <= CALENDAR_DAYS * 86_400_000 + 3_600_000;
  }, `Choose a calendar range of up to ${CALENDAR_DAYS} days`),
  results: z.strictObject({ automation: automationIdSchema.optional(), under: project.optional(),
    taskTree: taskIdSchema.optional(), ids: runIds.optional(), timezone: timezone.optional(), show: z.enum(['all', 'result', 'failed']).optional(),
    days: z.coerce.number().int().min(1).max(14).optional(), cursor: givenTime.optional(),
    run: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional() })
    .refine(input => input.run === undefined || input.automation !== undefined && input.cursor === undefined && input.show === undefined, 'Use run with one automation and nothing else'),
  runs: z.strictObject({ automation: automationIdSchema.optional(), task: taskIdSchema.optional(), under: project.optional(),
    taskTree: taskIdSchema.optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
    before: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(), cursor: runCursor.optional() })
    .refine(input => input.before === undefined || input.automation !== undefined && input.cursor === undefined,
      'Use before only with one automation and without a cursor'),
  latestResults: z.strictObject({ under: project.optional(), taskTree: taskIdSchema.optional() }),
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
  tasks: automationRunSummarySchema.shape.tasks,
  newer: positive.nullable().describe('Number of the next run of the automation that the caller can read, or null for the newest.'),
  older: positive.nullable().describe('Number of the run before it that the caller can read, or null for the oldest one kept.'),
  event: automationEventSchema.nullable().describe('Retained full event data when available, or null when the event was not retained; run.event is always the compact reference.'),
}).describe('Result returned by automation/run/get.');
export const automationRunWorkSchema = z.strictObject({
  tasks: z.array(z.strictObject({
    id: taskIdSchema,
    words: z.strictObject({
      as: z.enum(['question', 'result', 'progress']).describe('What the task speaks of: a question it waits on, the result it handed over, or where it stands on the way.'),
      title: z.string(), text: z.string(),
    }).nullable().describe('What the task last said of itself, or null before it said anything.'),
    made: z.array(z.strictObject({ id: deliverableId, name: z.string(), versioned: z.boolean().describe('Whether it has a version to open.') }))
      .describe('Its deliverables, in the order they were declared.'),
  })).describe('The tasks the run made or asked for work.'),
}).describe('Result returned by automation/run/work.');
export const automationProgramRunsViewSchema = z.strictObject({
  runs: z.array(automationRunSummarySchema.extend({ automationId: automationIdSchema.describe('ID of the automation that owns this run.') }))
    .describe('Matching automation runs, newest first.'),
  nextCursor: runCursor.nullable().describe('Opaque cursor for the next page, or null when there are no more runs.'),
}).describe('Result returned by automation/run/list.');
export const automationRunResultsViewSchema = z.strictObject({
  days: z.array(z.strictObject({
    day: localDay.describe('Day in the requested timezone.'),
    from: localDay.describe('The first of the days in a row that share the one row, or the day itself.'),
    rows: z.array(automationResultRowSchema).describe('What the runs came to, the latest first.'),
  })).describe('Days with runs, newest first.'),
  nextCursor: date.nullable().describe('Pass as cursor to read the days before these, or null when there are none.'),
  counts: z.strictObject({ all: count, result: count, failed: count }).nullable().describe('Retained runs of one automation by outcome, or null across automations.'),
}).describe('Result returned by automation/run/results.');
export const automationLatestResultsViewSchema = z.strictObject({
  results: z.array(automationResultRowSchema.extend({ running: z.boolean().describe('Whether a matching run of the automation is going now.') }))
    .describe('One row for each automation with a matching run, the latest result first: its latest run that something came of or that failed with nothing working since, else its latest run.'),
}).describe('Result returned by automation/run/latest.');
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
