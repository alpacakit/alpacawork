import { z } from 'zod';
import { changeReasonInputSchema, historyReasonSchema } from './change-reason.js';
import { aiStackPrefixSchema, aiRowSchema, modelOrderPrefixSchema } from './ai-stack.js';
import { selectionSchema } from './agent-settings.js';
import { checkPathSchema } from './checklists.js';
import { projectIdSchema, taskIdSchema } from './fields.js';

const title = z.string().trim().min(1).max(200).regex(/^[^\r\n]+$/);
export const modelRowIdSchema = z.string().regex(/^W[1-9]\d*$/);
export const modelRowNameSchema = title.refine(value => !/[\/#]/.test(value) && !/^W\d+$/.test(value),
  'A row name cannot contain / or # or look like a row ID');
const work = z.string().trim().pipe(z.union([
  modelRowIdSchema,
  z.string().transform(value => value.split('/')).pipe(z.array(modelRowNameSchema).min(1).max(2))
    .transform(parts => parts.join('/')),
]));
const item = z.string().regex(/^C[1-9]\d*$/);
const catalogCheck = z.string().regex(/^K[1-9]\d*$/);
const version = z.number().int().positive();
const activeId = version.nullable();
const coordinatorRole = z.literal('coordinator');
export const modelEffortLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;
const modelEffort = z.enum(modelEffortLevels);
const checkTarget = z.strictObject({ kind: z.literal('check'), project: projectIdSchema.nullable(), check: catalogCheck, folder: checkPathSchema });
const folderTarget = z.strictObject({ kind: z.literal('folder'), folder: checkPathSchema });
export const modelRuleTargetSchema = z.discriminatedUnion('kind', [checkTarget, folderTarget]);
const project = projectIdSchema.nullable();
export const modelWorkKeySchema = z.strictObject({
  coordinator: z.boolean(), work: modelRowIdSchema.nullable(), target: checkTarget.nullable(),
}).refine(key => key.work ? !key.coordinator : key.target === null, 'A check requires a work row');
const rowKey = z.strictObject({ kind: z.literal('row'), project, work: modelRowIdSchema });
const orderKey = z.strictObject({ kind: z.literal('order'), project, coordinator: z.boolean(),
  work: modelRowIdSchema.nullable(), target: modelRuleTargetSchema.nullable() });
export const modelRuleKeySchema = z.discriminatedUnion('kind', [rowKey, orderKey]).refine(key => key.kind === 'row' ||
  (key.work !== null || key.target === null) && (!key.coordinator || key.project === null && key.work === null),
  'Choose an order for a work row, a default order, or the workspace coordinator order');
export const modelExclusionSchema = z.strictObject({
  agent: aiRowSchema.shape.agent.optional(), model: title.optional(), modelNot: z.array(title).min(1).optional(),
  effortBelow: modelEffort.optional(), values: selectionSchema.optional(),
}).refine(rule => Object.values(rule).some(value => value !== undefined), 'An exclusion needs a condition');
export type ModelExclusion = z.infer<typeof modelExclusionSchema>;
/** Whether an exclusion rules out a launch, given the values it would run with. */
export function modelExclusionMatches(rule: ModelExclusion, agent: string, effective: Readonly<Record<string, string | null | undefined>>): boolean {
  const effort = modelEffortLevels.findIndex(level => effective.effort === level);
  return (rule.agent === undefined || rule.agent === agent) &&
    (rule.model === undefined || rule.model === effective.model) &&
    (rule.modelNot === undefined || effective.model !== null && effective.model !== undefined && !rule.modelNot.includes(effective.model)) &&
    (rule.effortBelow === undefined || effort !== -1 && effort < modelEffortLevels.indexOf(rule.effortBelow)) &&
    Object.entries(rule.values ?? {}).every(([key, value]) => effective[key] === value);
}
export const modelRuleOrderSchema = z.strictObject({
  cleared: z.literal(true).optional(), prefix: modelOrderPrefixSchema,
  preferTo: z.array(projectIdSchema).default([]), exclude: z.array(modelExclusionSchema).default([]),
});
export const modelRuleRowSchema = z.strictObject({
  name: modelRowNameSchema, description: z.string().max(400), parent: modelRowIdSchema.nullable(), deleted: z.boolean(),
});
/** An order a policy names: `source` is the project whose policy it is, null for the global one. */
const policyCandidate = z.strictObject({ source: projectIdSchema.nullable(), project: projectIdSchema, key: modelWorkKeySchema, prefix: aiStackPrefixSchema });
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
  id: version, key: modelRuleKeySchema, version, content: z.union([modelRuleOrderSchema, modelRuleRowSchema]),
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
const editFields = { key: modelRuleKeySchema, ...editStamp, ...writeState, reason: changeReasonInputSchema, origin: z.enum(['user', 'approved']).optional() };
export const modelRuleEditSchema = z.union([
  z.strictObject({ ...editFields, content: z.union([modelRuleOrderSchema, modelRuleRowSchema]) }),
  z.strictObject({ ...editFields, prefix: modelOrderPrefixSchema }),
  z.strictObject({ ...editFields, to: version }),
]);
const ruleKeyFields = {
  key: modelRuleKeySchema.optional(), root: z.boolean().optional(), project: projectIdSchema.optional(),
  role: coordinatorRole.optional(), work: work.optional(),
  folder: checkPathSchema.optional(), check: catalogCheck.optional(),
};
export const modelRulesListInput = z.strictObject({
  editor: z.literal("settings").optional(),
  project: projectIdSchema.optional(), work: work.optional(), deleted: z.boolean().optional(),
  text: z.string().trim().min(1).optional(), available: z.boolean().optional(),
});
const jsonQuery = z.string().min(1).optional();
export const modelRulesGetInput = z.strictObject({ ...ruleKeyFields, key: jsonQuery, version: version.optional(), history: z.literal('all').optional() });
export const modelRulesPreviewLaunchSchema = modelPickInputSchema.pick({ exclude: true, policyCandidates: true }).extend({
  aiStack: aiStackPrefixSchema.optional(), selected: selectionSchema.optional(),
});
export const modelRulesPreviewInput = z.strictObject({
  task: taskIdSchema.optional(), project: projectIdSchema.optional(), role: coordinatorRole.optional(),
  work: modelPickShape.work, item: modelPickShape.item,
  exclude: jsonQuery, policyCandidates: jsonQuery, aiStack: jsonQuery, selected: jsonQuery,
});
export const MAX_MODEL_RULE_EDITS = 100;
export const modelRulesSetInput = z.strictObject({
  changes: z.array(modelRuleEditSchema).min(1).max(MAX_MODEL_RULE_EDITS).optional(),
  ...ruleKeyFields, content: z.union([modelRuleOrderSchema, modelRuleRowSchema]).optional(),
  aiStack: modelOrderPrefixSchema.optional(), exclude: modelRuleOrderSchema.shape.exclude.removeDefault().optional(),
  preferTo: modelRuleOrderSchema.shape.preferTo.removeDefault().optional(),
  description: modelRuleRowSchema.shape.description.optional(), rename: modelRowNameSchema.optional(),
  reason: changeReasonInputSchema, expectedVersion: editStamp.expectedVersion.optional(), expectedActiveVersion: activeId.optional(), ...writeState,
  origin: z.enum(['user', 'approved']).optional(),
});
export const modelRulesRestoreInput = z.strictObject({
  ...ruleKeyFields, expectedVersion: editStamp.expectedVersion, expectedActiveVersion: activeId.optional(), to: version, reason: changeReasonInputSchema, replaceTemporary: z.boolean().optional(),
});
export const modelRulesDeleteInput = z.strictObject({
  work, project: projectIdSchema.optional(), expectedVersion: version, reason: changeReasonInputSchema,
});
// Expose version references without editable content or reasons.
export const modelRuleReferenceSchema = modelRuleStampSchema.extend({ key: modelRuleKeySchema }).strip();
export const modelRowAllocationConflictSchema = z.strictObject({
  kind: z.literal('model_row_allocation'), nextWork: modelRowIdSchema,
});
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
  excludedBy: z.strictObject({ source: z.enum(['request', 'placement', 'work', 'root', 'unavailable']),
    version: activeId, index: z.number().int().nonnegative().nullable() }),
});
export const placementModelPickSchema = z.strictObject({
  project, key: modelWorkKeySchema, profile: z.string().nullable(), userNamed: z.boolean(),
  input: modelPickInputSchema,
});
export const requestModelPickSchema = z.strictObject({
  project, key: modelWorkKeySchema, workVersion: activeId, rootVersion: activeId,
  candidates: z.array(pickCandidate), excluded: z.array(pickExclusion), selected: selectionSchema.nullable(),
  summary: z.string(),
  inputs: z.strictObject({
    request: modelPickInputSchema, requestSelected: selectionSchema.nullable(), workSelector: z.string().optional(),
    userNamed: z.boolean(), automation: z.boolean(),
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
const recommendedModelRow = z.strictObject({
  path: z.union([z.tuple([modelRowNameSchema]), z.tuple([modelRowNameSchema, modelRowNameSchema])]),
  description: modelRuleRowSchema.shape.description,
  prefix: modelOrderPrefixSchema,
  /** The row's own name in every language, so a row saved in another one is recognized. */
  names: z.array(modelRowNameSchema).optional(),
});
export type RecommendedModelRow = z.infer<typeof recommendedModelRow>;
export const modelRulesReadResultSchema = z.strictObject({
  editor: z.strictObject({
    nextWork: modelRowIdSchema,
    related: z.array(modelRuleViewSchema).optional(),
    recommended: z.array(recommendedModelRow).optional(),
    restoration: z.array(z.strictObject({ base: modelRuleViewSchema, version: ruleVersion })).optional(),
    targets: z.array(z.strictObject({ target: modelRuleTargetSchema, text: z.string() })),
    previews: z.array(z.strictObject({ key: modelRuleKeySchema, first: availableLaunch.nullable() })),
  }).optional(),
  rows: z.array(inspectedRule), definition: inspectedRule.optional(), definitionHistory: z.array(versionDetail).optional(), version: versionDetail.optional(), history: z.array(versionDetail).optional(),
});
export const modelRulesPreviewResultSchema = requestModelPickSchema.omit({ summary: true }).extend({ modelSummary: z.string(), availability: modelAvailability });
export type ModelRuleSelector = z.infer<z.ZodObject<typeof ruleKeyFields>>;
export type ModelRuleSetInput = z.infer<typeof modelRulesSetInput>;
export type ModelRuleListInput = z.infer<typeof modelRulesListInput>;
export type ModelAvailability = z.infer<typeof modelAvailability>;

export type ModelWorkKey = z.infer<typeof modelWorkKeySchema>;
export type ModelRuleKey = z.infer<typeof modelRuleKeySchema>;
export type ModelRuleOrder = z.infer<typeof modelRuleOrderSchema>;
export type ModelRuleRow = z.infer<typeof modelRuleRowSchema>;
export type ModelRuleState = z.infer<typeof modelRuleStateSchema>;
export type ModelRuleOrigin = z.infer<typeof modelRuleOriginSchema>;
export type ModelRuleVersion = z.infer<typeof ruleVersion>;

/** A temporary policy precedence must not become permanent on restore. */
export function restoredModelContent({ state, content }: ModelRuleVersion) {
  return state !== 'normal' && 'prefix' in content ? { ...content, preferTo: [] } : content;
}
export type ModelRuleView = z.infer<typeof modelRuleViewSchema>;
export type ModelPickInputs = z.infer<typeof modelPickInputSchema>;
export type ModelRuleEdit = z.infer<typeof modelRuleEditSchema>;
export type RequestModelPick = z.infer<typeof requestModelPickSchema>;
export type PlacementModelPick = z.infer<typeof placementModelPickSchema>;

export type ModelOrderKey = Extract<ModelRuleKey, { kind: 'order' }>;

export type ModelRowKey = Extract<ModelRuleKey, { kind: 'row' }>;

export function modelOrderKey(project: string | null, work: string | null = null,
  target: ModelOrderKey['target'] = null, coordinator = false): ModelOrderKey {
  return { kind: 'order', project, coordinator, work, target };
}

export function modelWorkOrderStages(project: string | null, work: string | null,
  target: ModelOrderKey['target'], parent: string | null) {
  const stages: { kind: 'check' | 'work' | 'parent' | 'default'; key: ModelOrderKey }[] = [];
  if (work) {
    if (target?.kind === 'check') stages.push({ kind: 'check', key: modelOrderKey(project, work, target) });
    for (let folder = target?.folder; folder; folder = folder.split('/').slice(0, -1).join('/'))
      stages.push({ kind: 'check', key: modelOrderKey(project, work, { kind: 'folder', folder }) });
    stages.push({ kind: 'work', key: modelOrderKey(project, work) });
    if (parent) stages.push({ kind: 'parent', key: modelOrderKey(project, parent) });
  }
  stages.push({ kind: 'default', key: modelOrderKey(project) });
  return stages;
}
