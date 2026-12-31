import { checklistStatus, deliverableId, evidenceInput, versionRef } from './deliverables.js';
import { changeReasonInputSchema } from './change-reason.js';
import { z } from 'zod';
import { TRIGGERS } from '@alpacawork/raw/reasons';
import { taskIdSchema } from './fields.js';
import { turnSeatRoleSchema } from './history-turns.js';
import { agentNameSchema, runWorkSummarySchema, taskRunRoleSchema } from './run-contract.js';

const text = z.string().trim().min(1).max(8000);
const line = z.string().trim().min(1).max(500).regex(/^[^\r\n]+$/u);
export const checkIdSchema = z.string().regex(/^K[1-9][0-9]*$/u);
export const checklistIdSchema = z.string().regex(/^C[1-9][0-9]*$/u);
export const checkPathSchema = line.refine(path => path.split('/').every(part =>
  part.length > 0 && part === part.trim() && part !== '.' && part !== '..'), 'Use a slash-separated folder path');
const how = z.enum(['review', 'self', 'test']);
export const checkMethodSchema = z.preprocess(value => {
  if (value === '別のAI' || value === '別の AI') return 'review';
  if (value === '作業したAI' || value === '作業した AI') return 'self';
  if (value === '試験') return 'test';
  return value;
}, how);
const revision = z.number().int().nonnegative();
const version = revision.min(1);
const command = z.string().trim().min(1).max(8000);
const definition = { text: line, pass: text, how: checkMethodSchema, command: command.optional() };
const catalog = { path: checkPathSchema, ...definition, when: line, sourceTasks: z.array(taskIdSchema).min(1).max(50) };
const project = taskIdSchema.optional();
const expectedRevision = revision;
export const checkListScopeSchema = z.enum(['global', 'project']);
export type CheckListScope = z.output<typeof checkListScopeSchema>;
/** Whether a check is registered globally or in a project: its project is null only for the global scope. */
export const checkListScopeOf = (project: string | null): CheckListScope => project === null ? 'global' : 'project';
export const checkListInput = z.strictObject({ project, under: checkPathSchema.optional(), text: line.optional(), scope: checkListScopeSchema.optional() });
export const checkGetInput = z.strictObject({ project, check: checkIdSchema });
export const checkFolderInput = z.strictObject({ project, path: checkPathSchema, when: line, expectedRevision, reason: changeReasonInputSchema });
/**
 * Without a check ID it registers a check, so the whole definition is needed; with one it changes what is given.
 * `source: 'instruction'` says the person's words asked for the new check, so it is not marked as an AI's own (`auto`).
 */
export const checkSetInput = z.strictObject({ project, check: checkIdSchema.optional(),
  ...z.object(catalog).partial().shape, source: z.enum(['instruction']).optional(), expectedRevision, reason: changeReasonInputSchema }).superRefine((value, ctx) => {
  if (value.check === undefined && Object.keys(catalog).some(key => key !== 'command' && value[key as keyof typeof catalog] === undefined))
    ctx.addIssue({ code: 'custom', message: 'Supply --path, --text, --pass, --how, --when and --source-tasks to register a check, or --check to change one' });
  if (value.check !== undefined && value.source !== undefined) ctx.addIssue({ code: 'custom', message: 'Use --source only when registering a check' });
});
export const checkDeleteInput = z.strictObject({ project, check: checkIdSchema, expectedRevision, reason: changeReasonInputSchema });
export const checkUnfollowInput = checkDeleteInput;
export const checkPromoteInput = z.strictObject({ project, expectedRevision, checks: z.array(checkIdSchema).min(1).max(50),
  fit: z.array(z.string().trim().max(550).regex(/^K[1-9][0-9]*@[1-9][0-9]*=\S[^\r\n]*$/u)).min(1).max(50),
  path: checkPathSchema.optional(), text: line, when: line, pass: text, how: checkMethodSchema.optional(),
  source: z.enum(['instruction']).optional(), reason: changeReasonInputSchema,
}).refine(value => value.checks.length >= 2, 'Supply two or more project checks that say the same');
/**
 * Following a global check: `to` starts it, with `check` the project's own check that comes to follow it; `check` alone
 * changes how the project verifies the global check it follows.
 */
export const checkFollowInput = z.strictObject({ project, expectedRevision, check: checkIdSchema.optional(), to: checkIdSchema.optional(),
  howText: line.optional(), how: checkMethodSchema.optional(), command: command.optional(), reason: changeReasonInputSchema,
}).superRefine((value, ctx) => {
  if (value.check === undefined && value.to === undefined) ctx.addIssue({ code: 'custom', message: 'Supply --to, --check or both' });
  if (value.howText === undefined && value.how === undefined && value.command === undefined)
    ctx.addIssue({ code: 'custom', message: 'Supply --how-text, --how or --command' });
  if (value.check !== undefined && value.to !== undefined && (value.howText === undefined || value.how !== undefined || value.command !== undefined))
    ctx.addIssue({ code: 'custom', message: 'A project check comes to follow a global check with --how-text only' });
});
const task = taskIdSchema.optional();
const because = line.optional();
const item = { task, item: checklistIdSchema };
export const checklistGetInput = z.strictObject({ task, item: checklistIdSchema.optional() });
export const checklistAddInput = z.strictObject({ task, checks: z.array(checkIdSchema).min(1).max(50).optional(),
  new: z.boolean().optional(), ...z.object(definition).partial().shape, path: checkPathSchema.optional(),
  source: z.enum(['policy', 'instruction']).optional(), because }).superRefine((value, ctx) => {
  const own = value.new === true;
  if (own ? value.checks || !value.text || !value.pass || !value.how :
    !value.checks || value.text || value.pass || value.how || value.command || value.path) {
    ctx.addIssue({ code: 'custom', message: 'Supply check IDs, or --new with --text, --pass and --how' });
  }
});
export const checklistExcludeInput = z.strictObject({ ...item, reason: line.max(240), trigger: z.enum(TRIGGERS).optional(), because });
export const checklistReopenInput = z.strictObject({ ...item, because });
/** The Run begins checking these items now; the OK or NG it sends for each ends the time. */
export const checklistStartInput = z.strictObject({ task, items: z.array(checklistIdSchema).min(1).max(50) });
const pinned = { version, generation: revision };
export const checklistLinkInput = z.strictObject({ ...item, deliverable: deliverableId, remove: z.boolean().optional() });
export const checklistOkInput = z.strictObject({ ...item, saw: z.array(versionRef).optional(),
  evidence: z.array(evidenceInput).optional(), because, note: text, ...pinned });
export const checklistNgInput = checklistOkInput;
export const testArgvSchema = z.tuple([z.string().min(1).max(8000)], z.string().max(8000));
export const trialSchema = z.strictObject({
  id: z.uuid(), startedAt: z.iso.datetime({ offset: true }), endedAt: z.iso.datetime({ offset: true }),
  argv: testArgvSchema, commit: z.string().regex(/^[a-f0-9]{40,64}$/u).nullable(),
  dirty: z.boolean().nullable(), outputChars: revision,
}).refine(trial => Date.parse(trial.startedAt) <= Date.parse(trial.endedAt), 'The execution ends after it starts');
export const checklistTestInput = z.strictObject({ ...item, ...pinned, exitCode: revision.max(255), because, note: text.optional(), trial: trialSchema });

const storedDefinition = { text: z.string(), pass: z.string(), how, command: z.string().optional() };
const catalogScope = taskIdSchema.nullable();
const globalCheck = z.strictObject({ check: checkIdSchema, revision: version });
/** `auto`: an AI registered it on its own judgment, not because the person's words asked for it. */
const catalogSummary = z.strictObject({ id: checkIdSchema, project: catalogScope, path: checkPathSchema, text: line, when: line,
  global: globalCheck.optional(), howText: line.optional(), pass: text.optional(), auto: z.literal(true).optional() });
const catalogFolder = z.strictObject({ path: checkPathSchema, when: line, project: catalogScope, count: revision });
export const checkListResultSchema = z.strictObject({
  projects: z.array(z.strictObject({ project: catalogScope, revision })), folders: z.array(catalogFolder),
  checks: z.array(catalogSummary), splitSuggested: z.boolean(),
});
export const catalogCheckSchema = catalogSummary.extend({ ...storedDefinition,
  sourceTasks: z.array(taskIdSchema), revision: version, catalogRevision: version });
const confirmation = z.strictObject({ text: line, when: line, pass: text });
/** A link to a global check, or a change with the wording it replaced. */
const catalogHistory = z.union([z.strictObject({ kind: z.enum(['promoted', 'followed', 'overridden', 'unfollowed']),
  revision: version, at: z.iso.datetime({ offset: true }), global: checkIdSchema,
  original: confirmation.optional(), promoted: confirmation.optional() }),
z.strictObject({ kind: z.literal('changed'), revision: version, at: z.iso.datetime({ offset: true }),
  previous: z.strictObject({ path: z.string(), ...confirmation.shape, ...storedDefinition }) })]);
export const checkGetResultSchema = z.strictObject({ check: catalogCheckSchema, history: z.array(catalogHistory).optional(),
  // The row shown in the project list when a more specific registration supersedes the requested one.
  replacement: catalogSummary.pick({ id: true, path: true }).optional() });
const catalogSuggestion = catalogSummary.extend({ revision: version, pass: text, how });
const promotionCandidate = z.strictObject({ id: checkIdSchema, project: taskIdSchema, projectName: z.string(),
  text: line, when: line, pass: text, how, revision: version });
export const checkWriteResultSchema = z.strictObject({
  project: catalogScope, revision: version, entry: z.string(), checks: z.array(catalogSummary).optional(),
  similar: z.array(catalogSuggestion).optional(), promotionCandidates: z.array(promotionCandidate).optional(),
});
export const checklistDefinitionSchema = z.strictObject({ ...storedDefinition, howText: line.optional(),
  path: checkPathSchema.nullable(), source: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('catalog'), check: checkIdSchema, project: catalogScope,
      revision: version, catalogRevision: version, global: globalCheck.optional(),
      authority: z.strictObject({ kind: z.enum(['policy', 'instruction']), id: z.string() }).optional() }),
    z.strictObject({ kind: z.enum(['policy', 'instruction']), id: z.string() }),
    z.strictObject({ kind: z.literal('none') }),
    z.strictObject({ kind: z.literal('migration'), original: z.string() }),
  ]),
});
export const checklistPinSchema = z.strictObject(pinned);
export const checklistItemSchema = checklistDefinitionSchema.extend({ id: checklistIdSchema, ...pinned, status: checklistStatus, reason: text.optional() });
const event = { seq: version, item: version, at: z.iso.datetime({ offset: true }), run: z.string().nullable(), because: z.string().nullable() };
/** An event as stored, with `extra` beside it where a reader adds what it made of the event. */
const eventSchema = <Extra extends z.ZodRawShape>(extra: Extra) => z.discriminatedUnion('kind', [
  z.strictObject({ ...event, ...extra, kind: z.literal('added'), detail: checklistDefinitionSchema }),
  z.strictObject({ ...event, ...extra, kind: z.literal('excluded'), detail: checklistPinSchema.extend({ reason: text, trigger: z.enum(TRIGGERS) }) }),
  z.strictObject({ ...event, ...extra, kind: z.literal('reopened'), detail: checklistPinSchema }),
  z.strictObject({ ...event, ...extra, kind: z.enum(['ok', 'ng']), detail: checklistPinSchema.extend({
    receivedVersion: version, receivedGeneration: revision, how,
    via: z.enum(['ok', 'ng', 'result', 'test', 'api', 'migration']), note: text.optional(),
    exitCode: revision.max(255).optional(), trial: trialSchema.optional(),
    /** When this check began, fixed as its result was recorded; absent when nothing recorded it. */
    startedAt: z.iso.datetime({ offset: true }).optional(),
  }) }),
]);
export const checklistEventSchema = eventSchema({});
export type CheckMethod = z.infer<typeof how>;
export type CatalogCheck = z.output<typeof catalogCheckSchema>;
export type ChecklistDefinition = z.output<typeof checklistDefinitionSchema>;
export type CheckStatus = z.output<typeof checklistStatus>;
export type CheckPin = z.output<typeof checklistPinSchema>;
export type ChecklistItem = z.output<typeof checklistItemSchema>;
export type ChecklistSummary = z.output<typeof checklistSummarySchema>;
export const checklistSummarySchema = z.strictObject({ unchecked: revision, ok: revision, ng: revision, excluded: revision });
export const checklistId = (number: number) => 'C' + number;
export const checklistNumber = (id: string) => Number(id.slice(1));

export const checklistSubmissionSchema = z.strictObject({
  tasks: z.array(z.strictObject({ task: taskIdSchema, through: revision })), summary: checklistSummarySchema,
});

export const checklistWarningSchema = z.strictObject({
  kind: z.literal('newer_version_after_ng'),
  deliverable: deliverableId,
  version,
  message: z.string().min(1),
});
export type ChecklistWarning = z.output<typeof checklistWarningSchema>;
export const checklistDetailSchema = z.strictObject({ task: taskIdSchema, item: checklistItemSchema,
  deliverables: z.array(deliverableId), verdictVersions: z.array(z.strictObject({ seq: version, role: z.enum(['subject', 'evidence']), version: versionRef })),
  events: z.array(checklistEventSchema), review: checklistPinSchema.nullable(),
  warnings: z.array(checklistWarningSchema).optional() });
const group = z.strictObject({ path: z.string().nullable(), summary: checklistSummarySchema, items: z.array(checklistItemSchema) });
export const checklistListSchema = z.strictObject({ task: taskIdSchema, summary: checklistSummarySchema, groups: z.array(group),
  similar: z.array(z.strictObject({ task: taskIdSchema, item: checklistIdSchema, text: z.string() })).optional(),
  similarChecks: z.array(catalogSuggestion).optional() });
export const checklistAddResultSchema = checklistListSchema.extend({
  alreadyAdded: z.array(z.strictObject({ check: checkIdSchema, item: checklistIdSchema })).optional(),
});
export const checklistStartResultSchema = z.strictObject({ task: taskIdSchema, items: z.array(checklistIdSchema),
  startedAt: z.iso.datetime({ offset: true }) });
export const checklistReadResultSchema = z.union([checklistDetailSchema, checklistListSchema]);
/**
 * The screen's checklist of a Task: each item with every event sent to it, why one did not count (sent after the item
 * was set aside, or for an earlier round of it; it stays only as history), and how many counted NGs it has; and who
 * sent each, by its Run. `tookMs`: how long a counted OK or NG took to reach, absent when its start was not recorded.
 */
export const checklistVerdictVersionRefSchema = z.strictObject({
  role: z.enum(['subject', 'evidence']),
  deliverable: deliverableId,
  number: version,
  version: versionRef,
  name: z.string(),
});
export type ChecklistVerdictVersionRef = z.output<typeof checklistVerdictVersionRefSchema>;
export const taskChecklistViewSchema = z.strictObject({ summary: checklistSummarySchema, groups: z.array(z.strictObject({
  path: z.string().nullable(), summary: checklistSummarySchema,
  items: z.array(checklistItemSchema.extend({ ngs: revision,
    /** The Run checking the item now; absent while nobody is. */
    checking: z.string().optional(),
    events: z.array(eventSchema({ uncounted: z.enum(['excluded', 'earlier']).nullable(), tookMs: revision.optional() })) })),
})), senders: z.record(z.string(), z.strictObject({ role: taskRunRoleSchema, agent: agentNameSchema,
  modelId: z.string().min(1).nullable(), effort: z.string().min(1).nullable() })),
  verdictVersions: z.record(z.string(), z.array(checklistVerdictVersionRefSchema)).optional() });
export type TaskChecklistView = z.output<typeof taskChecklistViewSchema>;
export const checklistPreviewSchema = z.strictObject({ summary: checklistSummarySchema, items: z.array(checklistItemSchema) });

export const taskChecklistTimelineInput = z.strictObject({ task: taskIdSchema, item: checklistIdSchema });

/** Who acted in a checklist item's timeline, recorded from its Run, placement, or user/parent record. */
export const checklistTimelineActorSchema = z.strictObject({
  role: turnSeatRoleSchema,
  task: taskIdSchema.nullable().optional(),
  agent: agentNameSchema.nullable().optional(),
  modelId: z.string().min(1).nullable().optional(),
  effort: z.string().min(1).nullable().optional(),
});
export type ChecklistTimelineActor = z.output<typeof checklistTimelineActorSchema>;

export const checklistRunContextSchema = runWorkSummarySchema.extend({
  role: taskRunRoleSchema,
  resumes: z.string().min(1).nullable(),
});
export type ChecklistRunContext = z.output<typeof checklistRunContextSchema>;

const turnTextRefSchema = z.strictObject({ task: taskIdSchema, turn: z.string().min(1), job: z.string().min(1) });
const timelineTime = z.iso.datetime({ offset: true });

export const checklistTimelineEntrySchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('run_start'),
    id: z.string().min(1),
    at: timelineTime,
    run: z.string().min(1),
    actor: checklistTimelineActorSchema,
  }),
  z.strictObject({
    kind: z.literal('conversation'),
    id: z.string().min(1),
    at: timelineTime,
    run: z.string().min(1),
    actor: checklistTimelineActorSchema,
    change: z.enum(['new', 'compacted']),
    because: z.string().min(1).nullable().optional(),
    beforeTokens: z.number().int().nonnegative().nullable().optional(),
    afterTokens: z.number().int().nonnegative().nullable().optional(),
  }),
  z.strictObject({
    kind: z.literal('skill_read'),
    id: z.string().min(1),
    at: timelineTime,
    run: z.string().min(1),
    actor: checklistTimelineActorSchema,
    skills: z.array(z.string().min(1)).min(1),
    endedAt: timelineTime.nullable(),
    timeSource: z.enum(['reported', 'observed', 'transcript']),
    state: z.enum(['done', 'failed', 'running', 'unknown']),
  }),
  z.strictObject({
    kind: z.literal('instruction'),
    sourceId: z.string().optional(),
    id: z.string().min(1),
    at: timelineTime,
    relation: z.enum(['run_request', 'member_request', 'parent_request', 'answer']),
    run: z.string().min(1).nullable(),
    from: checklistTimelineActorSchema,
    to: checklistTimelineActorSchema.nullable().optional(),
    userQuote: z.string().optional(),
    preview: z.string(),
    body: z.string().nullable(),
    more: z.boolean(),
    turnRef: turnTextRefSchema.nullable(),
  }),
]);
export type ChecklistTimelineEntry = z.output<typeof checklistTimelineEntrySchema>;

/** On-demand recorded context around one checklist item: related Runs, run-wide tallies, timed skill reads, conversation boundaries, and linked instructions. */
export const taskChecklistTimelineSchema = z.strictObject({
  task: taskIdSchema,
  item: checklistIdSchema,
  runs: z.record(z.string(), checklistRunContextSchema),
  entries: z.array(checklistTimelineEntrySchema),
});
export type TaskChecklistTimeline = z.output<typeof taskChecklistTimelineSchema>;
