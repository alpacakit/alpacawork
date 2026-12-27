import { z } from 'zod';

export const changeHistoryKindSchema = z.enum(['check', 'automation', 'automation-approval', 'policy', 'model-rule', 'skill', 'file', 'git']);
export type ChangeHistoryKind = z.infer<typeof changeHistoryKindSchema>;

export const sequence = z.number().int().positive();

export const historyTargetSchema = z.object({
  kind: changeHistoryKindSchema,
  id: z.string().min(1),
});

/** The identity and operation shared by a change list entry and a conversation receipt. */
export const changeReferenceSchema = z.object({
  seq: sequence,
  target: historyTargetSchema,
  project: z.string().nullable(),
  action: z.enum(['created', 'updated', 'removed', 'restored', 'activated', 'deactivated', 'referenced', 'committed', 'merged', 'uncommitted']),
});
