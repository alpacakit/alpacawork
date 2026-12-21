import { z } from 'zod';
import { changeReasonSchema, historyReasonSchema } from './change-reason.js';
import { aiStackPrefixSchema, aiRowSchema, modelOrderPrefixSchema } from './ai-stack.js';
import { selectionSchema } from './agent-settings.js';
import { checkPathSchema } from './checklists.js';
import { projectIdSchema, taskIdSchema } from './fields.js';

const title = z.string().trim().min(1).max(200).regex(/^[^\r\n]+$/);
const work = title.refine(value => value !== '*', 'Choose a work type or omit it');
const item = z.string().regex(/^C[1-9]\d*$/);
const catalogCheck = z.string().regex(/^K[1-9]\d*$/);
const version = z.number().int().positive();
const activeId = version.nullable();
export const modelRuleRoleSchema = z.enum(['owner', 'make', 'review', 'coordinator']);
const orderRole = modelRuleRoleSchema.or(z.literal('*'));
const ruleKind = z.enum(['order', 'policy']);
export const modelEffortLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;
const modelEffort = z.enum(modelEffortLevels);
const checkTarget = z.strictObject({ kind: z.literal('check'), project: projectIdSchema.nullable(), check: catalogCheck, folder: checkPathSchema });
const folderTarget = z.strictObject({ kind: z.literal('folder'), folder: checkPathSchema });
export const modelRuleTargetSchema = z.discriminatedUnion('kind', [checkTarget, folderTarget]);
export const modelWorkKeySchema = z.strictObject({ role: modelRuleRoleSchema, work: work.nullable(), target: checkTarget.nullable() });
const project = projectIdSchema.nullable();
export const modelRuleKeySchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('policy'), project }),
  z.strictObject({ kind: z.literal('order'), project, role: orderRole,
    work: work.nullable(), target: modelRuleTargetSchema.nullable() }),
]).superRefine((key, ctx) => {
  if (key.kind !== 'order') return;
  if (!key.work && key.target) ctx.addIssue({ code: 'custom', message: 'A target requires a work type' });
  if (key.project === null && !(key.work === null ? ['*', 'coordinator'] : ['make', 'review']).includes(key.role) ||
      key.project !== null && key.role === 'coordinator')
    ctx.addIssue({ code: 'custom', message: 'Choose a valid role for this scope' });
});
export const modelExclusionSchema = z.strictObject({
  agent: aiRowSchema.shape.agent.optional(), model: title.optional(), modelNot: z.array(title).min(1).optional(),
  effortBelow: modelEffort.optional(), values: selectionSchema.optional(), allowWork: z.array(work).min(1).optional(),
}).refine(rule => Object.values(rule).some(value => value !== undefined), 'An exclusion needs a condition');
export const modelRuleOrderSchema = z.strictObject({
  cleared: z.literal(true).optional(), description: z.string().max(400).optional(),
  prefix: modelOrderPrefixSchema, preferTo: z.array(projectIdSchema).default([]), exclude: z.array(modelExclusionSchema).default([]),
});
export const modelRulePolicySchema = z.strictObject({
  exclude: z.array(modelExclusionSchema).default([]),
  efforts: z.array(z.strictObject({ agent: aiRowSchema.shape.agent, model: title, effort: modelEffort })).default([]),
  works: z.array(work).default([]),
  descriptions: z.array(z.strictObject({ work, text: z.string().max(400) })).optional(),
});
const policyCandidate = z.strictObject({ source: projectIdSchema, project: projectIdSchema, key: modelWorkKeySchema, prefix: aiStackPrefixSchema });
export const modelPickShape = {
  work: work.optional(), item: item.optional(), exclude: z.array(modelExclusionSchema).optional(),
  policyCandidates: z.array(policyCandidate).optional(),
};
export const modelPickInputSchema = z.strictObject(modelPickShape);
export const modelRuleStateSchema = z.enum(['normal', 'temporary', 'trial']);
export const modelRuleOriginSchema = z.enum(['user', 'approved', 'automatic']);
export const modelExpirySchema = z.iso.datetime({ offset: true });
export const modelRuleTrialSchema = z.strictObject({ reviewer: aiRowSchema });
const ruleVersion = z.strictObject({
  id: version, key: modelRuleKeySchema, version, content: z.union([modelRuleOrderSchema, modelRulePolicySchema]),
  state: modelRuleStateSchema, expiresAt: modelExpirySchema.nullable(), returnVersion: version.nullable(),
  trial: modelRuleTrialSchema.nullable(), origin: modelRuleOriginSchema, changeId: z.string().min(1), createdAt: modelExpirySchema,
});
const versionDetail = ruleVersion.extend({ reason: historyReasonSchema });
export const modelRuleStampSchema = z.strictObject({ latestVersion: z.number().int().nonnegative(), activeVersion: activeId });
const candidateRejection = z.strictObject({ agent: z.string(), reason: z.string() });
export const modelRuleViewSchema = modelRuleStampSchema.extend({
  key: modelRuleKeySchema, latest: ruleVersion.nullable(), active: ruleVersion.nullable(),
  expiry: z.enum(['active', 'ending', 'expired']).nullable(),
  unavailable: z.array(candidateRejection), reviewTarget: z.boolean(),
});
const editStamp = { expectedVersion: z.number().int().nonnegative(), expectedActiveVersion: activeId };
const writeState = { until: modelExpirySchema.optional(), trial: modelRuleTrialSchema.optional(), replaceTemporary: z.boolean().optional() };
const editFields = { key: modelRuleKeySchema, ...editStamp, ...writeState, reason: changeReasonSchema.optional(), origin: z.enum(['user', 'approved']).optional() };
export const modelRuleEditSchema = z.union([
  z.strictObject({ ...editFields, content: z.union([modelRuleOrderSchema, modelRulePolicySchema]) }),
  z.strictObject({ ...editFields, prefix: modelOrderPrefixSchema }),
  z.strictObject({ ...editFields, to: version }),
]);
const ruleKeyFields = {
  key: modelRuleKeySchema.optional(), root: z.boolean().optional(), project: projectIdSchema.optional(),
  kind: ruleKind.optional(), role: orderRole.optional(), work: work.or(z.literal('*')).optional(),
  folder: checkPathSchema.optional(), check: catalogCheck.optional(),
};
export const modelRulesListInput = z.strictObject({
  editor: z.literal("settings").optional(),
  project: projectIdSchema.optional(), kind: ruleKind.optional(), role: orderRole.optional(),
  work: work.or(z.literal('*')).optional(), text: z.string().trim().min(1).optional(), available: z.boolean().optional(),
});
const jsonQuery = z.string().min(1).optional();
export const modelRulesGetInput = z.strictObject({ ...ruleKeyFields, key: jsonQuery, version: version.optional(), history: z.literal('all').optional() });
export const modelRulesPreviewLaunchSchema = modelPickInputSchema.pick({ exclude: true, policyCandidates: true }).extend({
  aiStack: aiStackPrefixSchema.optional(), selected: selectionSchema.optional(),
});
export const modelRulesPreviewInput = z.strictObject({
  task: taskIdSchema.optional(), project: projectIdSchema.optional(), role: modelRuleRoleSchema.optional(),
  work: modelPickShape.work, item: modelPickShape.item,
  exclude: jsonQuery, policyCandidates: jsonQuery, aiStack: jsonQuery, selected: jsonQuery,
});
export function hasModelRuleReasons({ changes, reason }: { changes?: { reason?: string }[]; reason?: string }) {
  return changes ? changes.every(edit => (edit.reason !== undefined) !== (reason !== undefined)) : reason !== undefined;
}

export const modelRulesSetInput = z.strictObject({
  changes: z.array(modelRuleEditSchema).min(1).max(100).optional(),
  ...ruleKeyFields, content: z.union([modelRuleOrderSchema, modelRulePolicySchema]).optional(),
  aiStack: modelOrderPrefixSchema.optional(), exclude: modelRuleOrderSchema.shape.exclude.removeDefault().optional(),
  preferTo: modelRuleOrderSchema.shape.preferTo.removeDefault().optional(),
  works: modelRulePolicySchema.shape.works.removeDefault().optional(), efforts: modelRulePolicySchema.shape.efforts.removeDefault().optional(),
  reason: changeReasonSchema.optional(), expectedVersion: editStamp.expectedVersion.optional(), expectedActiveVersion: activeId.optional(), ...writeState,
  origin: z.enum(['user', 'approved']).optional(),
}).refine(hasModelRuleReasons, { path: ['reason'], message: 'Provide one change reason or a reason for each rule' });
export const modelRulesRestoreInput = z.strictObject({
  ...ruleKeyFields, ...editStamp, to: version, reason: changeReasonSchema, replaceTemporary: z.boolean().optional(),
});
// Project saved receipts through the same allowlist, including those that originally stored full rows.
export const modelRuleReferenceSchema = modelRuleStampSchema.extend({ key: modelRuleKeySchema }).strip();
export const modelRulesResultSchema = z.object({
  rows: z.array(modelRuleReferenceSchema),
  hidden: z.array(modelRuleKeySchema).optional(), changeId: z.string().min(1),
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
const availableLaunch = z.strictObject({ agent: z.string(), effective: selectionSchema });
const launchStatus = availableLaunch.extend({
  status: z.enum(['available', 'held', 'unavailable']), heldUntil: modelExpirySchema.optional(), reason: z.string().optional(),
});
const modelAvailability = z.strictObject({
  first: availableLaunch.nullable(), candidates: z.array(launchStatus), invalid: z.array(pickExclusion),
});
const inspectedRule = modelRuleViewSchema.extend({ availability: modelAvailability.nullable() });
export const modelRulesReadResultSchema = z.strictObject({
  editor: z.strictObject({
    targets: z.array(z.strictObject({ target: modelRuleTargetSchema, text: z.string() })),
    previews: z.array(z.strictObject({ key: modelRuleKeySchema, first: availableLaunch.nullable() })),
  }).optional(),
  rows: z.array(inspectedRule), version: versionDetail.optional(), history: z.array(versionDetail).optional(),
});
export const modelRulesPreviewResultSchema = requestModelPickSchema.extend({ availability: modelAvailability });
export type ModelRuleSelector = z.infer<z.ZodObject<typeof ruleKeyFields>>;
export type ModelRuleSetInput = z.infer<typeof modelRulesSetInput>;
export type ModelRuleListInput = z.infer<typeof modelRulesListInput>;
export type ModelAvailability = z.infer<typeof modelAvailability>;

export type ModelWorkKey = z.infer<typeof modelWorkKeySchema>;
export type ModelRuleKey = z.infer<typeof modelRuleKeySchema>;
export type ModelRuleOrder = z.infer<typeof modelRuleOrderSchema>;
export type ModelRulePolicy = z.infer<typeof modelRulePolicySchema>;
export type ModelRuleState = z.infer<typeof modelRuleStateSchema>;
export type ModelRuleOrigin = z.infer<typeof modelRuleOriginSchema>;
export type ModelRuleTrial = z.infer<typeof modelRuleTrialSchema>;
export type ModelRuleVersion = z.infer<typeof ruleVersion>;

/** A temporary policy precedence must not become permanent on restore. */
export function restoredModelContent({ state, content }: ModelRuleVersion) {
  return state !== 'normal' && 'prefix' in content ? { ...content, preferTo: [] } : content;
}
export type ModelRuleView = z.infer<typeof modelRuleViewSchema>;
export type ModelExclusion = z.infer<typeof modelExclusionSchema>;
export type ModelPickInputs = z.infer<typeof modelPickInputSchema>;
export type ModelRuleEdit = z.infer<typeof modelRuleEditSchema>;
export type RequestModelPick = z.infer<typeof requestModelPickSchema>;
export type PlacementModelPick = z.infer<typeof placementModelPickSchema>;

export type ModelOrderKey = Extract<ModelRuleKey, { kind: 'order' }>;

/** Specificity precedes proximity. A wildcard role only competes after the exact role at that target. */
export function* matchingModelKeys(scopes: readonly (string | null)[], key: Pick<ModelOrderKey, 'role' | 'work' | 'target'>): Generator<ModelOrderKey> {
  const { role, work, target } = key;
  if (role === 'coordinator') return;
  const targets: ModelOrderKey['target'][] = [];
  if (target?.kind === 'check') targets.push(target);
  for (let folder = target?.folder; folder; folder = folder.split('/').slice(0, -1).join('/'))
    targets.push({ kind: 'folder', folder });
  targets.push(null);
  for (const name of work ? [work, null] : [null])
    for (const match of name ? targets : [null])
      for (const candidate of new Set<ModelOrderKey['role']>([role, '*']))
        for (const project of scopes) {
          if (!project && (!name || candidate !== 'make' && candidate !== 'review')) continue;
          yield { kind: 'order', project, role: candidate, work: name, target: match };
        }
}
