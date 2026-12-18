/**
 * Pure, schema-free analysis calendar constants and URL-value helpers.
 * Kept apart from analysis.ts so navigation/URL code at startup never bundles analysis zod schemas.
 */

export const ANALYSIS_PERIODS = ['today', '7d', '28d', 'all'] as const;
export type AnalysisPeriod = typeof ANALYSIS_PERIODS[number];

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

export const ANALYSIS_SETS = ['passed', 'reworked', 'stopped', 'doneUnaccepted', 'accepted', 'finished', 'unfinished', 'judged', 'waitingForUser', 'used'] as const;
export type AnalysisSet = typeof ANALYSIS_SETS[number];

export const analysisTaskValues = ['lead', 'submits', 'questions', 'deliverablePrs', 'you', 'ai', 'other'] as const;
export const analysisUsageValues = ['launches', 'runMs', 'newConversations', 'tokens', 'output', 'input', 'cache', 'wasted', 'wastedStopped', 'wastedStalled', 'calls'] as const;
/** Values for the judged set. Stops include holds. */
export const analysisJudgmentValues = ['answers', 'accepts', 'sendBacks', 'stops'] as const;
export type AnalysisJudgment = typeof analysisJudgmentValues[number];
export const analysisWaitKinds = ['review', 'answer'] as const;
export type AnalysisWaitKind = typeof analysisWaitKinds[number];
export const analysisWaitAges = ['under1Day', 'from1To3Days', 'from3To7Days', 'atLeast7Days'] as const;
export type AnalysisWaitAge = typeof analysisWaitAges[number];
export const analysisWaitingValues = [...analysisWaitKinds, ...analysisWaitAges] as const;
export type AnalysisValue =
  | typeof analysisTaskValues[number]
  | typeof analysisUsageValues[number]
  | AnalysisJudgment
  | typeof analysisWaitingValues[number];

export const analysisValuesForSet = (set: AnalysisSet) =>
  set === 'used' ? analysisUsageValues : set === 'judged' ? analysisJudgmentValues
    : set === 'waitingForUser' ? analysisWaitingValues : analysisTaskValues;

/**
 * The day the record is counted from. A project with nothing recorded yet is counted as if its record began today: the
 * span chosen keeps its days and every count is zero, while `firstDay` stays null so the reader can tell nothing is
 * recorded yet.
 */
export const analysisRecordStart = (head: { firstDay: string | null; today: string }) => head.firstDay ?? head.today;

export const ANALYSIS_CHECK_ORDERS = ['firstNg', 'regressed', 'repeated'] as const;
export const ANALYSIS_DIMENSION_AXES = ['model', 'skill', 'effort', 'agent', 'tool', 'mcp'] as const;
export const ANALYSIS_DRILL_SOURCES = ['multipleSendBacks', 'checkNg', 'multipleRevisions', 'runFailures'] as const;
export const ANALYSIS_DRILL_TABS = ['tasks', 'subjects', 'history', 'sendBacks', 'deliverables', 'runs'] as const;
export const ANALYSIS_FAILURE_CAUSES = [
  'model_limit', 'weekly_limit', 'session_limit', 'usage_limit', 'authentication', 'not_found',
  'no_result', 'safety', 'overload', 'cancelled', 'timeout', 'launch', 'other',
] as const;

type DrillSource = typeof ANALYSIS_DRILL_SOURCES[number];
type DrillTab = typeof ANALYSIS_DRILL_TABS[number];

/** The views and filters each drill-down source supports, shared by the URL and the API. */
export const analysisDrillSources: Record<DrillSource, {
  set: AnalysisSet; tabs: readonly DrillTab[]; checkFilters?: true; runFilters?: true;
}> = {
  multipleSendBacks: { set: 'accepted', tabs: ['tasks', 'sendBacks', 'deliverables'] },
  checkNg: { set: 'accepted', tabs: ['tasks', 'subjects', 'history'], checkFilters: true },
  multipleRevisions: { set: 'accepted', tabs: ['tasks', 'deliverables'] },
  runFailures: { set: 'used', tabs: ['tasks', 'runs'], runFilters: true },
};

export const analysisDrillAllowsMissingSubject = (tab: DrillTab) => tab === 'history';
export const ANALYSIS_CHECK_KEY_MAX_LENGTH = 160;
