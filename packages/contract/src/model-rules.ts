import { z } from 'zod';
import { aiStackPrefixSchema, aiRowSchema, modelOrderPrefixSchema } from './ai-stack.js';
import { selectionSchema } from './agent-settings.js';
import { checkPathSchema } from './checklists.js';
import { projectIdSchema } from './fields.js';

const title = z.string().trim().min(1).max(200).regex(/^[^\r\n]+$/);
const work = title.refine(value => value !== '*', 'Choose a work type or omit it');
const check = z.string().regex(/^C[1-9]\d*$/);
const catalogCheck = z.string().regex(/^K[1-9]\d*$/);
const version = z.number().int().positive();
const activeId = version.nullable();
export const modelRuleRoleSchema = z.enum(['owner', 'make', 'review', 'coordinator']);
export const modelEffortLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;
const modelEffort = z.enum(modelEffortLevels);
const checkTarget = z.strictObject({ kind: z.literal('check'), project: projectIdSchema.nullable(), check: catalogCheck, folder: checkPathSchema });
const folderTarget = z.strictObject({ kind: z.literal('folder'), folder: checkPathSchema });
export const modelRuleTargetSchema = z.discriminatedUnion('kind', [checkTarget, folderTarget]);
export const modelWorkKeySchema = z.strictObject({ role: modelRuleRoleSchema, work: work.nullable(), target: checkTarget.nullable() });
const project = projectIdSchema.nullable();
export const modelRuleKeySchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('policy'), project }),
  z.strictObject({ kind: z.literal('order'), project, role: modelRuleRoleSchema.or(z.literal('*')),
    work: work.nullable(), target: modelRuleTargetSchema.nullable() }),
]).superRefine((key, ctx) => {
  if (key.kind !== 'order') return;
  if (!key.work && key.target) ctx.addIssue({ code: 'custom', message: 'A target requires a work type' });
  if (key.project === null && (key.work !== null || !['*', 'coordinator'].includes(key.role)) ||
      key.project !== null && key.role === 'coordinator')
    ctx.addIssue({ code: 'custom', message: 'Use a workspace root or a project work row' });
});
export const modelExclusionSchema = z.strictObject({
  agent: aiRowSchema.shape.agent.optional(), model: title.optional(), modelNot: z.array(title).min(1).optional(),
  effortBelow: modelEffort.optional(), values: selectionSchema.optional(), allowWork: z.array(work).min(1).optional(),
}).refine(rule => Object.values(rule).some(value => value !== undefined), 'An exclusion needs a condition');
export const modelRuleOrderSchema = z.strictObject({
  prefix: modelOrderPrefixSchema, preferTo: z.array(projectIdSchema).default([]), exclude: z.array(modelExclusionSchema).default([]),
});
export const modelRulePolicySchema = z.strictObject({
  exclude: z.array(modelExclusionSchema).default([]),
  efforts: z.array(z.strictObject({ agent: aiRowSchema.shape.agent, model: title, effort: modelEffort })).default([]),
  works: z.array(work).default([]),
});
const policyCandidate = z.strictObject({ source: projectIdSchema, project: projectIdSchema, key: modelWorkKeySchema, prefix: aiStackPrefixSchema });
export const modelPickShape = {
  work: work.optional(), check: check.optional(), exclude: z.array(modelExclusionSchema).optional(),
  policyCandidates: z.array(policyCandidate).optional(),
};
export const modelPickInputSchema = z.strictObject(modelPickShape);
export const modelRuleStateSchema = z.enum(['normal', 'temporary', 'trial']);
export const modelRuleOriginSchema = z.enum(['user', 'approved', 'automatic']);
const instant = z.iso.datetime({ offset: true });
export const modelRuleTrialSchema = z.strictObject({ reviewer: aiRowSchema });
const ruleVersion = z.strictObject({
  id: version, key: modelRuleKeySchema, version, content: z.union([modelRuleOrderSchema, modelRulePolicySchema]),
  state: modelRuleStateSchema, expiresAt: instant.nullable(), returnVersion: version.nullable(),
  trial: modelRuleTrialSchema.nullable(), origin: modelRuleOriginSchema, reason: title, changeId: z.string().min(1), createdAt: instant,
});
export const modelRuleStampSchema = z.strictObject({ latestVersion: z.number().int().nonnegative(), activeVersion: activeId });
const candidateRejection = z.strictObject({ agent: z.string(), reason: z.string() });
export const modelRuleViewSchema = modelRuleStampSchema.extend({
  key: modelRuleKeySchema, latest: ruleVersion.nullable(), active: ruleVersion.nullable(),
  expiry: z.enum(['active', 'ending', 'expired']).nullable(),
  unavailable: z.array(candidateRejection), reviewTarget: z.boolean(),
});
const activeFlag = z.string().regex(/^(none|[1-9]\d*)$/);
const editStamp = { expectedVersion: z.number().int().nonnegative(), expectedActiveVersion: activeId };
const writeState = { until: instant.optional(), trial: modelRuleTrialSchema.optional(), replaceTemporary: z.boolean().optional() };
const editFields = { key: modelRuleKeySchema, ...editStamp, ...writeState, reason: title, origin: z.enum(['user', 'approved']).optional() };
export const modelRuleEditSchema = z.union([
  z.strictObject({ ...editFields, content: z.union([modelRuleOrderSchema, modelRulePolicySchema]) }),
  z.strictObject({ ...editFields, prefix: modelOrderPrefixSchema }),
]);
export const modelRulesGetInput = z.strictObject({
  project: projectIdSchema.optional(), key: z.string().min(1).optional(), version: version.optional(),
  root: z.boolean().optional(), role: modelRuleRoleSchema.or(z.literal('*')).optional(),
});
export const modelRulesSetInput = z.strictObject({
  changes: z.array(modelRuleEditSchema).min(1).max(100).optional(),
  root: z.boolean().optional(), role: modelRuleRoleSchema.or(z.literal('*')).optional(),
  key: modelRuleKeySchema.optional(), content: z.union([modelRuleOrderSchema, modelRulePolicySchema]).optional(),
  aiStack: modelOrderPrefixSchema.optional(), reason: title.optional(),
  expectedVersion: editStamp.expectedVersion.optional(), expectedActiveVersion: activeId.optional(), expectedActive: activeFlag.optional(), ...writeState,
  origin: z.enum(['user', 'approved']).optional(),
});
export const modelRulesRestoreInput = z.strictObject({
  key: modelRuleKeySchema.optional(), root: z.boolean().optional(), role: modelRuleRoleSchema.or(z.literal('*')).optional(),
  expectedVersion: editStamp.expectedVersion, expectedActiveVersion: activeId.optional(), expectedActive: activeFlag.optional(),
  to: version, reason: title, replaceTemporary: z.boolean().optional(),
});
export const modelRulesResultSchema = z.strictObject({
  rows: z.array(modelRuleViewSchema), version: ruleVersion.optional(),
  hidden: z.array(modelRuleKeySchema).optional(), changeId: z.string().optional(),
});

const candidateSource = z.enum(['request', 'placement', 'preferred_work', 'request_policy', 'placement_policy', 'work', 'root', 'completion']);
const pickSource = z.strictObject({
  source: candidateSource, rank: z.number().int().nonnegative(), version: activeId, project, named: z.boolean(),
});
const pickCandidate = pickSource.extend({ agent: z.string(), effective: selectionSchema }).or(z.strictObject({
  agent: z.string(), effective: selectionSchema, source: z.literal('selected'),
  rank: z.literal(0), version: z.null(), project, named: z.boolean(), beforeOverlay: pickSource,
}));
const pickExclusion = z.strictObject({
  agent: z.string(), source: candidateSource, rank: z.number().int().nonnegative(), reason: z.string(),
  excludedBy: z.strictObject({ source: z.enum(['request', 'placement', 'policy', 'work', 'root', 'unavailable']),
    version: activeId, index: z.number().int().nonnegative().nullable() }),
});
export const placementModelPickSchema = z.strictObject({
  project, key: modelWorkKeySchema, profile: z.string().nullable(), userNamed: z.boolean(),
  input: modelPickInputSchema,
});
export const requestModelPickSchema = z.strictObject({
  project, key: modelWorkKeySchema, workVersion: activeId, rootVersion: activeId, policyVersions: z.array(version),
  candidates: z.array(pickCandidate), excluded: z.array(pickExclusion), selected: selectionSchema.nullable(),
  summary: z.string(),
  inputs: z.strictObject({
    request: modelPickInputSchema, requestSelected: selectionSchema.nullable(), userNamed: z.boolean(), automation: z.boolean(),
    placement: z.union([z.strictObject({ provenance: z.literal('unknown'), prefix: aiStackPrefixSchema.nullable() }), z.null(), z.strictObject({
      prefix: aiStackPrefixSchema.nullable(), profile: z.string().nullable(), userNamed: z.boolean(), input: modelPickInputSchema,
    })]),
  }),
});
export type ModelWorkKey = z.infer<typeof modelWorkKeySchema>;
export type ModelRuleKey = z.infer<typeof modelRuleKeySchema>;
export type ModelRuleOrder = z.infer<typeof modelRuleOrderSchema>;
export type ModelRulePolicy = z.infer<typeof modelRulePolicySchema>;
export type ModelRuleState = z.infer<typeof modelRuleStateSchema>;
export type ModelRuleOrigin = z.infer<typeof modelRuleOriginSchema>;
export type ModelRuleTrial = z.infer<typeof modelRuleTrialSchema>;
export type ModelRuleVersion = z.infer<typeof ruleVersion>;
export type ModelRuleView = z.infer<typeof modelRuleViewSchema>;
export type ModelExclusion = z.infer<typeof modelExclusionSchema>;
export type ModelPickInputs = z.infer<typeof modelPickInputSchema>;
export type ModelRuleEdit = z.infer<typeof modelRuleEditSchema>;
export type RequestModelPick = z.infer<typeof requestModelPickSchema>;
export type PlacementModelPick = z.infer<typeof placementModelPickSchema>;
