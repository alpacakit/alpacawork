/**
 * `analysis change-results`: the results before and after each change of a setting (a policy, a check, an automation, a
 * skill or a model rule), counted by one rule, so that the screen and an agent read the same numbers. What is measured
 * comes as a list, so that a measure can be added without moving what is already there.
 */
import { z } from 'zod';
import { analysisHeadSchema, dates, scope, validateDates } from './analysis.js';
import { historyReasonSchema } from './change-reason.js';
import { historyValueSchema } from './change-history.js';
import { projectIdSchema, runIdSchema, taskIdSchema } from './fields.js';

export const settingKindSchema = z.enum(['policy', 'check', 'automation', 'skill', 'model-rule']);
export const analysisChangeResultsScopeSchema = z.enum(['self', 'subtree']);

/** What a change can be told by: its results are on the way, clearly differ, do not clearly differ, are too few, or have nothing beside them. */
export const CHANGE_STATES = ['waiting', 'different', 'unclear', 'too-few', 'not-comparable'] as const;
export type ChangeState = typeof CHANGE_STATES[number];

const changeId = z.string().min(1).max(1024);
export const analysisChangeResultsInput = z.strictObject({
  ...scope, ...dates.shape, change: changeId.optional(), kind: z.array(settingKindSchema).min(1).optional(),
  view: z.literal('dates').optional(),
  target: z.string().min(1).max(1024).optional(), state: z.array(z.enum(CHANGE_STATES)).min(1).optional(),
  scope: analysisChangeResultsScopeSchema.optional(), cursor: z.string().min(1).max(2048).optional(),
  limit: z.number().int().min(1).max(100).optional(),
}).superRefine((input, ctx) => {
  if (input.change === undefined) {
    if (input.view && input.state) ctx.addIssue({ code: 'custom', path: ['state'], message: 'The dates of changes are read without their results, so no state picks them' });
    return validateDates(input, ctx);
  }
  for (const field of ['period', 'end', 'from', 'to', 'kind', 'target', 'state', 'view'] as const) if (input[field] !== undefined)
    ctx.addIssue({ code: 'custom', path: [field], message: 'Reading one change takes no period, kind, target, state or view' });
});

const instant = z.iso.datetime({ offset: true });
const count = z.number().int().nonnegative();

const editSchema = z.strictObject({
  id: z.string(), at: instant,
  /** recorded: when it was saved or enabled. first-seen: when the first Run under the new content started (a skill). */
  atBasis: z.enum(['recorded', 'first-seen']),
  /** With first-seen, when the last Run that showed what was there before started: the edit was made between the two. */
  previousSeenAt: instant.nullable(),
  action: z.enum(['created', 'updated', 'activated', 'removed', 'restored']),
  /** Whether this edit changed the version in effect; saving an automation alone does not. */
  changedVersion: z.boolean(),
  actor: z.string().nullable(),
  /** The task that made the edit; null when none did or the reader cannot read it. */
  task: taskIdSchema.nullable(),
  /** The change history entry's number; null for a change from before the history and for a skill. */
  historySeq: z.number().int().positive().nullable(),
  reason: historyReasonSchema,
});

const measureIdSchema = z.enum(['first-check-ok', 'passed', 'request-adopted', 'automation-done']);

/** One side of a comparison. Each case that began in the window falls in exactly one of the counts. */
const sideSchema = z.strictObject({
  from: instant, to: instant,
  /** The denominator: began in the window and got a result by its end. */
  counted: count,
  /** How many of those counted had a good result. */
  positive: count,
  /** positive / counted; null under 10. */
  share: z.number().min(0).max(1).nullable(),
  /** Still running. */
  open: count,
  /** The result came after the window, or it ran under both versions. */
  straddled: count,
  /** The version it ran under cannot be read, is not one, or does not match the window's. */
  unknownVersion: count,
  /** Ended with no verdict recorded (stopped and dropped included). */
  noResult: count,
  /** A more specific choice took precedence, so this setting did not apply. */
  bypassed: count,
  /**
   * A part of `counted`, not an exclusion: of those counted that rest on a Run, how many have one with no conditions
   * record. Null when none rests on a Run.
   */
  countedWithoutConditions: count.nullable(),
});

const windowSchema = z.strictObject({
  /** How long each side can grow. */
  maxMs: count,
  limitedBy: z.enum(['seven-days', 'previous-version', 'record-start', 'next-edit', 'expiry', 'inherited']),
  /** The windows no longer grow. It does not say that the counts no longer change. */
  closed: z.boolean(),
});

const compared = { window: windowSchema, before: sideSchema, after: sideSchema };
const comparisonSchema = z.union([
  z.strictObject({ state: z.literal('compared'), difference: z.enum(['higher', 'lower', 'unclear']), ...compared }),
  /** `readyInMs`: about how long until both sides reach 10 at the pace so far. */
  z.strictObject({ state: z.literal('too-few'), cause: z.literal('waiting'), readyInMs: count, ...compared }),
  z.strictObject({ state: z.literal('too-few'), cause: z.enum(['before-few', 'after-few', 'slow']), ...compared }),
  /** A first version or a removal where cases exist only with the setting: the one side there is, compared with nothing. */
  z.strictObject({ state: z.literal('not-comparable'), cause: z.literal('new'), window: windowSchema, before: z.null(),
    after: sideSchema }),
  z.strictObject({ state: z.literal('not-comparable'), cause: z.literal('removed'), window: windowSchema, before: sideSchema,
    after: z.null() }),
  z.strictObject({ state: z.literal('not-comparable'), cause: z.enum(['reverted', 'not-in-effect', 'unsupported']) }),
]);

export const changeResultSchema = z.strictObject({
  id: changeId, kind: settingKindSchema,
  /** `id` names the setting within its kind; `title` is its display name. */
  target: z.strictObject({ id: z.string(), title: z.string(), project: projectIdSchema.nullable() }),
  /** When the version in effect first and last changed; for not-in-effect and unsupported, when the edit was made. */
  firstAt: instant, lastAt: instant,
  /** Oldest first. Saves before `firstAt` are included (automations). */
  edits: z.array(editSchema).min(1),
  accuracy: z.enum(['exact', 'approximate']),
  /** How many cases began between the edits grouped into this change, counted on neither side. */
  casesDuring: count,
  /** Each measure of the change, compared before and after it. */
  measures: z.array(z.strictObject({ id: measureIdSchema, comparison: comparisonSchema })).min(1),
  /** Changes of other settings in the same time that could reach the same cases. */
  otherChangeCounts: z.strictObject({ total: count, byKind: z.partialRecord(settingKindSchema, count) }),
});

const caseSchema = z.strictObject({
  ref: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('task'), task: taskIdSchema }),
    z.strictObject({ kind: z.literal('check-item'), task: taskIdSchema, item: z.string() }),
    z.strictObject({ kind: z.literal('request'), task: taskIdSchema, request: z.string() }),
    z.strictObject({ kind: z.literal('automation-run'), automation: z.string(), number: z.number().int().positive() }),
  ]),
  /** The Runs the result rests on. */
  runs: z.array(runIdSchema),
  startedAt: instant,
  /** When the result came out; null with no result. */
  resultAt: instant.nullable(),
  side: z.enum(['before', 'during', 'after']),
  /** Where each measure of the change puts this case. */
  measures: z.array(z.strictObject({
    id: measureIdSchema,
    /** The count of the side the case falls in; null for a case that began during the change. */
    bin: z.enum(['counted', 'open', 'straddled', 'unknownVersion', 'noResult', 'bypassed']).nullable(),
    /** Set only for a counted case: `positive` ones are those the side's `positive` counts. */
    result: z.enum(['positive', 'negative']).nullable(),
  })).min(1),
});

const generated = { scope: analysisChangeResultsScopeSchema, generatedAt: instant };

export const changeResultsViewSchema = z.strictObject({
  head: analysisHeadSchema.extend(generated),
  changes: z.array(changeResultSchema), total: count, cursor: z.string().nullable(),
  /** With a state: the changes of each state, and the period's changes of each kind whichever was chosen. */
  counts: z.strictObject({ states: z.record(z.enum(CHANGE_STATES), count), kinds: z.partialRecord(settingKindSchema, count) }).nullable(),
});

/** `view: dates`: which settings changed when, with nothing counted. */
export const changeDatesViewSchema = changeResultsViewSchema.omit({ counts: true }).extend({
  changes: z.array(changeResultSchema.pick({ id: true, kind: true, target: true, firstAt: true, lastAt: true }).extend({
    /** When each edit that the change history holds was made; empty for a change from before the history. */
    editsInHistory: z.array(instant),
  })),
  /** When the change history began, whichever setting's change it holds first; null while it is empty. */
  historyFrom: instant.nullable(),
});

export const changeResultDetailSchema = z.strictObject({
  head: analysisHeadSchema.pick({ timeZone: true, project: true }).extend(generated),
  change: changeResultSchema,
  /** What each edit changed; a `changes` of null where no change history entry holds it. Null after the first page. */
  editChanges: z.array(z.strictObject({ edit: z.string(), changes: z.array(historyValueSchema).nullable() })).nullable(),
  /** The changes `change.otherChangeCounts` counts, with when their version changed. Null after the first page. */
  otherChanges: z.array(z.strictObject({ id: changeId, kind: settingKindSchema, title: z.string(), at: instant,
    side: z.enum(['before', 'during', 'after']) })).nullable(),
  cases: z.array(caseSchema), total: count, cursor: z.string().nullable(),
});

export function changeState({ measures }: Pick<ChangeResult, 'measures'>): ChangeState {
  const comparisons = measures.map(({ comparison }) => comparison);
  if (comparisons.some(comparison => comparison.state === 'compared' && comparison.difference !== 'unclear')) return 'different';
  if (comparisons.some(comparison => comparison.state === 'too-few' && comparison.cause === 'waiting')) return 'waiting';
  if (comparisons.some(({ state }) => state === 'compared')) return 'unclear';
  return comparisons.some(({ state }) => state === 'too-few') ? 'too-few' : 'not-comparable';
}
export type SettingKind = z.infer<typeof settingKindSchema>;
export type ChangeMeasureId = z.infer<typeof measureIdSchema>;
export type AnalysisChangeResultsScope = z.infer<typeof analysisChangeResultsScopeSchema>;
export type SettingEdit = z.infer<typeof editSchema>;
export type ChangeSide = z.infer<typeof sideSchema>;
export type ChangeWindow = z.infer<typeof windowSchema>;
export type ChangeComparison = z.infer<typeof comparisonSchema>;
export type ChangeResult = z.infer<typeof changeResultSchema>;
export type ChangeCase = z.infer<typeof caseSchema>;
export type AnalysisChangeResultsInput = z.infer<typeof analysisChangeResultsInput>;
export type ChangeResultsView = z.infer<typeof changeResultsViewSchema>;
export type ChangeDatesView = z.infer<typeof changeDatesViewSchema>;
export type ChangeResultDetail = z.infer<typeof changeResultDetailSchema>;
