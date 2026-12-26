/**
 * `analysis compare`: accepted work grouped by one thing that can be chosen (the model that made it, the model that
 * reviewed it, a skill, a check, a model rule) while the filters hold the rest still, so that the screen and an agent
 * compare the same numbers.
 */
import { z } from 'zod';
import { analysisDaySchema, analysisHeadSchema, dates, scope, validateDates } from './analysis.js';
import { ANALYSIS_CHECK_METRICS, ANALYSIS_WORK_SIZES } from './analysis-place.js';
import { projectIdSchema, taskIdSchema, runIdSchema } from './fields.js';

export const ANALYSIS_COMPARE_BY = ['model', 'reviewer', 'skill', 'check', 'rule'] as const;
export const analysisCompareBySchema = z.enum(ANALYSIS_COMPARE_BY);
export type AnalysisCompareBy = z.infer<typeof analysisCompareBySchema>;
export const analysisWorkSizeSchema = z.enum(ANALYSIS_WORK_SIZES);

/**
 * What the checks are listed by, the most first: items NG at the first verdict, NG again after an OK or NG twice or more,
 * the share of the first, or what fixing them cost.
 */
export const ANALYSIS_CHECK_ORDERS = [...ANALYSIS_CHECK_METRICS, 'share', 'rework'] as const;
export const analysisCheckOrderSchema = z.enum(ANALYSIS_CHECK_ORDERS);
export type AnalysisCheckOrder = z.infer<typeof analysisCheckOrderSchema>;

const name = z.string().min(1).max(1024);
const instant = z.iso.datetime({ offset: true });
export const analysisCompareInput = z.strictObject({
  ...scope, ...dates.shape, by: analysisCompareBySchema.optional(), view: z.literal('choices').optional(), key: name.optional(),
  size: analysisWorkSizeSchema.optional(), folder: name.optional(), check: name.optional(), model: name.optional(),
  skill: name.optional(), since: instant.optional(), base: name.optional(), order: analysisCheckOrderSchema.optional(), firstOnly: z.boolean().optional(),
  cursor: z.string().min(1).max(2048).optional(), limit: z.number().int().min(1).max(100).optional(),
}).superRefine((input, ctx) => {
  validateDates(input, ctx);
  if (input.view) {
    for (const field of ['by', 'key', 'size', 'folder', 'check', 'model', 'skill', 'since', 'base', 'order', 'firstOnly', 'cursor', 'limit'] as const)
      if (input[field] !== undefined) ctx.addIssue({ code: 'custom', path: [field], message: 'The choices are of the whole period' });
    return;
  }
  if (!input.by) return ctx.addIssue({ code: 'custom', path: ['by'], message: 'Choose what to compare, or read the choices' });
  const refuse = (field: 'base' | 'order' | 'firstOnly' | 'model' | 'skill' | 'check' | 'folder' | 'since', message: string) =>
    input[field] !== undefined && ctx.addIssue({ code: 'custom', path: [field], message });
  if (input.by !== 'model') refuse('base', 'Only a comparison by model has a base');
  if (input.by !== 'check') refuse('order', 'Only the checks can be put in another order');
  if (input.by !== 'check' || !input.key) refuse('firstOnly', 'Only the notes of one check can be limited to first verdicts');
  if (input.by === 'model') refuse('model', 'A comparison by model lists every model');
  if (input.by === 'skill') refuse('skill', 'A comparison by skill lists every skill');
  if (input.by === 'check') refuse('check', 'Read one check with key');
  if (input.by === 'rule') for (const field of ['model', 'skill', 'check', 'folder', 'since'] as const)
    refuse(field, 'Model rules can be narrowed only by size');
});

const count = z.number().int().nonnegative();
const money = z.number().nonnegative();

/** Whether a share of good results differs beyond chance (Fisher's exact test, 5%); few: under 10 on a side. */
export const analysisQualityTagSchema = z.enum(['few', 'unclear', 'better', 'worse']);
export type AnalysisQualityTag = z.infer<typeof analysisQualityTagSchema>;
/** Whether the cost differs beyond chance among work of the same size (rank test, 5%); few: not enough of one size. */
export const analysisCostTagSchema = z.enum(['few', 'unclear', 'higher', 'lower']);
export type AnalysisCostTag = z.infer<typeof analysisCostTagSchema>;

/** Pieces of work counted together. `good`: accepted without a correction or, under one check, OK at the first verdict. */
const side = z.strictObject({
  count, good: count,
  /** Median cost of one, in dollars at public prices, over the `priced` ones. */
  cost: money.nullable(), priced: count,
  /** Median tokens of one, both cache counters included, over the same `priced` ones. */
  tokens: money.nullable(),
  /** Median of each cost over the median of work of its size in the period; `sized`: those whose size and cost are known. */
  relativeCost: money.nullable(), sized: count,
  aiMs: money.nullable(),
});
export type AnalysisCompareSide = z.infer<typeof side>;
const pageOf = <T extends z.ZodType>(row: T) => z.strictObject({ rows: z.array(row), total: count, cursor: z.string().nullable() });

const workRow = z.strictObject({
  task: taskIdSchema, title: z.string(), good: z.boolean(), cost: money.nullable(),
  /** NGs of the check compared; null when whole tasks are compared. */
  ng: count.nullable(),
});
export type AnalysisCompareWork = z.infer<typeof workRow>;

const modelRow = side.extend({
  /** The model and effort, for example `claude-opus-5-6(high)`; `key` in later reads. */
  key: name, totalCost: money,
  /** The part of `totalCost` this model itself used; null under one check. */
  ownCost: money.nullable(),
  /** Those requested after the latest change of the model rules; null when there was none in the record. */
  sinceRuleChange: z.strictObject({ count, good: count, cost: money.nullable() }).nullable(),
  quality: analysisQualityTagSchema.nullable(), costDifference: analysisCostTagSchema.nullable(),
});
const reviewerRow = z.strictObject({
  key: name, verdicts: count, firstVerdicts: count, firstNg: count,
  /** Its OKs, those judged again later, those of them judged by another model, and those that then got NG. */
  ok: count, rechecked: count, recheckedByAnother: count, recheckedNg: count,
  /** Median cost of one verdict: its Run's cost shared by the verdicts that Run sent. */
  cost: money.nullable(),
});
const skillRow = z.strictObject({
  key: name, used: side, unused: side, quality: analysisQualityTagSchema, costDifference: analysisCostTagSchema,
});
const checkRow = z.strictObject({
  key: name, label: z.string(), folder: z.string().nullable(), judged: count, firstNg: count, ng: count, mostNg: count,
  /** Items that got NG again after an OK, and those that got NG twice or more. */
  regressed: count, repeated: count,
  /** What the task's Runs cost from the first NG to the last verdict, shared by the checks being fixed at that time. */
  rework: z.strictObject({ total: money, median: money.nullable() }),
  /** Whole weeks back from the period's last day, always two at least: the first may stand before the period. */
  weeks: z.array(z.strictObject({ from: analysisDaySchema, to: analysisDaySchema, judged: count, firstNg: count })),
});
const ruleSide = z.strictObject({
  runs: count, decided: count,
  /** Of those decided, results used without a fix or a redo; null for review work, whose reply being received says nothing of its quality. */
  adopted: count.nullable(), cost: money.nullable(), totalCost: money,
});
const ruleRow = ruleSide.extend({
  /** The work's ID, or `default` for requests that named no work, with `@` and the project when a project's rule is in effect. */
  key: name, project: projectIdSchema.nullable(), label: z.string().nullable(), description: z.string().nullable(),
  /** The AIs the rule names now, first choice first; empty when no rule is in effect. */
  order: z.array(z.string()), changedAt: instant.nullable(), named: count, before: count,
});

const choice = z.strictObject({ key: name, label: z.string(), count });
const checkChoice = choice.extend({ folder: z.string().nullable() });

const ruleUse = ruleSide.extend({ model: name, named: z.boolean(), tasks: count });
const detail = z.discriminatedUnion('by', [
  z.strictObject({ by: z.literal('model'), work: pageOf(workRow) }),
  z.strictObject({ by: z.literal('reviewer'),
    /** The tasks whose items got NG after its OK, each with those checks and how often. */
    recheckedNg: pageOf(z.strictObject({ task: taskIdSchema, title: z.string(),
      checks: z.array(checkChoice) })) }),
  z.strictObject({ by: z.literal('skill'),
    models: z.array(z.strictObject({ model: name, used: side, unused: side, quality: analysisQualityTagSchema })) }),
  z.strictObject({ by: z.literal('check'), pass: z.string().nullable(),
    makers: z.array(z.strictObject({ model: name, judged: count, firstNg: count, rework: money.nullable() })),
    reviewers: z.array(z.strictObject({ model: name, judged: count, firstNg: count })),
    skills: z.array(z.strictObject({ skill: name, used: z.strictObject({ judged: count, firstNg: count }),
      unused: z.strictObject({ judged: count, firstNg: count }), quality: analysisQualityTagSchema })),
    costly: z.array(z.strictObject({ task: taskIdSchema, title: z.string(), ng: count, cost: money })),
    notes: pageOf(z.strictObject({ task: taskIdSchema, title: z.string(), at: instant, run: runIdSchema.nullable(), note: z.string().nullable(),
      maker: name.nullable(), reviewer: name.nullable(), first: z.boolean() })) }),
  z.strictObject({ by: z.literal('rule'), after: z.array(ruleUse), before: z.array(ruleUse),
    /** The tasks whose results were not used as returned, each with the Runs that made them. */
    unused: pageOf(z.strictObject({ task: taskIdSchema, title: z.string(),
      runs: z.array(z.strictObject({ run: runIdSchema, model: name, decision: z.enum(['fix', 'redo', 'dropped']) })) })) }),
]);
export type AnalysisCompareDetail = z.infer<typeof detail>;

const common = {
  head: analysisHeadSchema,
  /**
   * What the filters left to compare, and what of it could not be: no price, or no record of the skills read.
   * `unrecorded`: those holding a Run that worked for a minute or more and left no usage, so that its cost is missing.
   */
  counted: z.strictObject({ all: count, unpriced: count, unrecorded: count, skillsUnknown: count }),
  total: count, cursor: z.string().nullable(),
};
export const analysisCompareViewSchema = z.discriminatedUnion('by', [
  z.strictObject({ by: z.literal('model'), ...common, base: name.nullable(),
    /** When the model rules last changed: what `sinceRuleChange` counts from. */
    rulesChangedAt: instant.nullable(), rows: z.array(modelRow), detail: detail.nullable() }),
  z.strictObject({ by: z.literal('reviewer'), ...common, rows: z.array(reviewerRow), detail: detail.nullable() }),
  z.strictObject({ by: z.literal('skill'), ...common, rows: z.array(skillRow), detail: detail.nullable() }),
  z.strictObject({ by: z.literal('check'), ...common, rows: z.array(checkRow), detail: detail.nullable() }),
  z.strictObject({ by: z.literal('rule'), ...common, rows: z.array(ruleRow), detail: detail.nullable() }),
]);
/** What each filter can be set to in these days, with the accepted tasks each holds; a check, with its items. */
export const analysisCompareChoicesSchema = z.strictObject({
  head: analysisHeadSchema,
  sizes: z.array(choice), folders: z.array(choice), checks: z.array(checkChoice), models: z.array(choice), skills: z.array(choice),
  /** The last instant of each day the model rules changed, newest first. */
  ruleChanges: z.array(instant),
});
export type AnalysisCompareChoices = z.infer<typeof analysisCompareChoicesSchema>;
export type AnalysisCompareInput = z.infer<typeof analysisCompareInput>;
export type AnalysisCompareView = z.infer<typeof analysisCompareViewSchema>;
export type AnalysisCompareRow<By extends AnalysisCompareBy> = Extract<AnalysisCompareView, { by: By }>['rows'][number];
