import { z } from 'zod';
import { automationIdSchema, automationOriginSchema } from '@alpacawork/raw/automation';
import { projectIdSchema, taskIdSchema } from './fields.js';
import { modelRuleKeySchema } from './model-rules.js';
import { changeReasonInputSchema, historyReasonSchema } from './change-reason.js';
import { validTimeZone } from './personal-settings.js';

export const changeHistoryKindSchema = z.enum(['check', 'automation', 'automation-approval', 'policy', 'model-rule', 'skill', 'file', 'git']);
export type ChangeHistoryKind = z.infer<typeof changeHistoryKindSchema>;

const sequence = z.number().int().positive();

/** The rows that follow files as they change: the same row is rewritten through the day. */
export const FILE_CHANGE_KINDS = ['skill', 'file'] as const satisfies readonly ChangeHistoryKind[];
/** How long after its last change a row still counts as being changed. */
export const CHANGING_MS = 5 * 60_000;

export const historyTargetSchema = z.object({
  kind: changeHistoryKindSchema,
  id: z.string().min(1),
});

/** What a read is about: one item's changes, or those made for a set of tasks. */
const historyScopeShape = {
  kind: changeHistoryKindSchema.optional(),
  target: z.string().min(1).max(300).optional(),
  /** Changes made for this task or for any task below it. */
  taskTree: taskIdSchema.optional(),
  /** Changes made for a task this automation created, or for any task below one. */
  madeBy: automationIdSchema.optional(),
  /** Narrows `madeBy` to the tasks one of its runs created. */
  madeByRun: z.number().int().positive().optional(),
};

const historyScopeSchema = z.object(historyScopeShape);
export type ChangeHistoryScope = z.input<typeof historyScopeSchema>;
export const CHANGE_HISTORY_SCOPE_KEYS = historyScopeSchema.keyof().options;

const runNamesItsAutomation = (input: { madeBy?: string; madeByRun?: number }) =>
  input.madeByRun === undefined || input.madeBy !== undefined;
const RUN_WITHOUT_AUTOMATION = { path: ['madeByRun'], message: 'A run is named with its automation' };

/** An entry's place in the timeline, `at:seq`: a row can move between two reads, so its place is named and not the row. */
const changeCursorSchema = z.string().regex(/^\d+:\d+$/);
export const changeCursor = ({ at, seq }: { at: number; seq: number }) => `${at}:${seq}`;

const listScopeShape = {
  project: projectIdSchema.optional(),
  ...historyScopeShape,
  /** What one group shows. */
  group: sequence.optional(),
};

export const historyListInputSchema = z.strictObject({
  ...listScopeShape,
  q: z.string().trim().max(200).optional(),
  from: z.number().int().optional(),
  to: z.number().int().optional(),
  /** Where the page before this one ended. */
  before: changeCursorSchema.optional(),
  limit: z.number().int().min(1).max(100).default(50),
}).refine(input => input.from === undefined || input.to === undefined || input.from < input.to,
  { path: ['to'], message: 'The end must follow the start' })
  .refine(runNamesItsAutomation, RUN_WITHOUT_AUTOMATION);

export const historySummaryInputSchema = z.strictObject({
  project: projectIdSchema.optional(),
  ...historyScopeShape,
  /** The reader's: the day a line belongs to is theirs. */
  timeZone: z.string().refine(validTimeZone, 'Expected an IANA time zone'),
}).refine(runNamesItsAutomation, RUN_WITHOUT_AUTOMATION);

/** A Git entry's target is a commit's SHA or a pull request's address. */
export const isCommitRef = (targetId: string) => /^[a-f0-9]{7,64}$/i.test(targetId);
/** The same for one commit recorded once whole and once, by a Run that knew no more, in short. */
export const gitTargetKey = (targetId: string) => isCommitRef(targetId) ? targetId.slice(0, 7) : targetId;
/**
 * Which line of the list a Git entry belongs to within one day: its task's work makes one; without a task, so does what
 * was done in one work copy; any other reference makes its own.
 */
export const gitLineKey = (entry: { task: string | null; workCopy: string | null; targetId: string }) =>
  entry.task ?? entry.workCopy ?? gitTargetKey(entry.targetId);

/** The values a change can hold. */
const historyValueLabelSchema = z.enum(['text', 'path', 'when', 'pass', 'how', 'command', 'howText',
  'name', 'trigger', 'condition', 'limits', 'ai', 'destinations', 'coordinator', 'code', 'savedVersion', 'liveVersion', 'editApproval', 'policy', 'modelOrder', 'modelRow', 'modelState', 'modelExpiry', 'modelTrial', 'modelReturnVersion']);

/**
 * Given to an entry the reader has yet to open, anew each time it changes and always above those given before: reading
 * the mark reads the entry as it stood then. Null where there is nothing to read.
 */
const unreadMarkSchema = sequence;

const historyMakerShape = {
  actor: z.string().nullable(),
  task: z.string().nullable(),
  /** The task's present title, which names a Git reference on the screen. */
  taskTitle: z.string().nullable(),
  /** The automation that made the task, or else the nearest task above it that one made. */
  madeBy: automationOriginSchema.nullable(),
};
/** Who or what made a change. */
export const historyMakerSchema = z.object(historyMakerShape);
export type HistoryMaker = z.infer<typeof historyMakerSchema>;

export const historyEntrySchema = z.object({
  seq: sequence,
  at: z.number().int(),
  target: historyTargetSchema,
  project: z.string().nullable(),
  title: z.string(),
  action: z.enum(['created', 'updated', 'removed', 'restored', 'activated', 'deactivated', 'referenced', 'committed', 'merged', 'uncommitted']),
  /** Who made it; for a row that follows files, who changed them last. */
  ...historyMakerShape,
  /** For a row that follows files: all who changed them that day, each once, by when they first did. Empty for others. */
  writers: z.array(historyMakerSchema),
  minor: z.boolean(),
  unread: unreadMarkSchema.nullable(),
  /** For a check or a folder of checks: the top folder it is in. */
  check: z.object({ folder: z.string().nullable() }).nullable(),
  /** The work copy a commit, or what is not committed yet, was found in. */
  workCopy: z.string().nullable(),
  /** How many of its files the read is about; null where the row is not about files. */
  files: z.number().int().nonnegative().nullable(),
  /** The names of the first of them; empty where the row is itself a file. */
  fileNames: z.array(z.string()),
  /** Why it was made: the code of alpacawork's own reason, or in a group's list the start of any other. Null elsewhere, and where none is recorded or may be read. */
  reason: z.object({ source: z.enum(['user', 'system']), text: z.string() }).nullable(),
});

export const historyListSchema = z.object({
  entries: z.array(historyEntrySchema),
  nextBefore: z.string().nullable(),
  /** The newest unread mark there was; null where nothing was unread. */
  through: unreadMarkSchema.nullable(),
});

/** Whether a list still holds something unread from before `to`. */
export const historyUnreadInputSchema = z.strictObject({ ...listScopeShape, to: z.number().int() });
export type HistoryUnreadInput = z.infer<typeof historyUnreadInputSchema>;
export const historyUnreadSchema = z.object({ unread: z.boolean() });

/** An unread mark and the entry it stood on. */
const readMarkSchema = z.strictObject({ seq: sequence, mark: unreadMarkSchema });
/**
 * What the reader has read: the marks of what they opened, or all a list holds up to the newest there was when it was
 * read. `unread` puts back the marks such a read took away.
 */
export const historyReadInputSchema = z.union([
  z.strictObject({ marks: z.array(unreadMarkSchema).min(1) }),
  z.strictObject({ list: z.strictObject(listScopeShape), through: unreadMarkSchema }),
  z.strictObject({ unread: z.array(readMarkSchema).min(1) }),
]);
export type HistoryReadInput = z.infer<typeof historyReadInputSchema>;
/** The marks a read took away, which put back leave the changes unread as they were. */
export const historyReadSchema = z.object({ read: z.array(readMarkSchema) });
export type HistoryRead = z.infer<typeof historyReadSchema>;

/** What the files of one row held: before the change and after it. */
export const historyFilesSchema = z.object({
  files: z.array(z.object({
    path: z.string(),
    /** The path as the place it is in names it. */
    name: z.string(),
    before: z.string().nullable(),
    after: z.string().nullable(),
    /** Why the text is left out: too large or not text, or a file that holds secrets. */
    withheld: z.enum(['size', 'secret']).optional(),
  })),
  /** Files past the most one read gives. */
  more: z.number().int().nonnegative(),
  /** Files the rules of the history leave out (change-exclusions). */
  excluded: z.number().int().nonnegative(),
  /** Who changed them and when, oldest first; empty where the row itself says so. */
  times: z.array(z.object({ at: z.number().int(), actor: z.string().nullable(), task: z.string().nullable() })),
  /** The row's mark when they were read. */
  unread: unreadMarkSchema.nullable(),
});
export type HistoryFiles = z.infer<typeof historyFilesSchema>;

/** How much a scope holds, for a way into its list. */
export const historySummarySchema = z.object({
  /** As many as the scope's list has lines: a task's Git work of a day is one. */
  lines: z.number().int().nonnegative(),
  /** How many of those lines are not Git work. */
  settings: z.number().int().nonnegative(),
  /** How many pull requests and commits it holds, each once. */
  git: z.number().int().nonnegative(),
  /** The newest that are not Git work. */
  latest: z.array(historyEntrySchema),
});

export const historyValueSchema = z.object({
  label: historyValueLabelSchema,
  before: z.string().nullable(),
  after: z.string().nullable(),
  beforeSavedAt: z.iso.datetime().optional(),
  afterSavedAt: z.iso.datetime().optional(),
});

/** A Git entry's target ID is the commit's SHA or the pull request's address. */
export const historyGitSchema = z.object({
  type: z.enum(['commit', 'pr']),
  url: z.url({ protocol: /^https?$/ }).nullable(),
  status: z.enum(['merged', 'open', 'closed', 'unknown']),
  deliverable: z.string().optional(),
  version: z.number().int().positive().optional(),
  part: z.string().optional(),
  branch: z.string().optional(),
});

/** Whether a planned restore can put a setting back, or what stands in its way. */
export const historyRestoreStateSchema = z.enum(['ready', 'changed-later', 'builtin-automation', 'live-automation', 'live-version',
  'project-gone', 'catalog-conflict']);

/** The same for one change alone, which can also be of a kind never restored here, or leave nothing to put back. */
export const historyUndoStateSchema = z.enum([...historyRestoreStateSchema.options, 'files', 'folder', 'settings', 'unchanged']);

export const historyDetailSchema = z.object({
  entry: historyEntrySchema,
  changes: z.array(historyValueSchema),
  /** Left out for Git work, which is not undone here. */
  undo: historyUndoStateSchema.optional(),
  /** How many settings changed after this can be put back to it. Left out where none changed, and for files. */
  laterRestorable: z.number().int().nonnegative().optional(),
  /** What has been deleted since: the project it was made in, with everything in it, or only what it is about. */
  gone: z.enum(['project', 'target']).optional(),
  /** A check an AI added on its own judgment. */
  auto: z.literal(true).optional(),
  affectedProjects: z.array(z.string()).optional(),
  git: historyGitSchema.optional(),
  reason: historyReasonSchema.optional(),
  relatedEntries: z.array(historyEntrySchema).optional(),
  modelKey: modelRuleKeySchema.optional(),
});

export const historyRestoreInputSchema = z.strictObject({
  seq: sequence,
  mode: z.enum(['undo', 'point']),
});

export const historyRestorePlanSchema = z.object({
  request: historyRestoreInputSchema,
  token: z.string().min(1),
  items: z.array(z.object({
    entry: historyEntrySchema,
    changes: z.array(historyValueSchema),
    status: historyRestoreStateSchema,
    expected: sequence,
    affectedProjects: z.array(z.string()).optional(),
    liveVersion: z.string().nullable().optional(),
  })),
  git: z.array(historyEntrySchema),
});

export const historyRestoreApplySchema = historyRestoreInputSchema.extend({
  reason: changeReasonInputSchema,
  token: z.string().min(1).max(200),
  items: z.array(z.strictObject({ seq: sequence, expected: sequence })).min(1)
    .refine(items => new Set(items.map(item => item.seq)).size === items.length, 'Select each change once'),
});

export const historyRestoreResultSchema = z.object({ restored: z.array(sequence) });

export type HistoryListInput = z.infer<typeof historyListInputSchema>;
export type HistoryList = z.infer<typeof historyListSchema>;
export type HistorySummaryInput = z.infer<typeof historySummaryInputSchema>;
export type HistorySummary = z.infer<typeof historySummarySchema>;
export type HistoryEntry = z.infer<typeof historyEntrySchema>;
export type HistoryReason = z.infer<typeof historyReasonSchema>;
export type HistoryDetail = z.infer<typeof historyDetailSchema>;
export type HistoryValue = z.infer<typeof historyValueSchema>;
export type HistoryGit = z.infer<typeof historyGitSchema>;
export type HistoryUndoState = z.infer<typeof historyUndoStateSchema>;
export type HistoryRestoreInput = z.infer<typeof historyRestoreInputSchema>;
export type HistoryRestorePlan = z.infer<typeof historyRestorePlanSchema>;
export type HistoryRestoreApply = z.infer<typeof historyRestoreApplySchema>;
export type HistoryRestoreResult = z.infer<typeof historyRestoreResultSchema>;
