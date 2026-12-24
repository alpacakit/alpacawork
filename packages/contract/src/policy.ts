/**
 * The policy agents follow: free text the user writes, one global for the workspace and one per project. A launch
 * carries the global one and those of the Task's projects from the root down, and where two conflict the nearest wins.
 */
import { z } from 'zod';
import { changeReasonInputSchema } from './change-reason.js';
import { projectIdSchema } from './fields.js';

/** How a scope is named where null cannot stand: a record's key, the change history's target. */
export const GLOBAL_POLICY = 'global';
export const policyKey = (project: string | null) => project ?? GLOBAL_POLICY;

/** Each save advances its scope's revision by one; 0 names a scope whose policy was never written. */
const policyRevision = z.number().int().nonnegative();
const scope = projectIdSchema.nullable().describe('Project whose own policy this is, or null for the global policy.');
const savedAt = z.string().nullable().describe('When this revision was saved; null at revision 0.');

export const policySchema = z.strictObject({
  project: scope,
  revision: policyRevision.describe('Revision of the text; pass the latest one back when saving.'),
  text: z.string().describe('The policy as written; empty when there is none.'),
  savedAt,
});
export type Policy = z.infer<typeof policySchema>;

export const policyListSchema = z.strictObject({
  policies: z.array(z.strictObject({
    project: scope,
    title: z.string().nullable().describe('The project\'s title; null for the global policy.'),
    revision: policyRevision,
    characters: z.number().int().nonnegative().optional().describe('Length of the text, 0 when there is none; without --texts.'),
    savedAt,
    text: z.string().optional().describe('The policy as written, with --texts.'),
  })).describe('The global policy, then each project\'s own; with --project, from the root down to that project.'),
});
export type PolicyList = z.infer<typeof policyListSchema>;

export const policyListInput = z.strictObject({ project: projectIdSchema.optional(), texts: z.boolean().optional() });
export const policyGetInput = z.strictObject({ project: projectIdSchema.optional(), revision: policyRevision.positive().optional() });
export const policySetInput = z.strictObject({
  project: projectIdSchema.optional(), text: z.string(), expectedRevision: policyRevision, reason: changeReasonInputSchema,
});
