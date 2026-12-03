import { tokenCountersSchema, type TokenCounters } from './run-contract.js';
import { runBasisSchema, runTestSchema } from './run-summary.js';
import { compactionMetrics } from './agent-context.js';
import { z } from 'zod';
import { projectIdSchema, runIdSchema, taskIdSchema, taskStateSchema } from './fields.js';
import { validTimeZone } from './personal-settings.js';
import { analysisFindingRules, analysisSubjectSchema } from '@alpacawork/raw/analysis-subject';
import { ASPECTS, CAUSES, DECISION_CODES, decisionOriginSchema, placedReasonSchema, takenReasonSchema, triggerReasonSchema } from '@alpacawork/raw/reasons';
import { turnKeySchema, turnReasonSchema, turnVerdictSchema } from './history-turns.js';

export const isAnalysisCause = (key: string): key is (typeof CAUSES)[number] => CAUSES.some(cause => cause === key);

export const analysisDaySchema = z.iso.date();
export const analysisPeriodSchema = z.enum(['today', '7d', '28d', 'all']);
/** Inclusive civil calendar days in the named periods. All starts at the first recorded day. */
export const analysisPeriodDays = { today: 1, '7d': 7, '28d': 28, all: null } as const satisfies Record<AnalysisPeriod, number | null>;

const DAY_MS = 86_400_000;
/** Analysis day keys are civil dates, independent of the caller's time zone. */
export const addAnalysisDays = (day: string, count: number): string =>
  new Date(Date.parse(day) + count * DAY_MS).toISOString().slice(0, 10);
export const countAnalysisDays = (from: string, to: string): number =>
  (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;
/** Monday is 0, Sunday is 6. */
export const analysisWeekday = (day: string): number => (new Date(day).getUTCDay() + 6) % 7;

export const analysisBucketSchema = z.enum(['day', 'week', 'month']);
export const analysisTaskBySchema = z.enum(['model', 'agent', 'project']);
const analysisTallyBySchema = z.enum(['skill', 'tool', 'mcp']);
const analysisAxisBySchema = z.enum(['model', 'effort']);
export const analysisUsageListBySchema = z.enum([...analysisTaskBySchema.options, 'effort', 'role', ...analysisTallyBySchema.options]);
export const analysisUsageBySchema = z.enum([...analysisUsageListBySchema.options, 'content', 'request']);
export const analysisUsageProjectionSchema = z.enum(['period', 'history', 'breakdown', 'history-breakdown']);
export type AnalysisTallyBy = z.infer<typeof analysisTallyBySchema>;
export const isAnalysisTallyBy = (by: AnalysisUsageBy | undefined): by is AnalysisTallyBy =>
  analysisTallyBySchema.options.some(option => option === by);
export type AnalysisAxisBy = z.infer<typeof analysisAxisBySchema>;
export const isAnalysisAxisBy = (by: AnalysisUsageBy): by is AnalysisAxisBy => analysisAxisBySchema.options.some(option => option === by);
export const analysisSetSchema = z.enum(['passed', 'reworked', 'stopped', 'doneUnaccepted', 'accepted', 'finished', 'unfinished', 'used']);
export const analysisTaskValues = ['lead', 'submits', 'questions', 'prs', 'you', 'ai', 'other'] as const;
export const analysisUsageValues = ['launches', 'runMs', 'newConversations', 'tokens', 'output', 'input', 'cache', 'calls'] as const;
export const analysisValueSchema = z.enum([...analysisTaskValues, ...analysisUsageValues]);

const scope = {
  project: projectIdSchema.optional(),
  timeZone: z.string().refine(validTimeZone, 'Expected an IANA time zone').optional(),
};
const dates = z.strictObject({
  period: analysisPeriodSchema.optional(), end: analysisDaySchema.optional(),
  from: analysisDaySchema.optional(), to: analysisDaySchema.optional(),
});
function validateDates(input: z.infer<typeof dates>, ctx: z.RefinementCtx) {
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
export const isBreakdownView = (view: string | undefined) => view === 'breakdown' || view === 'history-breakdown';
function validateAlone(input: { view?: string | undefined; by?: string | undefined }, ctx: z.RefinementCtx) {
  if (isBreakdownView(input.view) && !input.by) ctx.addIssue({ code: 'custom', path: ['by'], message: 'This view requires a breakdown' });
}
export const analysisTasksInput = z.strictObject({
  ...scope, ...dates.shape, bucket: analysisBucketSchema.optional(), by: analysisTaskBySchema.optional(),
  view: z.literal('breakdown').optional(),
}).superRefine(validateDates).superRefine(validateAlone);
export const analysisUsageInput = z.strictObject({
  ...scope, ...dates.shape, ...usageFilters.shape, bucket: analysisBucketSchema.optional(), by: analysisUsageBySchema.optional(),
  view: analysisUsageProjectionSchema.optional(),
}).superRefine(validateDates).superRefine(validateUsageFilters).superRefine(validateAlone);
export const analysisListInput = z.strictObject({
  ...scope, ...dates.shape, ...usageFilters.shape,
  set: analysisSetSchema, by: analysisUsageListBySchema.optional(), key: z.string().min(1).max(512).optional(),
  value: analysisValueSchema.optional(), cursor: z.string().min(1).max(2048).optional(),
  limit: z.number().int().min(1).max(100).optional(),
}).superRefine(validateDates).superRefine(validateUsageFilters).superRefine((input, ctx) => {
  const issue = (field: string, message: string) => ctx.addIssue({ code: 'custom', path: [field], message });
  if (!input.by && input.key) issue('key', 'A key requires a breakdown');
  if (input.by && !input.key && !isAnalysisTallyBy(input.by))
    issue('key', 'Model, effort, role, agent and project breakdowns require a row key');
  if (input.set !== 'used' && input.by && !analysisTaskBySchema.safeParse(input.by).success)
    issue('by', 'This breakdown applies to AI usage');
  if (input.set !== 'used' && hasAnalysisUsageFilters(input)) issue('model', 'Model and effort filters apply to AI usage');
  if (input.value && !(input.set === 'used' ? analysisUsageValues : analysisTaskValues).some(value => value === input.value))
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
  turn: turnKeySchema.optional(), job: z.string().min(1).max(512).optional(),
}).superRefine((input, ctx) => {
  const issue = (field: string, message: string) => ctx.addIssue({ code: 'custom', path: [field], message });
  if (input.scope && !input.task) issue('scope', 'Scope requires a task');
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
export const analysisTurnTextSchema = z.strictObject({ source: z.enum(['user', 'request']), text: z.string().nullable() });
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
/**
 * The day the record is counted from. A project with nothing recorded yet is counted as if its record began today: the
 * span chosen keeps its days and every count is zero, while `firstDay` stays null so the reader can tell nothing is
 * recorded yet.
 */
export const analysisRecordStart = (head: { firstDay: string | null; today: string }) => head.firstDay ?? head.today;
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
  leadMedianMs: measurement.nullable(), submits: count, questions: count, prs: count, time: times, ...clues,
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
const taskTotals = { counts: analysisTaskCountsSchema, accepted: analysisAcceptedTotalsSchema };
const tasksBreakdown = z.strictObject({
  by: analysisTaskBySchema,
  rows: z.array(z.strictObject({ ...breakdownRow, noOwnerRun: z.literal(true).optional(), finished: count, accepted: count, passed: count, share,
    leadMedianMs: measurement.nullable(), submitsPerAccepted: measurement.nullable() })),
});
const analysisWorkSchema = z.strictObject({
  id: taskIdSchema, title: z.string(), state: taskStateSchema,
  analysisSubject: analysisSubjectSchema, userTurn: z.boolean(),
});
export type AnalysisWork = z.infer<typeof analysisWorkSchema>;

export const analysisTasksViewSchema = z.strictObject({
  head: analysisHeadSchema, counts: pair(analysisTaskCountsSchema), accepted: pair(analysisAcceptedTotalsSchema),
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
export const analysisUsageCountsSchema = z.strictObject({
  launches: count, runMs: count, live: count, newConversations: count,
  tokens: z.strictObject({ output: count, input: count, cache: count }), tokensUnknown: count, tasks: count,
});
/** Present Run counters in the analysis categories, which combine cache reads and writes. */
export function analysisTokenParts(counters: TokenCounters | null): AnalysisUsageCounts['tokens'] {
  return { output: counters?.output ?? 0, input: counters?.input ?? 0,
    cache: counters ? counters.cacheRead + counters.cacheWrite : 0 };
}

export const analysisTokenTotal = ({ output, input, cache }: AnalysisUsageCounts['tokens']): number =>
  output + input + cache;
const usageBreakdown = z.strictObject({
  by: analysisUsageBySchema, since: analysisDaySchema.nullable(),
  /** The launch filters the numbers were counted under. */
  filters: z.strictObject({ model: z.string().nullable(), effort: z.string().nullable(), effortMissing: z.boolean() }),
  counted: pair(counted).nullable(),
  /**
   * Models, efforts, skills, tools and MCP: every name counted on the chart's days (`rows` count the selected days), the most counted first, with its
   * count over them; and each bin's count (null before counting began) with its nonzero [name index, count] pairs. A
   * model or effort counts launches (`calls` null), and is its `value` in a filter (null: no effort recorded). A skill
   * counts once for each launch that used it, so a bin's names add up to its `calls`.
   */
  groups: z.array(z.strictObject({ ...group, value: z.string().nullable().optional(), total: count })).nullable(),
  series: z.array(point.extend({ calls: count.nullable(), launches: count, counts: z.array(z.tuple([count, count.positive()])) }).nullable()).nullable(),
  rows: z.array(z.strictObject({ ...group, model: z.strictObject({ name: z.string() }).optional(),
    effort: z.string().nullable().optional(), counts: analysisUsageCountsSchema, calls: count.nullable(),
    context: z.strictObject({ calls: count, measuredCalls: count, tokens: count, meanTokens: measurement.nullable(), observedRuns: count }).optional(),
    diagnosis: z.enum(['context-heavy', 'read-heavy']).nullable().optional(),
    attribution: z.enum(['assigned', 'merged', 'unknown']).optional(),
    request: z.string().optional(), task: taskIdSchema.optional(),
    /** Combined final row for request groups below the display limit. */
    remainder: z.strictObject({ rows: count.positive(), contextHeavy: count }).optional(),
  })),
});
export const analysisUsageViewSchema = z.strictObject({
  head: analysisHeadSchema, counts: pair(analysisUsageCountsSchema), ever: analysisUsageCountsSchema.nullable(),
  series: series(point.extend({ counts: analysisUsageCountsSchema })).optional(),
  breakdown: usageBreakdown.nullable(),
});
/** With `--view breakdown`: the head (its days) and the one breakdown, without the totals and trends around it. */
export const analysisTasksBreakdownViewSchema = z.strictObject({ head: analysisHeadSchema, breakdown: tasksBreakdown });
export const analysisUsageBreakdownViewSchema = z.strictObject({ head: analysisHeadSchema, breakdown: usageBreakdown });

export const analysisListRowSchema = z.strictObject({
  id: taskIdSchema, title: z.string(), project: projectIdSchema, outcome: z.enum(['passed', 'reworked', 'stopped']).nullable(),
  finishedAt: z.iso.datetime({ offset: true }).nullable(),
  /** When its owner reported it done, for a task done without the user's acceptance (its outcome and finishedAt are null). */
  doneAt: z.iso.datetime({ offset: true }).optional(),
  value: measurement.nullable(),
});
export const analysisUnitListSchema = z.strictObject({
  head: analysisHeadSchema, total: count, rows: z.array(analysisListRowSchema), cursor: z.string().nullable(),
});
export const analysisUnitValuesSchema = z.strictObject({
  head: analysisHeadSchema, unit: analysisListRowSchema.extend({ requestedAt: z.iso.datetime({ offset: true }), asked: taskIdSchema }),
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
  prs: z.array(z.string()), skills: z.array(z.string()), tools: z.array(tallyTool), tallied,
});

export type AnalysisDay = z.infer<typeof analysisDaySchema>;
export type AnalysisPeriod = z.infer<typeof analysisPeriodSchema>;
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
 * instant (`analysis at`). The screen draws its timeline from these same answers, so a person and an AI name the same
 * spans, findings and instants; `url` (a path relative to the screen) opens the same scene there.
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
  'compacted', 'command-stopped', 'change', 'test', 'produced'] as const;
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
  'context-heavy': 'a Run whose model calls carried at least this many tokens of context in all (each call\'s input, cache reads and ' +
    'cache writes, added up: calls times context size); only Runs with per-call usage; at: its start, durationMs: its length, count: calls',
  'read-heavy': 'a Run with at least 10 minutes of steps, at least this percent of them reading (not writing, testing or ' +
    'delegating; work-split rules); at: its start, durationMs: the reading time',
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
/** `rule=value`: minutes, counts, characters, tokens, or percent, according to the rule. */
const thresholdText = z.string().regex(new RegExp(`^(${analysisFindingRules.join('|')})=\\d+(\\.\\d+)?$`), 'Expected rule=value');
export const analysisRunFindingRules = ['large-output', 'context-heavy', 'read-heavy'] as const;
export const analysisFindingsInput = z.strictObject({
  ...timelineScope, rules: z.array(z.enum(analysisFindingRules)).min(1).optional(),
  threshold: z.array(thresholdText).optional(), limit: z.number().int().min(1).max(100).optional(),
});
export const analysisFindingsCommandInput = z.strictObject({
  ...analysisFindingsInput.shape, ...scope, ...dates.shape, task: taskOnly.optional(),
}).superRefine((input, ctx) => {
  const datesGiven = input.period || input.from || input.to || input.end;
  if (input.task) {
    if (input.project || datesGiven) ctx.addIssue({ code: 'custom', path: ['task'], message: 'Project and dates apply to workspace findings' });
  } else {
    if (datesGiven) validateDates(input, ctx);
    if (input.scope) ctx.addIssue({ code: 'custom', path: ['scope'], message: 'Scope requires a task' });
    if (input.rules?.some(rule => !analysisRunFindingRules.some(allowed => allowed === rule)))
      ctx.addIssue({ code: 'custom', path: ['rules'], message: 'Workspace findings support large-output, context-heavy and read-heavy' });
  }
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
  z.strictObject({ ...markBase, kind: z.literal('produced'), run: runId, step: count, ref: z.string(),
    what: z.enum(['commit', 'file', 'pr-created', 'pr-merged']), atSource: z.enum(['step', 'run-start']) }),
  z.strictObject({ ...markBase, kind: z.literal('command-stopped'), run: runId, seconds: count, signal: z.string() }),
  z.strictObject({ ...markBase, kind: z.literal('change'), run: runId, previous: runId, changes: z.array(changeSchema).min(1) }),
]);
/**
 * Where AI time and tokens went, read from the records (no phase is declared): the part (`work`, `check`: a Run asked to
 * review checklist items or a `checklist test` execution, `fix`: while an item of the Run's task is NG) and the content
 * (the step that ran: `read`, `write`, `test`, `delegate`, or `between` steps). A null part or content is what could
 * not be split; every cell sums to the Runs' time and known tokens.
 */
export const analysisWorkParts = ['work', 'check', 'fix'] as const;
export const analysisWorkContents = ['read', 'write', 'test', 'delegate', 'between'] as const;
const amount = z.strictObject({ ms: count, tokens: count });
const tokenAllocation = z.strictObject({
  total: count, placed: count, unallocated: count, observedExcess: count, unknownPlaced: count, unknownUnallocated: count,
});
export const analysisWorkSplitSchema = z.strictObject({
  runs: z.strictObject({ counted: count, withSteps: count, observed: count, unknownTotal: count, exceeded: count }),
  /** A checklist chosen for work, excluding items carried over from completion conditions. */
  checklist: z.boolean(),
  cells: z.array(z.strictObject({ part: z.enum(analysisWorkParts).nullable(), content: z.enum(analysisWorkContents).nullable(),
    ms: count, tokens: tokenCountersSchema })),
  ms: count,
  /** For each counter, cells sum to placed. Known total = placed - unknownPlaced + unallocated. */
  tokens: z.strictObject({ input: tokenAllocation, cacheRead: tokenAllocation, cacheWrite: tokenAllocation, output: tokenAllocation }),
});
export type AnalysisWorkSplit = z.infer<typeof analysisWorkSplitSchema>;
export type AnalysisWorkPart = typeof analysisWorkParts[number];
export type AnalysisWorkContent = typeof analysisWorkContents[number];

export const analysisDeliverableSchema = z.strictObject({
  task: taskIdSchema, field: z.enum(['artifact', 'pr']), entry: z.string(), ref: z.string(),
  runs: z.array(runId), match: z.enum(['file', 'pr', 'commit', 'none']),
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
  /** The Runs started in the window, whole: where their time and tokens went (work, check, fix; read, write, test, delegate). */
  work: analysisWorkSplitSchema,
  /**
   * The time the user was waited on and where the user was meanwhile: the same rule as `time.review` + `time.answer` and
   * `waits` of `analysis task` (an open question counts even while an AI works); for a top-level task, the same numbers.
   */
  time: z.strictObject({ review: count, answer: count }), waits,
  total: count, cursor: z.string().nullable(), url: z.string(),
});
const thresholdSchema = z.strictObject({ value: measurement, unit: z.enum(['minutes', 'count', 'chars', 'tokens', 'percent']) }).nullable();
export const analysisFindingSchema = z.strictObject({
  id: z.string(), rule: z.enum(analysisFindingRules), at: instant, durationMs: count, lane: z.string().nullable(),
  count: count.nullable(), threshold: thresholdSchema, source: z.enum(['recorded', 'inferred']),
  evidence: z.array(analysisEvidenceSchema).min(1),
  taken: takenReasonSchema.optional(),
  /** What its first record says in one line: the step's command, the question's title, or the record's first line. */
  line: z.string().nullable(), url: z.string(),
});
export const analysisFindingsViewSchema = z.strictObject({
  head: timelineHead.extend({ from: instant, to: instant }),
  rules: z.strictObject({
    set: z.literal('experimental'),
    used: z.array(z.strictObject({ rule: z.enum(analysisFindingRules), threshold: thresholdSchema })),
    /** A rule that reads step times, when no Run of the task has them. */
    skipped: z.array(z.strictObject({ rule: z.enum(analysisFindingRules), reason: z.literal('no-step-times') })),
  }),
  findings: z.array(analysisFindingSchema), total: count, url: z.string(),
});
const stepAt = z.strictObject({ step: count, tool: z.string(), line: z.string(), from: instant.nullable(), to: instant.nullable() });
export const analysisScopeFindingsViewSchema = analysisFindingsViewSchema.omit({ url: true }).extend({
  head: analysisHeadSchema,
  findings: z.array(analysisFindingSchema.extend({ task: taskIdSchema })),
});
export type AnalysisScopeFindingsInput = Pick<z.infer<typeof analysisFindingsCommandInput>, 'project' | 'timeZone' | 'period' | 'end' | 'from' | 'to' | 'rules' | 'threshold' | 'limit'>;
export type AnalysisScopeFindingsView = z.infer<typeof analysisScopeFindingsViewSchema>;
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
  values: z.record(z.string(), z.unknown()).nullable(), valuesReason: z.enum(['not-created', 'not-recorded']).nullable(), url: z.string(),
});

/** `analysis changes`: when what Runs ran under changed, over the same scope and days as `analysis tasks`. */
export const analysisChangesInput = z.strictObject({
  ...scope, ...dates.shape, cursor: z.string().min(1).max(2048).optional(), limit: z.number().int().min(1).max(100).optional(),
}).superRefine(validateDates);
export const analysisChangesViewSchema = z.strictObject({
  head: analysisHeadSchema,
  /** The Runs of the period's days, and how many of them kept their conditions (a Run from before they were kept has none). */
  runs: z.strictObject({ launched: count, recorded: count }),
  changes: z.array(z.strictObject({ id: z.string(), at: instant, run: runId, task: taskIdSchema, agent: z.string(),
    changes: z.array(changeSchema).min(1) })),
  total: count, cursor: z.string().nullable(),
});
export type AnalysisChangesInput = z.infer<typeof analysisChangesInput>;
export type AnalysisChangesView = z.infer<typeof analysisChangesViewSchema>;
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
export type AnalysisFinding = z.infer<typeof analysisFindingSchema>;
export type AnalysisFindingsView = z.infer<typeof analysisFindingsViewSchema>;
export type AnalysisAtView = z.infer<typeof analysisAtViewSchema>;

/** What to fix about a check, most pressing first. */
export const analysisCheckDiagnoses = ['passed-after-global', 'passed-through', 'fails-first', 'added-late', 'often-excluded', 'never-fails', 'costly'] as const;
export const ANALYSIS_CHECK_DIAGNOSIS_MEANINGS: Readonly<Record<typeof analysisCheckDiagnoses[number], string>> = {
  'passed-after-global': 'let-throughs per use increased after selecting the global definition in a project: change how the project checks it or unfollow it there',
  'passed-through': 'OK at a submission later sent back as a shortfall or misreading, then NG: strengthen its pass condition or check it by a test or another AI',
  'fails-first': 'its first result is NG more often than not: put it in the request or the skill so the work meets it from the start',
  'added-late': 'added after the first choice, or for a send-back, more often than not: its "when needed" does not match at the start',
  'often-excluded': 'excluded more often than not: its "when needed" is too wide',
  'never-fails': 'checked by a way that can fail at least 3 times and never NG nor let through: drop it or check it more cheaply',
  costly: 'checking time per use is at least twice the median checking time per use: change the way it is checked or batch reviews',
};
/** `analysis checks`: each check of the catalog over the period's days, as the tasks that chose it used it. */
export const analysisChecksInput = z.strictObject({ ...scope, ...dates.shape }).superRefine(validateDates);
const checkCost = z.strictObject({ check: amount, fix: amount, outputChars: count, shared: z.boolean() });
const checkVersionCounts = z.strictObject({ uses: count, firstNg: count, results: count, passed: count, cost: amount });
export const analysisChecksViewSchema = z.strictObject({
  head: analysisHeadSchema,
  /** Uses below this give no share-based diagnosis. */
  minUses: count,
  /** One row per check of the catalog, then (check null) the items tasks added for themselves. */
  rows: z.array(z.strictObject({
    check: z.string().nullable(), project: projectIdSchema.nullable(), path: z.string().nullable(), text: z.string().nullable(),
    /** Deleted from the catalog since. */
    deleted: z.boolean(),
    uses: count, tasks: count, excluded: count, late: count, missing: count, more: count,
    caught: count, passed: count, results: count, firstNg: count, canFail: count, lastAt: instant,
    cost: checkCost,
    laterRounds: amount,
    comparison: z.strictObject({
      /** When the check was added to the catalog. */
      at: instant,
      before: z.strictObject({ scope: z.enum(['folder', 'project']), tasks: count, reworked: count }),
      after: z.strictObject({ scope: z.literal('folder'), tasks: count, reworked: count }),
    }).nullable(),
    global: z.strictObject({ projects: z.array(z.strictObject({ project: projectIdSchema,
      before: checkVersionCounts, after: checkVersionCounts, passedAfterGlobal: z.boolean(),
    })) }).nullable(),
    diagnoses: z.array(z.enum(analysisCheckDiagnoses)),
  })),
  /**
   * The tasks with a checklist added in the period; their rework no checklist event names (`unlinked`), and events
   * whose cause is not known or not a send-back (`unrelated`).
   */
  tasks: z.strictObject({ checked: count, unlinked: count, unrelated: count }),
  /** Changes to the catalog's checks in the period, for marks on the trend. */
  changes: z.array(z.strictObject({ check: z.string(), project: projectIdSchema.nullable(), at: instant,
    kind: z.enum(['added', 'changed', 'deleted', 'promoted', 'followed', 'overridden', 'unfollowed']) })),
});
export type AnalysisChecksInput = z.infer<typeof analysisChecksInput>;
export type AnalysisChecksView = z.infer<typeof analysisChecksViewSchema>;
export type AnalysisCheckRow = AnalysisChecksView['rows'][number];
export type AnalysisCheckDiagnosis = typeof analysisCheckDiagnoses[number];
