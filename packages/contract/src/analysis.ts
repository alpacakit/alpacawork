import type { TokenCounters } from './run-contract.js';
import { runBasisSchema, runTestSchema } from './run-summary.js';
import { compactionMetrics } from './agent-context.js';
import { z } from 'zod';
import { projectIdSchema, runIdSchema, taskIdSchema, taskStateSchema } from './fields.js';
import { deliverableId, versionRef } from './deliverables.js';
import { validTimeZone } from './personal-settings.js';
import { analysisFindingRules, analysisSubjectSchema } from '@alpacawork/raw/analysis-subject';
import { ASPECTS, CAUSES, DECISION_CODES, decisionOriginSchema, placedReasonSchema, takenReasonSchema, triggerReasonSchema } from '@alpacawork/raw/reasons';
import { analysisTurnTextSchema, turnKeySchema, turnReasonSchema, turnVerdictSchema } from './history-turns.js';
import {
  ANALYSIS_CHECK_KEY_MAX_LENGTH, ANALYSIS_CHECK_METRICS, ANALYSIS_DIMENSION_AXES, ANALYSIS_DRILL_SOURCES,
  ANALYSIS_DRILL_TABS, ANALYSIS_FAILURE_CAUSES, analysisDrillAllowsMissingSubject, analysisDrillSources,
  ANALYSIS_LIST_ORDERS, ANALYSIS_PERIODS, ANALYSIS_SETS, analysisJudgmentValues, analysisPeriodDays, analysisRecordStart,
  analysisTaskValues, analysisUsageValues, analysisValuesForSet, analysisWaitAges, analysisWaitKinds,
  analysisWaitingValues, addAnalysisDays, countAnalysisDays, analysisWeekday,
  type AnalysisJudgment, type AnalysisPeriod, type AnalysisSet, type AnalysisValue, type AnalysisWaitAge, type AnalysisWaitKind,
} from './analysis-place.js';
export {
  ANALYSIS_PERIODS, ANALYSIS_SETS, analysisJudgmentValues, analysisPeriodDays, analysisRecordStart,
  analysisTaskValues, analysisUsageValues, analysisValuesForSet, analysisWaitAges, analysisWaitKinds,
  analysisWaitingValues, addAnalysisDays, countAnalysisDays, analysisWeekday, analysisTurnTextSchema,
  type AnalysisJudgment, type AnalysisPeriod, type AnalysisSet, type AnalysisValue, type AnalysisWaitAge, type AnalysisWaitKind,
};

export const isAnalysisCause = (key: string): key is (typeof CAUSES)[number] => CAUSES.some(cause => cause === key);

export const analysisDaySchema = z.iso.date();
export const analysisPeriodSchema = z.enum(ANALYSIS_PERIODS);

export const analysisBucketSchema = z.enum(['day', 'week', 'month']);
export const analysisTaskBySchema = z.enum(['model', 'agent', 'project']);
const analysisTallyBySchema = z.enum(['skill', 'tool', 'mcp']);
const analysisAxisBySchema = z.enum(['model', 'effort']);
export const analysisUsageBySchema = z.enum([...analysisTaskBySchema.options, 'effort', 'role', ...analysisTallyBySchema.options]);
export const analysisUsageProjectionSchema = z.enum(['period', 'history', 'breakdown', 'history-breakdown', 'choices', 'operations', 'dimensions', 'cost']);
export type AnalysisTallyBy = z.infer<typeof analysisTallyBySchema>;
export const isAnalysisTallyBy = (by: AnalysisUsageBy | undefined): by is AnalysisTallyBy =>
  analysisTallyBySchema.options.some(option => option === by);
export type AnalysisAxisBy = z.infer<typeof analysisAxisBySchema>;
export const isAnalysisAxisBy = (by: AnalysisUsageBy): by is AnalysisAxisBy => analysisAxisBySchema.options.some(option => option === by);
export const analysisAxisBy = analysisAxisBySchema;
export const analysisSetSchema = z.enum(ANALYSIS_SETS);
export const analysisValueSchema = z.enum([...analysisTaskValues, ...analysisUsageValues, ...analysisJudgmentValues, ...analysisWaitingValues]);

export const scope = {
  project: projectIdSchema.optional(),
  timeZone: z.string().refine(validTimeZone, 'Expected an IANA time zone').optional(),
};
export const dates = z.strictObject({
  period: analysisPeriodSchema.optional(), end: analysisDaySchema.optional(),
  from: analysisDaySchema.optional(), to: analysisDaySchema.optional(),
});
export function validateDates(input: z.infer<typeof dates>, ctx: z.RefinementCtx) {
  const issue = (field: string, message: string) => ctx.addIssue({ code: 'custom', path: [field], message });
  if (input.period ? input.from || input.to : !input.from || !input.to)
    issue('period', 'Choose a period or both from and to dates');
  if (!input.period && input.end) issue('end', 'End requires a period');
  if (input.from && input.to && input.from > input.to) issue('to', 'To must be on or after from');
}
const usageFilters = z.strictObject({
  model: z.string().min(1).optional(), effort: z.string().min(1).optional(), effortMissing: z.boolean().optional(),
});
function validateUsageFilters(input: z.infer<typeof usageFilters>, ctx: z.RefinementCtx) {
  if (input.effort !== undefined && input.effortMissing) {
    ctx.addIssue({ code: 'custom', path: ['effort'], message: 'Choose an effort or filter for unrecorded effort' });
  }
}
export type AnalysisUsageFilters = z.infer<typeof usageFilters>;
export const hasAnalysisUsageFilters = ({ model, effort, effortMissing }: AnalysisUsageFilters) =>
  model !== undefined || effort !== undefined || effortMissing === true;
/** A view of the breakdown alone needs to know which. */
function validateAlone(input: { view?: string | undefined; by?: string | undefined }, ctx: z.RefinementCtx) {
  if ((input.view === 'breakdown' || input.view === 'history-breakdown') && !input.by)
    ctx.addIssue({ code: 'custom', path: ['by'], message: 'This view requires a breakdown' });
}
const analysisPage = { cursor: z.string().min(1).max(2048).optional(), limit: z.number().int().min(1).max(100).optional() };
const checkKey = z.string().min(1).max(ANALYSIS_CHECK_KEY_MAX_LENGTH);
const checkMetric = z.enum(ANALYSIS_CHECK_METRICS);
export const analysisDrillSource = z.enum(ANALYSIS_DRILL_SOURCES);
const drillTab = z.enum(ANALYSIS_DRILL_TABS);
export const analysisFailureCause = z.enum(ANALYSIS_FAILURE_CAUSES);
export const analysisDimensionBy = z.enum(ANALYSIS_DIMENSION_AXES);
export type AnalysisFailureCause = z.infer<typeof analysisFailureCause>;
export type AnalysisDimensionBy = z.infer<typeof analysisDimensionBy>;

export const analysisTasksInput = z.strictObject({
  ...scope, ...dates.shape, bucket: analysisBucketSchema.optional(), by: analysisTaskBySchema.optional(),
  view: z.enum(['breakdown', 'core', 'rework', 'process', 'check', 'waiting', 'cost']).optional(),
  check: checkKey.optional(), ...analysisPage,
}).superRefine(validateDates).superRefine(validateAlone).superRefine((input, ctx) => {
  const { view, check, cursor, limit, bucket, by } = input;
  const issue = (field: string, message: string) => ctx.addIssue({ code: 'custom', path: [field], message });
  if (view && view !== 'breakdown' && (by || bucket)) issue('view', 'The selected view has a fixed projection');
  if ((view === 'check') !== (check !== undefined)) issue('check', 'The check view requires one check key');
  if ((cursor || limit !== undefined) && view !== 'check' && view !== 'breakdown' && !(view === undefined && by))
    issue('cursor', 'Paging applies to the check and breakdown views');
});
export const analysisUsageInput = z.strictObject({
  ...scope, ...dates.shape, ...usageFilters.shape, bucket: analysisBucketSchema.optional(), by: analysisUsageBySchema.optional(),
  view: analysisUsageProjectionSchema.optional(), ...analysisPage,
}).superRefine(validateDates).superRefine(validateUsageFilters).superRefine(validateAlone).superRefine((input, ctx) => {
  const { view, by, bucket, cursor, limit } = input;
  const issue = (field: string, message: string) => ctx.addIssue({ code: 'custom', path: [field], message });
  if (view === 'dimensions' && !analysisDimensionBy.safeParse(by).success)
    issue('by', 'Choose model, skill, effort, agent, tool or mcp');
  if (view === 'choices' && !analysisAxisBySchema.safeParse(by).success)
    issue('by', 'Choose model or effort');
  if (view === 'history-breakdown' && by !== undefined && !isAnalysisAxisBy(by) && !isAnalysisTallyBy(by))
    issue('by', 'Choose model, effort, skill, tool or mcp');
  if ((view === 'dimensions' || view === 'choices') && hasAnalysisUsageFilters(input))
    issue('view', `The ${view} view uses the whole selected cohort`);
  if ((view === 'operations' && by) || ((view === 'operations' || view === 'dimensions' || view === 'choices') && bucket))
    issue('view', 'The selected view has a fixed projection');
  if ((cursor || limit !== undefined) && view !== 'dimensions' && view !== 'choices' && view !== 'breakdown' && !(by !== undefined && (view === undefined || view === 'period' || view === 'history')))
    issue('cursor', 'Paging applies to the dimensions, choices and breakdown views');
});
export const analysisListInput = z.strictObject({
  ...scope, ...dates.shape, ...usageFilters.shape,
  set: analysisSetSchema, by: analysisUsageBySchema.optional(), key: z.string().min(1).max(512).optional(),
  value: analysisValueSchema.optional(), order: z.enum(ANALYSIS_LIST_ORDERS).optional(), text: z.string().trim().min(1).max(200).optional(), ...analysisPage,
  view: z.literal('drilldown').optional(), source: analysisDrillSource.optional(), tab: drillTab.optional(),
  task: taskIdSchema.optional(), check: checkKey.optional(), cause: analysisFailureCause.optional(),
  metric: checkMetric.optional(), subjectMissing: z.boolean().optional(),
  facet: z.string().min(1).max(64).optional(),
  decisionBy: z.enum(['user', 'ai']).optional(), decisionCode: z.enum(DECISION_CODES).optional(),
  decisionCause: z.enum(CAUSES).optional(), decisionAspect: z.enum(ASPECTS).optional(),
}).superRefine(validateDates).superRefine(validateUsageFilters).superRefine((input, ctx) => {
  const issue = (field: string, message: string) => ctx.addIssue({ code: 'custom', path: [field], message });
  const { source, tab = 'tasks', task, check, cause, metric, facet, by, key,
    decisionBy, decisionCode, decisionCause, decisionAspect } = input;
  const decisionFilters = decisionBy || decisionCode || decisionCause || decisionAspect;
  if (input.view === 'drilldown') {
    const selection = source && analysisDrillSources[source];
    if (!selection || input.set !== selection.set) issue('source', 'Choose a drill-down source belonging to the selected set');
    if (input.value) issue('value', 'Use a drill-down selection or a named task value');
    if (tab !== 'tasks' && (input.order || input.text)) issue(input.order ? 'order' : 'text', 'The order and the search apply to lists of tasks');
    if ((by || key || source === 'dimensionAcceptance') && (!selection?.axis || !analysisDimensionBy.safeParse(by).success || !key))
      issue('by', 'Choose a supported dimension and its row key');
    if (facet && !selection?.facets?.includes(facet)) issue('facet', 'Choose a category belonging to the selected source');
    if (source === 'decisions' ? !decisionBy : decisionFilters) issue('decisionBy', 'Select who made the decisions');
    if (cause && source !== 'runFailures') issue('cause', 'A failure cause applies to Run failures');
    if ((check || metric) && !selection?.checkFilters) issue('check', 'Check filters apply to check NG');
    if (selection && !selection.tabs.includes(tab)) issue('tab', 'This tab is unavailable for the selected source');
    if (input.subjectMissing && !analysisDrillAllowsMissingSubject(tab))
      issue('subjectMissing', 'Subject filtering applies to check history');
    if (hasAnalysisUsageFilters(input) && !selection?.runFilters)
      issue('cause', 'Run filters apply to Run failures');
    return;
  }
  if (source || input.tab || task || check || cause || metric || facet || decisionFilters || input.subjectMissing) issue('view', 'Use the drilldown view with drill-down filters');
  if (!input.by && input.key) issue('key', 'A key requires a breakdown');
  if (input.by && !input.key && !isAnalysisTallyBy(input.by))
    issue('key', 'Model, effort, role, agent and project breakdowns require a row key');
  if (input.set !== 'used' && input.by && !analysisTaskBySchema.safeParse(input.by).success)
    issue('by', 'This breakdown applies to AI usage');
  if (input.set !== 'used' && hasAnalysisUsageFilters(input)) issue('model', 'Model and effort filters apply to AI usage');
  if (input.value && !analysisValuesForSet(input.set).some(value => value === input.value))
    issue('value', 'Choose a value for this set');
  if (input.value === 'calls' && !isAnalysisTallyBy(input.by)) issue('value', 'Calls require a skill, tool or MCP breakdown');
});
export const analysisTaskInput = z.strictObject({ ...scope, task: taskIdSchema });

export const analysisTurnBySchema = z.enum(['model', 'effort', 'role', 'agent', 'project', 'decision', 'skill', 'mcp']);
export const analysisTurnRoleSchema = z.enum(['owner', 'member', 'coordinator']);
export const analysisTurnValueSchema = z.enum(['tokens', 'output', 'runMs', 'wall', 'launches']);
export const analysisTurnTakenSchema = z.enum([...DECISION_CODES, 'none', 'unknown']);
const turnPaging = { cursor: z.string().min(1).max(2048).optional(), limit: z.number().int().min(1).max(100).optional() };
const turnScope = { ...scope, task: taskIdSchema.optional(), scope: z.enum(['self', 'subtree']).optional() };
const turnListFields = {
  ...dates.shape, ...usageFilters.shape,
  role: analysisTurnRoleSchema.optional(), minTokens: z.number().int().nonnegative().optional(),
  skill: z.string().min(1).optional(), mcp: z.string().min(1).optional(),
  decision: analysisTurnTakenSchema.optional(), reason: turnReasonSchema.optional(),
  by: analysisTurnBySchema.optional(), key: z.string().min(1).max(512).optional(), value: analysisTurnValueSchema.optional(),
};
export const analysisTurnsInput = z.strictObject({
  ...turnScope, ...turnPaging, ...turnListFields,
  turn: turnKeySchema.optional(), job: z.string().min(1).max(512).optional(), view: z.literal('activity').optional(),
}).superRefine((input, ctx) => {
  const issue = (field: string, message: string) => ctx.addIssue({ code: 'custom', path: [field], message });
  if (input.scope && !input.task) issue('scope', 'Scope requires a task');
  if (input.view && (input.turn || input.job || input.cursor || input.limit !== undefined ||
    Object.keys(turnListFields).some(key => !(key in dates.shape) && input[key as keyof AnalysisTurnsInput] !== undefined)))
    issue('view', 'The activity view takes only date and scope filters');
  if (input.turn) {
    const filter = Object.keys(turnListFields).find(key => input[key as keyof AnalysisTurnsInput] !== undefined);
    if (filter) issue(filter, 'List filters cannot be used with a turn');
    if (input.job && (input.cursor || input.limit !== undefined)) issue('job', 'Read one request or a page of work');
    return;
  }
  if (input.job) issue('job', 'A job requires a turn');
  if (input.period || input.from || input.to || input.end) validateDates(input, ctx);
  if (input.key && !input.by) issue('key', 'A key requires a breakdown');
  validateUsageFilters(input, ctx);
});

const count = z.number().int().nonnegative();
const measurement = z.number().nonnegative();
const share = z.number().min(0).max(1).nullable();
const days = z.strictObject({ from: analysisDaySchema, to: analysisDaySchema });
export const analysisHeadSchema = z.strictObject({
  timeZone: z.string(), today: analysisDaySchema, firstDay: analysisDaySchema.nullable(), project: projectIdSchema.nullable(),
  period: days, previous: days.nullable(),
});

const turnTokensSchema = z.strictObject({ input: count, output: count, cacheRead: count, cacheWrite: count });
export const analysisTurnUsageSchema = z.strictObject({
  launches: count, runMs: count, tokens: turnTokensSchema.nullable(), tokensUnknown: count, live: count,
});
/** History can place unlinked records on its visual timeline. Analysis uses recorded relationships only. */
export const turnLinkSchema = z.enum(['request', 'caller', 'return', 'time']);
export type TurnLink = z.infer<typeof turnLinkSchema>;
const analysisTurnLinkSchema = z.enum(['request', 'caller', 'return', 'input', 'unknown']);
export type AnalysisTurnLink = z.infer<typeof analysisTurnLinkSchema>;
const turnAttribution = z.enum(['assigned', 'merged', 'unknown']);
const turnTakenCounts = z.record(analysisTurnTakenSchema, count);
const turnInstant = z.iso.datetime({ offset: true });
const turnExcerpt = z.strictObject({ words: z.string(), more: z.boolean() });
const turnOrigin = z.enum(['message', 'request', 'answer']);
const turnModel = z.strictObject({ agent: z.string(), model: z.string(), effort: z.string().nullable() });
const turnReply = turnExcerpt.extend({ task: taskIdSchema, at: turnInstant, id: z.string(), run: runIdSchema,
  kind: z.enum(['message', 'report', 'review', 'question']) });
const analysisTurnRowSchema = z.strictObject({
  task: taskIdSchema, project: projectIdSchema, title: z.string(), turn: turnKeySchema,
  from: turnInstant, resultAt: turnInstant.nullable(), origin: turnOrigin, ...turnExcerpt.shape,
  owner: turnModel.nullable(), launches: count, runMs: count, wall: count.nullable(), tokens: count.nullable(), tokenParts: turnTokensSchema.nullable(),
  tokensUnknown: count, live: count, verdicts: z.array(turnVerdictSchema.pick({ code: true, cause: true })),
  reasons: z.array(turnReasonSchema),
});
const analysisTurnCountsSchema = z.strictObject({
  turns: count, unanswered: count, oneRun: count, wallMedianMs: measurement.nullable(), tokensMedian: measurement.nullable(),
  taken: turnTakenCounts, usage: analysisTurnUsageSchema, merged: analysisTurnUsageSchema.nullable(), unknown: analysisTurnUsageSchema.nullable(),
});
export const analysisTurnsListSchema = z.strictObject({
  head: analysisHeadSchema, counts: analysisTurnCountsSchema,
  breakdown: z.strictObject({ by: analysisTurnBySchema, usesUnknown: count.optional(), rows: z.array(z.strictObject({
    key: z.string(), label: z.string(), turns: count, tokens: count.nullable(), oneRun: count,
    tokensMedian: measurement.nullable(), taken: turnTakenCounts,
  })) }).nullable(),
  rows: z.array(analysisTurnRowSchema).nullable(), total: count, cursor: z.string().nullable(),
});
const turnRun = z.strictObject({ id: runIdSchema, task: taskIdSchema.nullable(), request: z.string(),
  role: analysisTurnRoleSchema, ...turnModel.shape, state: z.string(), startedAt: turnInstant.nullable(), endedAt: turnInstant.nullable(),
  usage: analysisTurnUsageSchema, attribution: turnAttribution, link: analysisTurnLinkSchema, includesEarlier: z.boolean(),
  returns: z.array(z.string()),
});
const turnRequest = turnExcerpt.extend({ id: z.string(), task: taskIdSchema, at: turnInstant, placed: placedReasonSchema.optional() });
const turnRecord = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('run'), run: turnRun }),
  z.strictObject({ type: z.literal('request'), request: turnRequest }),
  z.strictObject({ type: z.literal('reply'), reply: turnReply }),
  z.strictObject({ type: z.literal('decision'), id: z.string(), at: turnInstant, taken: takenReasonSchema, origin: decisionOriginSchema, run: runIdSchema, attribution: turnAttribution }),
]);
export const analysisTurnDetailSchema = z.strictObject({
  turn: turnKeySchema, from: turnInstant, origin: turnOrigin, text: z.string().nullable(), resultAt: turnInstant.nullable(),
  wall: count.nullable(), usage: analysisTurnUsageSchema, records: z.array(turnRecord), total: count, cursor: z.string().nullable(),
});
export const analysisTurnsViewSchema = z.union([analysisTurnsListSchema, analysisTurnDetailSchema, analysisTurnTextSchema]);
export type AnalysisTurnsInput = z.infer<typeof analysisTurnsInput>;
export type AnalysisTurnListInput = Omit<AnalysisTurnsInput, 'turn' | 'job'>;
export type AnalysisTurnInput = Pick<AnalysisTurnsInput, keyof typeof turnScope | keyof typeof turnPaging | 'job'> & { turn: string };
export type AnalysisTurnRole = z.infer<typeof analysisTurnRoleSchema>;
export type AnalysisTurnsView = z.infer<typeof analysisTurnsViewSchema>;
export type AnalysisTurnsList = z.infer<typeof analysisTurnsListSchema>;
export type AnalysisTurnDetail = z.infer<typeof analysisTurnDetailSchema>;
export type AnalysisTurnUsage = z.infer<typeof analysisTurnUsageSchema>;
export type AnalysisTurnRow = z.infer<typeof analysisTurnRowSchema>;
export type AnalysisTurnCounts = z.infer<typeof analysisTurnCountsSchema>;
/** The first day a chart draws: the record's first, or the chosen span's when the record is shorter, so a chart always
 * shows every day of the span. */
export const analysisChartStart = (head: { firstDay: string | null; today: string; period: { from: string } }) => {
  const first = analysisRecordStart(head);
  return head.period.from < first ? head.period.from : first;
};

const pair = <T extends z.ZodType>(value: T) => z.strictObject({ value, previous: value.nullable() });
const point = days.extend({ complete: z.boolean() });
const series = <T extends z.ZodType>(point: T) => z.strictObject({
  bucket: analysisBucketSchema,
  points: z.array(point),
});
const model = z.strictObject({ name: z.string(), effort: z.string().nullable() });
const group = { key: z.string(), label: z.string() };
const breakdownRow = { ...group, model: model.optional() };
const viewPage = { total: count, cursor: z.string().nullable() };
const times = z.strictObject({ review: count, answer: count, ai: count, other: count });
export const analysisUserWaitMs = (time: Pick<z.infer<typeof times>, 'review' | 'answer'>): number =>
  time.review + time.answer;
export const analysisTimeMs = (time: z.infer<typeof times>): number =>
  analysisUserWaitMs(time) + time.ai + time.other;

/** A per-accepted-task value is absent when the span has no accepted tasks. */
export const perAcceptedTask = (amount: number, accepted: number): number | null =>
  accepted ? amount / accepted : null;

const tallied = z.strictObject({ runs: count, of: count, since: analysisDaySchema });
const tallyTool = z.strictObject({ name: z.string(), calls: count });
const counted = z.strictObject({ calls: count, launches: count });

/** `doneUnaccepted`: done by its owner without the user's acceptance; not among the finished (accepted or stopped). */
export const analysisTaskCountsSchema = z.strictObject({
  passed: count, reworked: count, stopped: count, doneUnaccepted: count, accepted: count, finished: count, share,
});
/**
 * The time the user was waited on (time.review and time.answer, the `--value you` of a list), by where the user was:
 * treated as away, on other tasks, or free for this one.
 */
const waits = z.strictObject({ away: count, otherTasks: count, thisTask: count });
/**
 * The answered items of the user's questions, by how each was answered (the kinds of the answer's recorded parts):
 * one of its choices (`choice`; `recommended`, the recommended one), none of them with words of the user's own
 * (`other`), stop the task (`stop`), or no choice named (`unmatched`). `recommendable`: items whose asker recommended
 * one of the choices. Answered questions with no parts recorded are not counted.
 */
const answerItems = z.strictObject({ total: count, choice: count, recommended: count, recommendable: count,
  other: count, stop: count, unmatched: count });
const decisionCounts = z.strictObject({
  taken: z.array(z.strictObject({ kind: z.enum(DECISION_CODES), count })),
  causes: z.array(z.strictObject({ kind: z.enum(CAUSES), count })),
  aspects: z.array(z.strictObject({ kind: z.enum(ASPECTS), count })),
});
// Only recorded or confirmed decisions enter the denominator. Coverage of unclassified follow-ups is separate.
const decisions = decisionCounts.extend({ total: count, unclassifiedInstructions: count,
  by: z.strictObject({ user: decisionCounts, ai: decisionCounts }) });
const clues = {
  waits, answerItems, decisions,
  /** Questions to the user withdrawn by an instruction that came in place of an answer. */
  questionsReplaced: count,
};
const roundSum = z.strictObject({ ms: count, tokens: count });
export const analysisAcceptedTotalsSchema = z.strictObject({
  leadMedianMs: measurement.nullable(), submits: count, questions: count, deliverablePrs: count, time: times, ...clues,
  /**
   * Accepted tasks with no question to the user besides those asking to take a result (`noQuestions`), and of those,
   * the ones accepted without rework (`passedNoQuestions`).
   */
  noQuestions: count, passedNoQuestions: count,
  /**
   * The accepted tasks' time from request to acceptance and the tokens of their Runs, split into each task's first review
   * round and the rounds after it (the work redone and waited on after the first review; `analysis task` rounds).
   */
  rounds: z.strictObject({ first: roundSum, later: roundSum }),
});
export const analysisJudgmentCountsSchema = z.strictObject({ answers: count, accepts: count, sendBacks: count, stops: count });
export type AnalysisJudgmentCounts = z.infer<typeof analysisJudgmentCountsSchema>;
const waitingForUser = z.strictObject({ review: count, answer: count });
const waitAges = z.strictObject({ under1Day: count, from1To3Days: count, from3To7Days: count, atLeast7Days: count });
export type AnalysisWaitingCounts = z.infer<typeof waitingForUser>;
export type AnalysisWaitAgeCounts = z.infer<typeof waitAges>;
const waitingSnapshot = { waitingForUser, waitAges };
const taskTotals = { counts: analysisTaskCountsSchema, accepted: analysisAcceptedTotalsSchema, judgments: analysisJudgmentCountsSchema, ...waitingSnapshot };
const tasksBreakdown = z.strictObject({
  by: analysisTaskBySchema,
  rows: z.array(z.strictObject({ ...breakdownRow, noOwnerRun: z.literal(true).optional(), finished: count, accepted: count, passed: count, share,
    leadMedianMs: measurement.nullable(), submitsPerAccepted: measurement.nullable() })),
  ...viewPage,
});
const analysisWorkSchema = z.strictObject({
  id: taskIdSchema, title: z.string(), state: taskStateSchema,
  analysisSubject: analysisSubjectSchema, userTurn: z.boolean(),
});
export type AnalysisWork = z.infer<typeof analysisWorkSchema>;

export const analysisTasksViewSchema = z.strictObject({
  head: analysisHeadSchema, counts: pair(analysisTaskCountsSchema), accepted: pair(analysisAcceptedTotalsSchema),
  judgments: pair(analysisJudgmentCountsSchema),
  /** Counts at the end of each span or bucket (as of now for today), by wait kind and by elapsed wait. */
  waitingForUser: pair(waitingForUser), waitAges: pair(waitAges),
  ever: z.strictObject(taskTotals).nullable(),
  series: series(point.extend(taskTotals)).optional(), grass: z.strictObject({ from: analysisDaySchema, finished: z.array(count) }).optional(),
  breakdown: tasksBreakdown.nullable(),
  /** Analysis and improvement work open now in the project scope, regardless of the selected dates. */
  activeWork: z.array(analysisWorkSchema),
  /**
   * As of the read, whatever the period: the requested tasks open now (with no acceptance, stop or owner's done yet, or
   * reopened after one, counted from that end), and the time they have waited for the user
   * so far (review and answer, as `time` counts them, a wait still open running to now) with where the user was.
   */
  unfinished: z.strictObject({ tasks: count, time: z.strictObject({ review: count, answer: count }), waits }),
});
const fraction = z.strictObject({ numerator: count, denominator: count, value: measurement.nullable() });
const average = z.strictObject({ total: count, perTask: measurement.nullable() });
const coreTrend = z.strictObject({
  withoutCorrection: fraction, withoutChoiceOrCorrection: fraction,
  tokensPerTask: fraction, thisTaskWaitMsPerTask: fraction,
});
/** Core measurements all use the same first-accepted task cohort. Child work belongs to its analysis unit. */
const coreTotals = z.strictObject({
  accepted: count, stopped: count,
  withoutChoiceOrCorrection: count, withChoiceWithoutCorrection: count, corrected: count, sentBack: count,
  withoutQuestionsOneSubmission: count,
  withoutCorrectionRate: fraction, withoutChoiceOrCorrectionRate: fraction,
  tokens: z.strictObject({ first: average, later: average, total: average }),
  time: z.strictObject({ aiMs: average, thisTaskWaitMs: average, awayWaitMs: count, otherTasksWaitMs: count }),
});
export const analysisTasksCoreViewSchema = z.strictObject({
  head: analysisHeadSchema, counts: pair(coreTotals), activeWork: z.array(analysisWorkSchema),
  daily: z.array(coreTotals.extend({ day: analysisDaySchema, rolling7: coreTrend })),
  /** What `rolling7` was seven days before the last day, also when the period starts after it. */
  weekBefore: coreTrend,
});
export type AnalysisTasksCoreView = z.infer<typeof analysisTasksCoreViewSchema>;

const dollars = z.number().nonnegative();
/** Who spent it: the owner, a member that reviewed, or any other member. */
const roleCosts = z.strictObject({ owner: dollars, worker: dollars, reviewer: dollars });
/**
 * `median`: one accepted task's cost, over those whose every Run has a price; `unpriced`: the others, left out of `roles` too.
 * `unrecorded`: those with a Run that worked for a minute or more and left no usage, so that its cost is missing.
 */
const acceptedCost = z.strictObject({ accepted: count, unpriced: count, unrecorded: count, median: dollars.nullable(), roles: roleCosts });
/**
 * What one accepted task took over some days: medians of its cost (those without a price left out), its AI time and its tokens.
 * `models`: the share of a task's cost each model took, averaged over the tasks that have a cost, so a large task weighs
 * no more than a small one; it follows `perTask.models`, and is null when no task has a cost.
 */
const perTaskDays = z.strictObject({
  from: analysisDaySchema, to: analysisDaySchema, /** Whether the record holds the whole of the days. */ complete: z.boolean(),
  accepted: count, withoutCorrection: count,
  cost: dollars.nullable(), aiMs: measurement.nullable(), tokens: measurement.nullable(), models: z.array(z.number().min(0)).nullable(),
});
export const analysisTasksCostViewSchema = z.strictObject({
  head: analysisHeadSchema, counts: pair(acceptedCost),
  daily: z.array(acceptedCost.extend({ day: analysisDaySchema })),
  /** The median AI time of the period's accepted tasks. */
  aiMsMedian: measurement.nullable(),
  /**
   * One accepted task's figures over time. `day`: each day of the period, over the seven days to it. `week`: whole weeks
   * back from the last day; `month`: calendar months. Both hold at least two, so the last has one to be read against.
   */
  perTask: z.strictObject({ models: z.array(z.string()), day: z.array(perTaskDays), week: z.array(perTaskDays), month: z.array(perTaskDays) }),
});
export type AnalysisTasksCostView = z.infer<typeof analysisTasksCostViewSchema>;

/**
 * What every Run started on some days came to. `cost`: at model prices, the Runs without one left out; null when none has one. `outputMs`: the run
 * time of the Runs whose tokens are recorded, which wrote `output`; `runMs` also has the time of the others, those still running included.
 * `unpriced`, `unrecorded`: the Runs `cost` does not hold, as `analysisUsageCostViewSchema` counts them.
 */
const usageDays = z.strictObject({
  from: analysisDaySchema, to: analysisDaySchema, /** Whether the record holds the whole of the days. */ complete: z.boolean(),
  cost: dollars.nullable(), unpriced: count, unrecorded: count,
  runMs: measurement, tokens: count, output: count, outputMs: measurement,
});
/** What Runs used: their tokens, both cache counters included, and those tokens at model prices. */
const spent = z.strictObject({ cost: dollars, tokens: count });
const spentPart = z.strictObject({ roles: z.strictObject({ owner: spent, worker: spent, reviewer: spent }), total: spent });
/**
 * Every Run started in the period, whatever became of its task; `unpriced` counts those with no price, whose tokens are
 * left out too, `unrecorded` those of a minute or more with no usage.
 */
export const analysisUsageCostViewSchema = z.strictObject({
  head: analysisHeadSchema, total: spent, unpriced: count, unrecorded: count,
  /** Whole weeks back from the last day; `models[].weeks` follows them. */
  weeks: z.array(z.strictObject({ from: analysisDaySchema, to: analysisDaySchema })),
  models: z.array(spentPart.extend({ model: z.string(), weeks: z.array(dollars),
    efforts: z.array(spentPart.extend({ effort: z.string().nullable() })),
    tasks: z.array(spentPart.extend({ task: taskIdSchema, title: z.string() })) })),
  /**
   * The tokens of the same Runs, cache included and with or without a price, the most used model first. `daily`: each day
   * of the period. `tasks`: the top-level tasks the model worked on.
   */
  tokens: z.strictObject({ total: count,
    models: z.array(z.strictObject({ model: z.string(), total: count, tasks: count, daily: z.array(count) })) }),
  /** The same Runs over time. `day`: each day of the period. `week`: whole weeks back from the last day; `month`: calendar months; at least two of each. */
  totals: z.strictObject({ day: z.array(usageDays), week: z.array(usageDays), month: z.array(usageDays) }),
});
export type AnalysisUsageCostView = z.infer<typeof analysisUsageCostViewSchema>;

export const analysisSendBackBuckets = [
  'oneSubmission', 'multipleSubmissions', 'once', 'twice', 'threeOrMore', 'noSubmission', 'noResubmission',
] as const;
export type AnalysisSendBackBucket = typeof analysisSendBackBuckets[number];
export const analysisSendBackFrequencies = ['zero', 'one', 'multiple'] as const;
export type AnalysisSendBackFrequency = typeof analysisSendBackFrequencies[number];
const sendBackCost = z.strictObject({
  tasks: count, events: count, tokens: average, aiMs: average, elapsedMedianMs: measurement.nullable(),
});
const questionCounts = z.strictObject({
  closed: count, open: count,
  corrected: z.strictObject({ questions: count, tasks: count, direct: count, relayed: count, unknownSource: count, accept: count, choose: count }),
  normal: count, replaced: z.strictObject({ questions: count, tasks: count }), withdrawn: count,
  response: z.strictObject({ count, medianMs: measurement.nullable(), within30Minutes: count, within30MinutesMedianMs: measurement.nullable() }),
});
const recommendationRates = z.strictObject({ identified: fraction, all: fraction, unidentified: count });
export const analysisTasksReworkViewSchema = z.strictObject({
  head: analysisHeadSchema,
  sendBacks: z.strictObject({
    accepted: count, all: sendBackCost,
    multipleTokenShare: fraction, multipleAiShare: fraction,
    afterAcceptance: count,
    /** Cost groups by the number of send-backs before first acceptance (zero, one, two or more). */
    frequency: z.record(z.enum(analysisSendBackFrequencies), sendBackCost),
    buckets: z.record(z.enum(analysisSendBackBuckets), sendBackCost),
  }),
  decisions: z.strictObject({ user: decisionCounts }),
  questions: questionCounts, recommendations: recommendationRates,
  daily: z.array(z.strictObject({
    day: analysisDaySchema, accepted: count,
    sentBackOnce: count, sentBackMultiple: count,
    questions: questionCounts, recommendations: recommendationRates, rolling7: recommendationRates,
  })),
});
export type AnalysisTasksReworkView = z.infer<typeof analysisTasksReworkViewSchema>;

export const analysisUsageCountsSchema = z.strictObject({
  launches: count, runMs: count, live: count, newConversations: count,
  tokens: z.strictObject({ output: count, input: count, cache: count }), tokensUnknown: count, tasks: count,
  wasted: z.strictObject({ stopped: count, stalled: count }),
});
/** Present Run counters in the analysis categories, which combine cache reads and writes. */
export function analysisTokenParts(counters: TokenCounters | null): AnalysisUsageCounts['tokens'] {
  return { output: counters?.output ?? 0, input: counters?.input ?? 0,
    cache: counters ? counters.cacheRead + counters.cacheWrite : 0 };
}

export const analysisTokenTotal = ({ output, input, cache }: AnalysisUsageCounts['tokens']): number =>
  output + input + cache;
const usageHistoryBreakdown = z.strictObject({
  by: analysisUsageBySchema, since: analysisDaySchema.nullable(),
  /** The launch filters the numbers were counted under. */
  filters: z.strictObject({ model: z.string().nullable(), effort: z.string().nullable(), effortMissing: z.boolean() }),
  counted: pair(counted).nullable(),
  /**
   * Models, efforts, skills, tools and MCP: every name counted on the chart's days (`rows` count the selected days), the most counted first, with its
   * count over them (`total`) and over the selected period (`period`); and each bin's count (null before counting began) with its nonzero [name index, count] pairs. A
   * model or effort counts launches (`calls` null), and is its `value` in a filter (null: no effort recorded). A skill
   * counts once for each launch that used it, so a bin's names add up to its `calls`.
   */
  groups: z.array(z.strictObject({ ...group, value: z.string().nullable().optional(), total: count, period: count })).nullable(),
  series: z.array(point.extend({ calls: count.nullable(), launches: count, counts: z.array(z.tuple([count, count.positive()])) }).nullable()).nullable(),
});
const usageBreakdown = usageHistoryBreakdown.extend({
  rows: z.array(z.strictObject({ ...group, model: z.strictObject({ name: z.string() }).optional(),
    effort: z.string().nullable().optional(), counts: analysisUsageCountsSchema, calls: count.nullable() })),
  ...viewPage,
});
const usageChoice = z.strictObject({ ...group, value: z.string().nullable(), launches: count });
export const analysisUsageViewSchema = z.strictObject({
  head: analysisHeadSchema, counts: pair(analysisUsageCountsSchema), ever: analysisUsageCountsSchema.nullable(),
  series: series(point.extend({ counts: analysisUsageCountsSchema })).optional(),
  breakdown: usageBreakdown.nullable(),
});
/** With `--view breakdown`: the head (its days) and the one breakdown, without the totals and trends around it. */
export const analysisTasksBreakdownViewSchema = z.strictObject({ head: analysisHeadSchema, breakdown: tasksBreakdown });
export const analysisUsageBreakdownViewSchema = z.strictObject({ head: analysisHeadSchema, breakdown: usageBreakdown });
/** With `--view history-breakdown`: whole-record stacked trends and per-group totals without breakdown rows. */
export const analysisUsageHistoryBreakdownViewSchema = z.strictObject({ head: analysisHeadSchema, breakdown: usageHistoryBreakdown });
/** With `--view choices`: paged model or effort filter choices with launch counts only. */
export const analysisUsageChoicesViewSchema = z.strictObject({
  head: analysisHeadSchema, by: analysisAxisBySchema, choices: z.array(usageChoice), ...viewPage,
});

const taskEnds = {
  finishedAt: z.iso.datetime({ offset: true }).nullable(),
  /** When its owner reported it done, for a task done without the user's acceptance (its outcome and finishedAt are null). */
  doneAt: z.iso.datetime({ offset: true }).optional(),
};
/** Of the task and those under it, from its request to its acceptance or so far, in dollars; null when a Run has no known price. */
const taskCost = measurement.nullable();
const unitRow = z.strictObject({
  id: taskIdSchema, title: z.string(), project: projectIdSchema, outcome: z.enum(['passed', 'reworked', 'stopped']).nullable(),
  ...taskEnds, value: measurement.nullable(),
});
export const analysisListRowSchema = unitRow.extend({ cost: taskCost });
export const analysisUnitListSchema = z.strictObject({
  head: analysisHeadSchema, total: count, rows: z.array(analysisListRowSchema), cursor: z.string().nullable(),
});
export const analysisUnitValuesSchema = z.strictObject({
  head: analysisHeadSchema, unit: unitRow.extend({ requestedAt: z.iso.datetime({ offset: true }), asked: taskIdSchema }),
  band: z.array(z.strictObject({ from: z.iso.datetime({ offset: true }), to: z.iso.datetime({ offset: true }),
    kind: z.enum(['doing', 'yours', 'paused']) })),
  marks: z.array(z.strictObject({ at: z.iso.datetime({ offset: true }), kind: z.enum(['instruction', 'sendBack']) })),
  time: times, submits: count, questions: count,
  sendBacks: count, instructionsAtReview: count, instructionsAfterAccept: count, instructionsDuringWork: count,
  answers: count, workers: count, children: count, usage: analysisUsageCountsSchema, ...clues,
  /**
   * Its review rounds in order: the work up to one review (a submit for review or a question asking to take a result) and
   * the wait until the user answered, withdrew or sent it back; the last runs to its end (or now). `tokens`: of the Runs
   * of it and under it that started in the round.
   */
  rounds: z.array(z.strictObject({ from: z.iso.datetime({ offset: true }), to: z.iso.datetime({ offset: true }), ms: count, tokens: count })),
  models: z.array(z.strictObject({ ...group, model, launches: count, runMs: count, output: count })),
  deliverablePrs: z.array(z.string()), skills: z.array(z.string()), tools: z.array(tallyTool), tallied,
});

export type AnalysisBucket = z.infer<typeof analysisBucketSchema>;
export type AnalysisDays = z.infer<typeof days>;
export type AnalysisHead = z.infer<typeof analysisHeadSchema>;
export type AnalysisTaskBy = z.infer<typeof analysisTaskBySchema>;
export type AnalysisModel = z.infer<typeof model>;
export type AnalysisUsageBy = z.infer<typeof analysisUsageBySchema>;
export type AnalysisTasksInput = z.infer<typeof analysisTasksInput>;
export type AnalysisUsageInput = z.infer<typeof analysisUsageInput>;
export type AnalysisListInput = z.infer<typeof analysisListInput>;
export type AnalysisTasksBreakdownView = z.infer<typeof analysisTasksBreakdownViewSchema>;
export type AnalysisUsageBreakdownView = z.infer<typeof analysisUsageBreakdownViewSchema>;
export type AnalysisUsageHistoryBreakdownView = z.infer<typeof analysisUsageHistoryBreakdownViewSchema>;
export type AnalysisUsageChoicesView = z.infer<typeof analysisUsageChoicesViewSchema>;
export type AnalysisUsageChoice = z.infer<typeof usageChoice>;
export type AnalysisTaskInput = z.infer<typeof analysisTaskInput>;
export type AnalysisTaskCounts = z.infer<typeof analysisTaskCountsSchema>;
export type AnalysisAcceptedTotals = z.infer<typeof analysisAcceptedTotalsSchema>;
export type AnalysisUsageCounts = z.infer<typeof analysisUsageCountsSchema>;
export type AnalysisTasksView = z.infer<typeof analysisTasksViewSchema>;
export type AnalysisUsageView = z.infer<typeof analysisUsageViewSchema>;
export type AnalysisListRow = z.infer<typeof analysisListRowSchema>;
export type AnalysisUnitList = z.infer<typeof analysisUnitListSchema>;
export type AnalysisUnitValues = z.infer<typeof analysisUnitValuesSchema>;

/*
 * The timeline of one task (`analysis trace`), the findings read from it (`analysis findings`) and the situation at one
 * instant (`analysis at`).
 */
const instant = z.iso.datetime({ offset: true });
const runId = z.string().regex(/^R[1-9]\d*$/);
const taskOnly = taskIdSchema.refine(id => /^T[1-9]\d*$/.test(id), 'Expected a task ID (T<number>)');
/**
 * Which lanes, spans and marks a trace lists: `self` the task's own, `subtree` with every task under it. The breakdown,
 * the waits and the findings always read the whole subtree.
 */
export const analysisTraceScopeSchema = z.enum(['self', 'subtree']);
export const analysisSpanKinds = ['task-state', 'question', 'queued', 'run', 'thinking', 'step'] as const;
export const analysisMarkKinds = ['instruction', 'answer', 'question-withdrawn', 'report', 'assigned', 'moved', 'values-changed',
  'compacted', 'command-stopped', 'condition-change', 'test', 'produced'] as const;
/** Non-overlapping parts of the wall time, in the order an instant is given to the first that holds (they sum to `wall`). */
export const analysisBreakdownKeys = ['owner-working', 'member-working', 'child-working', 'held', 'waiting-answer', 'waiting-review',
  'queued', 'idle'] as const;
export { analysisFindingRules };
export type AnalysisFindingRule = typeof analysisFindingRules[number];
/**
 * What each rule finds, and what its finding's `at`, `durationMs` and `count` are: the one wording the command help and
 * the reference give.
 */
export const ANALYSIS_FINDING_RULE_MEANINGS: Readonly<Record<AnalysisFindingRule, string>> = {
  'long-wait': 'a question (to anyone) open while no AI of the task or under it ran; at: when it was asked, durationMs: that time',
  'repeated-question': 'one task asking about the same pull request (with its repository when a link names one), or with the same choices, ' +
    'again and again; at: the first, durationMs: the time they were open, count: how many',
  'long-step': 'a step this long, or 3 times the median of its fingerprint and at least 30 seconds (a sub-agent judged by its own steps); ' +
    'at: its start, durationMs: its length',
  'limit-hit': 'a command the Run\'s manager stopped at the command time limit; at: when it started, durationMs: the limit',
  'repeated-failure': 'one command failing with the same whole output again and again in a row (writes between allowed); ' +
    'at: the first, durationMs: their time together, count: how many',
  'same-result': 'one read or command known to have succeeded, again with the same whole output and no write between (an edit, ' +
    'or a command that writes or may write); a repeated task get or git status included; at: the first, durationMs: their time, count: how many',
  'fan-out': 'one fingerprint with differing arguments many times in one Run (one by one where one read could do); at: the first, ' +
    'durationMs: their time, count: how many',
  'queue-wait': 'a Run that waited this long before it started; at: when it was made, durationMs: the wait',
  'failed-run': 'a Run that failed or was stopped, with the Run that took its place; at: its start, durationMs: its length',
  'large-output': 'a single tool result of at least this many characters, including reported omissions; count: characters returned',
  'same-test-same-commit': 'the same test command in multiple Runs with the same observed commit and tracked diff in a directory reported by the tool or given as an absolute command path; count: Runs',
  rework: 'recorded fixes, redos or dropped results, or rework visible from a user review without a recorded cause',
  idle: 'a stretch this long with nothing running, queued, asked or in review in the task or under it; at: its start, durationMs: its length',
};
/**
 * Why a Run has no step times: its agent's output names no steps alpacawork reads (`provider-unsupported`), or its
 * times were not kept (`missing-step-times`).
 */
export const analysisStepsMissingSchema = z.enum(['provider-unsupported', 'missing-step-times']);
export const ANALYSIS_STEPS_MISSING_MEANINGS: Readonly<Record<z.infer<typeof analysisStepsMissingSchema>, string>> = {
  'provider-unsupported': 'the Run\'s agent output names no steps alpacawork reads',
  'missing-step-times': 'the Run\'s step times were not kept',
};

const timelineScope = { timeZone: scope.timeZone, task: taskOnly, scope: analysisTraceScopeSchema.optional() };
export const analysisTraceInput = z.strictObject({
  ...timelineScope, from: instant.optional(), to: instant.optional(),
  kinds: z.array(z.enum([...analysisSpanKinds, ...analysisMarkKinds])).min(1).optional(),
  lanes: z.array(z.string().min(1).max(256)).min(1).optional(),
  cursor: z.string().min(1).max(2048).optional(), limit: z.number().int().min(1).max(500).optional(),
});
/** `rule=value`: minutes for a time, a count for a repeat. */
const thresholdText = z.string().regex(new RegExp(`^(${analysisFindingRules.join('|')})=\\d+(\\.\\d+)?$`), 'Expected rule=value');
export const analysisFindingsInput = z.strictObject({
  ...timelineScope, rules: z.array(z.enum(analysisFindingRules)).min(1).optional(),
  threshold: z.array(thresholdText).optional(), limit: z.number().int().min(1).max(100).optional(),
});
export const analysisAtInput = z.strictObject({ ...timelineScope, at: instant });

/**
 * A record a span, mark or finding stands on; each is read again by its own command (run get, run steps --step, task
 * get --question). A log record carries its first line (an instruction's words, or a record's title), as no command reads
 * one record by its ID.
 */
export const analysisEvidenceSchema = z.union([
  z.strictObject({ run: runId, step: count.optional() }),
  z.strictObject({ question: z.string(), task: taskIdSchema }),
  z.strictObject({ log: z.string(), task: taskIdSchema, firstLine: z.string().nullable() }),
]);
const timelineHead = z.strictObject({
  task: taskIdSchema, project: projectIdSchema, scope: analysisTraceScopeSchema, timeZone: z.string(), generatedAt: instant,
  /** The version of the records read: the same version and inputs give the same answer, and a cursor holds to one version. */
  version: z.string(),
});
const recipient = z.union([z.literal('user'), taskIdSchema]);
/** Who sent an instruction: the user (or the coordinator for them), the parent task, or the task's own owner (to a member, or going on after a return). */
const instructionBy = z.enum(['user', 'parent', 'owner']);
const instructionPurpose = z.enum(['instruction', 'send-back', 'return']);
export const analysisLaneSchema = z.strictObject({
  id: z.string(), kind: z.enum(['task', 'agent']), task: taskIdSchema, parent: z.string().nullable(),
  placement: z.string().nullable(), role: z.enum(['owner', 'member']).nullable(), agent: z.string().nullable(), label: z.string(),
});
const questionKindShape = { accept: z.boolean() };
const spanBase = { id: z.string(), lane: z.string(), from: instant, to: instant.nullable() };
export const analysisSpanSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...spanBase, kind: z.literal('task-state'), task: taskIdSchema, state: z.string() }),
  z.strictObject({ ...spanBase, kind: z.literal('question'), task: taskIdSchema, question: z.string(), askedTo: recipient,
    ...questionKindShape, closed: z.enum(['answered', 'withdrawn', 'expired']).nullable() }),
  z.strictObject({ ...spanBase, kind: z.literal('queued'), run: runId, behind: runId.nullable() }),
  z.strictObject({ ...spanBase, kind: z.literal('run'), run: runId, state: z.string(), reason: z.string().nullable(),
    model: z.string().nullable(), effort: z.string().nullable(), steps: z.enum(['recorded', 'not-recorded']), basis: runBasisSchema,
    taken: z.strictObject({ code: z.enum([...DECISION_CODES, 'undetermined']), source: z.enum(['recorded', 'inferred', 'pending']),
      log: z.string().nullable(), cause: z.enum(CAUSES).nullable(), aspects: z.array(z.enum(ASPECTS)) }).optional() }),
  z.strictObject({ ...spanBase, kind: z.literal('thinking'), run: runId }),
  z.strictObject({ ...spanBase, kind: z.literal('step'), run: runId, step: count, tool: z.string(), line: z.string(),
    state: z.string(), source: z.string().nullable(), inside: z.string().nullable(), subagentSteps: count }),
]);
const markBase = { id: z.string(), lane: z.string(), at: instant };
const changeSchema = z.strictObject({
  what: z.enum(['agent', 'model', 'effort', 'version', 'skill', 'instruction-file']), name: z.string().nullable(),
  from: z.string().nullable(), to: z.string().nullable(),
});
export const analysisMarkSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...markBase, kind: z.literal('instruction'), task: taskIdSchema, request: z.string(), by: instructionBy,
    purpose: instructionPurpose, taken: takenReasonSchema.nullable(), answeredBy: recipient.optional(), placed: placedReasonSchema.nullable(),
    answers: z.string().nullable(), firstLine: z.string().nullable() }),
  z.strictObject({ ...markBase, kind: z.literal('answer'), task: taskIdSchema, question: z.string(), by: recipient, taken: takenReasonSchema.optional() }),
  z.strictObject({ ...markBase, kind: z.literal('question-withdrawn'), task: taskIdSchema, question: z.string(), log: z.string() }),
  z.strictObject({ ...markBase, kind: z.literal('report'), task: taskIdSchema, log: z.string(), state: z.string().nullable(), title: z.string().nullable(), taken: takenReasonSchema.nullable() }),
  z.strictObject({ ...markBase, kind: z.literal('moved'), task: taskIdSchema, log: z.string() }),
  z.strictObject({ ...markBase, kind: z.literal('assigned'), task: taskIdSchema, log: z.string(),
    role: z.enum(['owner', 'member', 'released']).nullable(), model: z.string().nullable(), effort: z.string().nullable(),
    placed: placedReasonSchema.nullable(), taken: takenReasonSchema.nullable() }),
  z.strictObject({ ...markBase, kind: z.literal('values-changed'), task: taskIdSchema, log: z.string(),
    fields: z.array(z.string()), trigger: triggerReasonSchema.nullable(), direction: z.boolean() }),
  z.strictObject({ ...markBase, kind: z.literal('compacted'), run: runId, beforeTokens: count.nullable(), afterTokens: count.nullable(),
    trigger: z.enum(['agent', 'asked']).optional(), ...compactionMetrics }),
  z.strictObject({ ...markBase, kind: z.literal('test'), run: runId, ...runTestSchema.shape,
    atSource: z.enum(['step', 'run-start']) }),
  z.strictObject({ ...markBase, kind: z.literal('produced'), run: runId, step: count.nullable(), ref: z.string(),
    what: z.enum(['commit', 'deliverable', 'pr-created', 'pr-merged']), atSource: z.enum(['step', 'run-start', 'recorded']) }),
  z.strictObject({ ...markBase, kind: z.literal('command-stopped'), run: runId, seconds: count, signal: z.string() }),
  z.strictObject({ ...markBase, kind: z.literal('condition-change'), run: runId, previous: runId, changes: z.array(changeSchema).min(1) }),
]);
export const analysisDeliverableVersionSchema = z.strictObject({
  version: versionRef, number: z.number().int().positive(), at: instant,
  source: z.enum(['run', 'person', 'import']), run: runId.nullable(),
});
export const analysisDeliverableSchema = z.strictObject({
  id: deliverableId, task: taskIdSchema, name: z.string(), dropped: z.boolean(),
  versions: z.array(analysisDeliverableVersionSchema),
});
export type AnalysisDeliverable = z.infer<typeof analysisDeliverableSchema>;
export const analysisTraceViewSchema = z.strictObject({
  /** `settled`: the numbers no longer change with the time of the read (the task is done or stopped and no wait runs to now). */
  head: timelineHead.extend({ from: instant, to: instant, settled: z.boolean() }),
  coverage: z.strictObject({
    steps: z.strictObject({ known: z.array(runId),
      unknown: z.array(z.strictObject({ reason: analysisStepsMissingSchema, runs: z.array(runId).min(1) })) }),
    conditions: z.strictObject({ known: z.array(runId), unknown: z.array(runId) }),
    values: z.strictObject({ recordedFrom: instant.nullable() }),
    summaries: z.strictObject({ known: z.array(runId), partial: z.array(runId), unknown: z.array(runId) }),
  }),
  lanes: z.array(analysisLaneSchema), spans: z.array(analysisSpanSchema), marks: z.array(analysisMarkSchema),
  deliverables: z.array(analysisDeliverableSchema),
  breakdown: z.strictObject({
    wall: count, categories: z.array(z.strictObject({ key: z.enum(analysisBreakdownKeys), ms: count })),
    answerTo: z.strictObject({ user: count, task: count }),
    aiBusyMs: count, aiWorkMs: count, toolMs: count.nullable(), thinkingMs: count.nullable(), stepWorkMs: count.nullable(),
  }),
  /**
   * The time the user was waited on and where the user was meanwhile: the same rule as `time.review` + `time.answer` and
   * `waits` of `analysis task` (an open question counts even while an AI works); for a top-level task, the same numbers.
   */
  time: z.strictObject({ review: count, answer: count }), waits,
  total: count, cursor: z.string().nullable(),
});
const thresholdSchema = z.strictObject({ value: measurement, unit: z.enum(['minutes', 'count', 'chars']) }).nullable();
export const analysisFindingSchema = z.strictObject({
  id: z.string(), rule: z.enum(analysisFindingRules), at: instant, durationMs: count, lane: z.string().nullable(),
  count: count.nullable(), threshold: thresholdSchema, source: z.enum(['recorded', 'inferred']),
  evidence: z.array(analysisEvidenceSchema).min(1),
  taken: takenReasonSchema.optional(),
  /** What its first record says in one line: the step's command, the question's title, or the record's first line. */
  line: z.string().nullable(),
});
export const analysisFindingsViewSchema = z.strictObject({
  head: timelineHead.extend({ from: instant, to: instant }),
  rules: z.strictObject({
    set: z.literal('experimental'),
    used: z.array(z.strictObject({ rule: z.enum(analysisFindingRules), threshold: thresholdSchema })),
    /** A rule that reads step times, when no Run of the task has them. */
    skipped: z.array(z.strictObject({ rule: z.enum(analysisFindingRules), reason: z.literal('no-step-times') })),
  }),
  findings: z.array(analysisFindingSchema), total: count,
});
const stepAt = z.strictObject({ step: count, tool: z.string(), line: z.string(), from: instant.nullable(), to: instant.nullable() });
export const analysisAtViewSchema = z.strictObject({
  head: timelineHead.extend({ at: instant }),
  /** The part of the wall time the instant is in, as the trace's breakdown gives it; null outside the task's period. */
  part: z.enum(analysisBreakdownKeys).nullable(),
  tasks: z.array(z.strictObject({ task: taskIdSchema, title: z.string(), state: z.string() })),
  runs: z.array(z.strictObject({
    run: runId, task: taskIdSchema, role: z.enum(['owner', 'member']), agent: z.string(), model: z.string().nullable(),
    effort: z.string().nullable(), since: instant,
    request: z.strictObject({ id: z.string(), by: instructionBy, purpose: instructionPurpose, at: instant, firstLine: z.string() }).nullable(),
    steps: z.enum(['recorded', 'not-recorded']), basis: runBasisSchema, current: z.array(stepAt), before: stepAt.nullable(), after: stepAt.nullable(),
  })),
  queued: z.array(z.strictObject({ run: runId, task: taskIdSchema, since: instant })),
  questions: z.array(z.strictObject({ question: z.string(), task: taskIdSchema, askedTo: recipient, since: instant, title: z.string().nullable(),
    /** Whether it asks to take a result as it is. */
    ...questionKindShape })),
  history: z.array(z.strictObject({ log: z.string(), task: taskIdSchema, kind: z.string(), at: instant, title: z.string().nullable() })),
  /** The task's values as they were at the instant (as `task values --at` reads them); null with the reason when not known then. */
  values: z.record(z.string(), z.unknown()).nullable(), valuesReason: z.enum(['not-created', 'not-recorded']).nullable(),
});

/** `analysis condition-changes`: when what Runs ran under changed, over the same scope and days as `analysis tasks`. */
export const analysisConditionChangesInput = z.strictObject({
  ...scope, ...dates.shape, cursor: z.string().min(1).max(2048).optional(), limit: z.number().int().min(1).max(100).optional(),
}).superRefine(validateDates);
export const analysisConditionChangesViewSchema = z.strictObject({
  head: analysisHeadSchema,
  /** The Runs of the period's days, and how many of them kept their conditions (a Run from before they were kept has none). */
  runs: z.strictObject({ launched: count, recorded: count }),
  conditionChanges: z.array(z.strictObject({ id: z.string(), at: instant, run: runId, task: taskIdSchema, agent: z.string(),
    changes: z.array(changeSchema).min(1) })),
  total: count, cursor: z.string().nullable(),
});
export type AnalysisConditionChangesInput = z.infer<typeof analysisConditionChangesInput>;
export type AnalysisConditionChangesView = z.infer<typeof analysisConditionChangesViewSchema>;
export type AnalysisTraceInput = z.infer<typeof analysisTraceInput>;
export type AnalysisFindingsInput = z.infer<typeof analysisFindingsInput>;
export type AnalysisAtInput = z.infer<typeof analysisAtInput>;
export type AnalysisTraceScope = z.infer<typeof analysisTraceScopeSchema>;
export type AnalysisStepsMissing = z.infer<typeof analysisStepsMissingSchema>;
export type AnalysisEvidence = z.infer<typeof analysisEvidenceSchema>;
export type AnalysisLane = z.infer<typeof analysisLaneSchema>;
export type AnalysisSpan = z.infer<typeof analysisSpanSchema>;
export type AnalysisMark = z.infer<typeof analysisMarkSchema>;
export type AnalysisChange = z.infer<typeof changeSchema>;
export type AnalysisTraceView = z.infer<typeof analysisTraceViewSchema>;
export type AnalysisFindingsView = z.infer<typeof analysisFindingsViewSchema>;
export type AnalysisAtView = z.infer<typeof analysisAtViewSchema>;

const checkCounts = z.strictObject({
  active: count, judged: count, unreached: count, firstNg: count, regressed: count, regressedTasks: count,
  repeated: count, ngItems: count, verdicts: count, ng: count, excluded: count, excludedWithNg: count,
  withSubject: count, withoutSubject: count, withNote: count,
});
const checkRates = checkCounts.extend({
  firstNgRate: share, regressedRate: share, repeatedRate: share, ngRate: share,
});
const checkGroup = checkRates.extend({ key: checkKey, label: z.string(), category: z.string().nullable() });
const revisions = z.strictObject({
  measured: count, initialOnly: count, revisedOnce: count, revisedMultiple: count, revisionRate: share,
  addedVersions: count, revisedAgainVersions: count, revisedAgainRate: share,
  importedWithoutHistory: count, importedTimingUnknown: count, withoutVersions: count,
  addedAfterAcceptance: count, versionsAfterAcceptance: count, droppedBeforeAcceptance: count,
});
export const analysisTasksProcessViewSchema = z.strictObject({
  head: analysisHeadSchema,
  /** The items of every accepted task counted together; `analysis compare --by check` tells them apart by check. */
  checks: z.strictObject({ counts: checkRates, addedAfterAcceptance: count, verdictsAfterAcceptance: count }),
  deliverables: revisions,
  aiDecisions: decisionCounts,
});
export type AnalysisTasksProcessView = z.infer<typeof analysisTasksProcessViewSchema>;

export const analysisTasksWaitingViewSchema = z.strictObject({
  head: analysisHeadSchema, waitingForUser, waitAges,
  grass: analysisTasksViewSchema.shape.grass.unwrap(),
});
export type AnalysisTasksWaitingView = z.infer<typeof analysisTasksWaitingViewSchema>;

const checkItem = z.strictObject({
  task: taskIdSchema, item: z.string(), check: checkKey, text: z.string(), folder: z.string().nullable(),
});
const checkVerdict = checkItem.extend({
  event: count, at: turnInstant, run: runIdSchema.nullable(), verdict: z.enum(['ok', 'ng']),
  note: z.string().nullable(), hasSubject: z.boolean(),
  counted: z.boolean(),
});
const comparedSubject = z.strictObject({
  before: versionRef, after: versionRef.nullable(), okEvent: count.nullable(),
  status: z.enum(['revisedOk', 'sameVersionOk', 'noMatchingOk']),
});
const checkSubject = checkVerdict.extend({ subject: z.array(comparedSubject), evidence: z.array(versionRef) });
export type AnalysisCheckSubject = z.infer<typeof checkSubject>;
export type AnalysisCheckVerdict = z.infer<typeof checkVerdict>;

const dailyLaunchCounts = z.strictObject({
  measured: count, tokensUnknown: count, live: count, tokens: count,
});
const operationUsageCounts = dailyLaunchCounts.extend({ launches: count });
const failedCounts = z.strictObject({
  failed: count, failureRate: share, measured: count, tokensUnknown: count, tokens: count,
});
const opsPoint = z.strictObject({
  usage: operationUsageCounts, failures: failedCounts,
  causes: z.partialRecord(analysisFailureCause, count),
});
const opsDay = z.strictObject({
  day: analysisDaySchema, usage: dailyLaunchCounts, failures: z.strictObject({ failed: count }),
});
export const analysisUsageOperationsViewSchema = z.strictObject({
  head: analysisHeadSchema, ...opsPoint.shape, daily: z.array(opsDay),
  wasted: z.strictObject({ stopped: count, stoppedTasks: count, stalled: count }),
});
export type AnalysisUsageOperationsView = z.infer<typeof analysisUsageOperationsViewSchema>;

const dimensionIdentity = z.strictObject({
  key: z.string(), label: z.string(), status: z.enum(["noRun", "unrecorded"]).optional(),
});
const dimensionRow = dimensionIdentity.extend({
  accepted: count, withoutCorrection: count, withoutCorrectionRate: share,
  launches: count, failed: count, failureRate: share, measured: count, measurementRate: share, tokens: count,
});
export const analysisUsageDimensionsViewSchema = z.strictObject({
  head: analysisHeadSchema, by: analysisDimensionBy, rows: z.array(dimensionRow), ...viewPage,
});
export type AnalysisUsageDimensionsView = z.infer<typeof analysisUsageDimensionsViewSchema>;

const checkModel = turnModel.pick({ model: true, effort: true });
const checkAttribution = z.strictObject({ assigned: count, merged: count, unknown: count });
export const analysisTasksCheckViewSchema = z.strictObject({
  head: analysisHeadSchema,
  /** Null where no work accepted in these days had the check. */
  check: checkGroup.nullable(),
  calls: z.strictObject({ perTurn: fraction, perTask: fraction, attribution: checkAttribution }),
  convergence: z.strictObject({ firstOk: count, oneNgThenOk: count, multipleNgThenOk: count, endedNg: count }),
  followUp: z.strictObject({
    intervals: count, runMs: fraction, tokens: fraction, parallelWorkIncluded: z.literal(true), overlappingRuns: count,
    measured: count, tokensUnknown: count, live: count, endedTimeUnknown: count,
  }),
  topModelSequences: z.array(z.strictObject({
    sequence: z.array(z.strictObject({ identity: checkModel.nullable(), verdict: z.enum(['ng', 'ok']) })), items: count,
  })),
  skills: z.strictObject({ recordedRuns: count, runs: count, rows: z.array(z.strictObject({ name: z.string(), runs: count })) }),
  comparisons: z.strictObject({ rows: z.array(checkSubject), ...viewPage }),
});
export type AnalysisTasksCheckView = z.infer<typeof analysisTasksCheckViewSchema>;

const turnActivity = z.strictObject({
  turns: count, noRun: count, oneRun: count, multipleRuns: count,
  attribution: z.strictObject({ assigned: analysisTurnUsageSchema, merged: analysisTurnUsageSchema, unknown: analysisTurnUsageSchema }),
});
export const analysisTurnsActivityViewSchema = turnActivity.extend({
  head: analysisHeadSchema, daily: z.array(turnActivity.extend({ day: analysisDaySchema })),
});
export type AnalysisTurnsActivityView = z.infer<typeof analysisTurnsActivityViewSchema>;

const drillTask = z.strictObject({
  task: taskIdSchema, title: z.string(), count, tokens: count.nullable(), runMs: count.nullable(), ...taskEnds, cost: taskCost,
});
const drillDeliverable = z.strictObject({
  task: taskIdSchema, id: deliverableId, name: z.string(), versions: count, latest: versionRef,
});
const runFollowUp = z.strictObject({ run: runIdSchema, state: z.string(),
  relation: z.enum(['retry', 'laterInTask']) });
const drillRun = z.strictObject({
  task: taskIdSchema, run: runIdSchema, startedAt: turnInstant, endedAt: turnInstant.nullable(),
  model: z.string(), state: z.string(), cause: analysisFailureCause, tokens: count.nullable(), runMs: count,
  followUp: runFollowUp.nullable(),
});
const drillSendBack = z.strictObject({
  task: taskIdSchema, event: z.string(), at: turnInstant,
});
const drillHead = { head: analysisHeadSchema, source: analysisDrillSource,
  /** The selected dimension row on axis-filtered drill-downs, even when the filters leave no rows. */
  dimension: dimensionIdentity.optional(), ...viewPage };
const drillLaunch = drillRun.omit({ cause: true, followUp: true });
const drillTurn = z.strictObject({ task: taskIdSchema, turn: turnKeySchema, historyTurn: turnKeySchema.optional(), title: z.string(),
  from: turnInstant, launches: count, tokens: count.nullable(), runMs: count });

export const analysisDrilldownViewSchema = z.discriminatedUnion('tab', [
  z.strictObject({ ...drillHead, tab: z.literal('tasks'), rows: z.array(drillTask), matches: count.optional() }),
  z.strictObject({ ...drillHead, tab: z.literal('subjects'), rows: z.array(checkSubject), withoutSubject: count,
    outcomes: z.strictObject({ revisedOk: count, sameVersionOk: count, noMatchingOk: count }),
    deliverables: count, withEvidence: count }),
  z.strictObject({ ...drillHead, tab: z.literal('history'), rows: z.array(checkVerdict) }),
  z.strictObject({ ...drillHead, tab: z.literal('sendBacks'), rows: z.array(drillSendBack) }),
  z.strictObject({ ...drillHead, tab: z.literal('deliverables'), rows: z.array(drillDeliverable) }),
  z.strictObject({ ...drillHead, tab: z.literal('launches'), rows: z.array(drillLaunch) }),
  z.strictObject({ ...drillHead, tab: z.literal('turns'), rows: z.array(drillTurn) }),
  z.strictObject({ ...drillHead, tab: z.literal('runs'), rows: z.array(drillRun),
    retries: z.strictObject({ attempts: count, succeeded: count, successRate: share }) }),
]);
export type AnalysisDrilldownView = z.infer<typeof analysisDrilldownViewSchema>;
export type AnalysisDrillRun = z.infer<typeof drillRun>;
export type AnalysisDrillTask = z.infer<typeof drillTask>;
export type AnalysisDrillDeliverable = z.infer<typeof drillDeliverable>;

/** Client wait budget for rebuilding the whole history. */
export const ANALYSIS_REBUILD_WAIT_MS = 10 * 60_000;
export const analysisRebuildSchema = z.object({
  rebuiltAt: z.iso.datetime(),
  durationMs: z.number().int().nonnegative(),
  tasks: z.number().int().nonnegative(),
  units: z.number().int().nonnegative(),
  runs: z.number().int().nonnegative(),
}).strict();
