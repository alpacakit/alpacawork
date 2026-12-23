import { z } from 'zod';
import { projectIdSchema, taskIdSchema } from './fields.js';
import { modelRuleKeySchema } from './model-rules.js';
import { changeReasonInputSchema, historyReasonSchema } from './change-reason.js';

export const changeHistoryKindSchema = z.enum(['check', 'automation', 'automation-approval', 'project-policy', 'model-rule', 'git']);
export type ChangeHistoryKind = z.infer<typeof changeHistoryKindSchema>;

const sequence = z.number().int().positive();

export const historyTargetSchema = z.object({
  kind: changeHistoryKindSchema,
  id: z.string().min(1),
});

export const historyListInputSchema = z.strictObject({
  project: projectIdSchema.optional(),
  kind: changeHistoryKindSchema.optional(),
  target: z.string().min(1).max(300).optional(),
  /** Changes made for this task or for any task below it. */
  taskTree: taskIdSchema.optional(),
  q: z.string().trim().max(200).optional(),
  from: z.number().int().optional(),
  to: z.number().int().optional(),
  before: sequence.optional(),
  limit: z.number().int().min(1).max(100).default(50),
}).refine(input => input.from === undefined || input.to === undefined || input.from < input.to,
  { path: ['to'], message: 'The end must follow the start' });

export const historyEntrySchema = z.object({
  seq: sequence,
  at: z.number().int(),
  target: historyTargetSchema,
  project: z.string().nullable(),
  title: z.string(),
  action: z.enum(['created', 'updated', 'removed', 'restored', 'activated', 'deactivated', 'referenced', 'committed', 'merged']),
  actor: z.string().nullable(),
  task: z.string().nullable(),
  /** The task's present title, which names a Git reference on the screen. */
  taskTitle: z.string().nullable(),
  minor: z.boolean(),
});

export const historyListSchema = z.object({
  entries: z.array(historyEntrySchema),
  nextBefore: sequence.nullable(),
});

export const historyValueSchema = z.object({
  label: z.enum(['text', 'path', 'when', 'pass', 'how', 'command', 'howText',
    'name', 'trigger', 'condition', 'limits', 'ai', 'destinations', 'coordinator', 'code', 'savedVersion', 'liveVersion', 'editApproval', 'policy', 'modelOrder', 'modelRow', 'modelState', 'modelExpiry', 'modelTrial', 'modelReturnVersion']),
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

export const historyDetailSchema = z.object({
  entry: historyEntrySchema,
  changes: z.array(historyValueSchema),
  canUndo: z.boolean(),
  canRestorePoint: z.boolean(),
  liveVersion: z.string().nullable().optional(),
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
    status: z.enum(['ready', 'changed-later', 'unsupported']),
    selected: z.boolean(),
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
export type HistoryEntry = z.infer<typeof historyEntrySchema>;
export type HistoryReason = z.infer<typeof historyReasonSchema>;
export type HistoryDetail = z.infer<typeof historyDetailSchema>;
export type HistoryValue = z.infer<typeof historyValueSchema>;
export type HistoryGit = z.infer<typeof historyGitSchema>;
export type HistoryRestoreInput = z.infer<typeof historyRestoreInputSchema>;
export type HistoryRestorePlan = z.infer<typeof historyRestorePlanSchema>;
export type HistoryRestoreApply = z.infer<typeof historyRestoreApplySchema>;
export type HistoryRestoreResult = z.infer<typeof historyRestoreResultSchema>;
