import {
  ANALYSIS_CHECK_KEY_MAX_LENGTH,
  ANALYSIS_CHECK_METRICS as CHECK_METRICS,
  ANALYSIS_DIMENSION_AXES as DIMENSION_BYS,
  ANALYSIS_DRILL_SOURCES as DRILL_SOURCES,
  ANALYSIS_DRILL_TABS as DRILL_TABS,
  ANALYSIS_FAILURE_CAUSES as FAILURE_CAUSES,
  ANALYSIS_PERIODS,
  ANALYSIS_WORK_SIZES,
  analysisDrillAllowsMissingSubject,
  analysisDrillSources,
  addAnalysisDays as addDays,
  analysisPeriodDays,
  analysisRecordStart,
  analysisValuesForSet,
  countAnalysisDays as daysBetween,
  type AnalysisPeriod,
  type AnalysisValue,
} from "@alpacawork/contract/analysis-place";
import type { AnalysisListInput } from "@alpacawork/contract/analysis";
import { ASPECTS, CAUSES, DECISION_CODES } from "@alpacawork/raw/reasons";
import { MAX_TASK_ID_LENGTH, TASK_SEGMENT } from "@alpacawork/raw/task-id";
import type { LaunchFilter } from "./series";

export const PERIODS = ANALYSIS_PERIODS;
export type Period = AnalysisPeriod;
export const TASK_GROUPS = ["model", "agent", "project"] as const;
export const USAGE_GROUPS = ["model", "agent", "skill", "tool", "mcp", "effort"] as const;
export type Group = typeof TASK_GROUPS[number] | typeof USAGE_GROUPS[number];
export const LIST_SETS = ["passed", "reworked", "stopped", "accepted", "finished", "judged", "waitingForUser", "used"] as const;
export type ListSet = typeof LIST_SETS[number];
export type ListValue = AnalysisValue;
export { DIMENSION_BYS, DRILL_SOURCES, DRILL_TABS, FAILURE_CAUSES };
export type CheckMetric = typeof CHECK_METRICS[number];
export type DimensionBy = typeof DIMENSION_BYS[number];
export type DrillSource = typeof DRILL_SOURCES[number];
export type DrillTab = typeof DRILL_TABS[number];
export type FailureCause = typeof FAILURE_CAUSES[number];
/**
 * What the common drill-down asks (`analysis list --view drilldown`). `source` fixes the accepted or used set; `tab`
 * defaults to `tasks`. A panel opened on demand is only read while selected.
 */
type DrillMetric = Pick<AnalysisListInput, "facet" | "decisionBy" | "decisionCode" | "decisionCause" | "decisionAspect">
  & { by?: DimensionBy; key?: string; days?: { from: string; to: string } };

export type DrilldownSelection = DrillMetric & {
  source: DrillSource;
  tab?: DrillTab;
  task?: string | null;
  check?: string | null;
  metric?: CheckMetric | null;
  cause?: FailureCause | null;
  model?: string | null;
  effort?: string | null;
  subjectMissing?: boolean;
  limit?: number;
};
/** The drill-down conditions as the URL holds them: every field present, defaults filled. */
export type DrillPlace = DrillMetric & {
  source: DrillSource; tab: DrillTab; task: string | null; check: string | null; metric: CheckMetric | null;
  cause: FailureCause | null; model: string | null; effort: string | null; subjectMissing: boolean;
};

/**
 * Where the analysis stands, as the URL says it (`face=analysis`): which span of
 * days, and what is open over it — a list of the tasks behind one number, or the share card. A task opened from a list
 * is the reader over the face (the URL's `task`), as on the list of tasks. The span and the layers are what Back undoes
 * one at a time.
 */
/** A span: one of the named periods ending today, or whole days chosen on a chart or stepped to. */
export type Span = { period: Period } | { from: string; to: string };
/**
 * A list: the tasks of one number. `group`/`member`: the row of a breakdown it was opened from. `days`: the bin of a
 * chart it was opened from (its own days, whatever span is chosen); none for a number of the span. `filter`: the model
 * and effort the launches chart was filtered to, so the list holds the launches its number counted.
 */
export type ListPlace = { set: ListSet; value: ListValue | null; group: Group | null; member: string | null; days?: { from: string; to: string } | null;
  filter?: LaunchFilter | null };
/**
 * The share card's days: how long a span (a week, four weeks, the whole record) and the day it ends on, the one the
 * analysis showed when the card was opened (null: today). Another length keeps the day, the whole record's included.
 */
export const CARD_PERIODS = ["7d", "28d", "all"] as const;
export type CardPeriod = typeof CARD_PERIODS[number];
export type CardSpan = { length: CardPeriod; end: string | null };
/** `card`: the share card open over the analysis, and its days. `check`: the check whose detail panel is open. `drill`:
 * the common drill-down panel and its conditions. */
export type AnalysisLayer = { list: ListPlace | null; card: CardSpan | null; check?: string; drill?: DrillPlace };
export type AnalysisPlace = AnalysisFace & AnalysisLayer;

/** What the face is read for. The first is where it opens. */
export const ANALYSIS_TABS = ["trend", "model", "skill", "issue", "change"] as const;
export type AnalysisTab = typeof ANALYSIS_TABS[number];
/**
 * What is held still while one thing is compared: each names the accepted work to count (`analysis compare`). They stay
 * across the tabs, each tab using those that mean something to it. `reviewers`: the models are compared as reviewers.
 * `base`: the model the others are told against. `change`: the change of a setting whose results are open.
 */
export const COMPARE_FILTERS = ["size", "folder", "check", "model", "skill", "since", "reviewers", "base", "change"] as const;
export type CompareFilter = typeof COMPARE_FILTERS[number];
export type CompareFilters = Partial<Record<CompareFilter, string>>;
/** The face itself, with nothing open over it. */
export type AnalysisFace = { span: Span; tab?: AnalysisTab; filters?: CompareFilters };

export const DEFAULT_SPAN: Span = { period: "7d" };
export const analysisHome = (span: Span = DEFAULT_SPAN): AnalysisPlace => ({ span, list: null, card: null });
/** The face of a place, with some of it changed and every layer closed: the one way a place is made from another. */
export function analysisFace(place: AnalysisFace, change: Partial<AnalysisFace> = {}): AnalysisPlace {
  const { span, tab, filters } = { ...place, ...change };
  const set = Object.fromEntries(COMPARE_FILTERS.flatMap(name => filters?.[name] ? [[name, filters[name]]] : [])) as CompareFilters;
  return { ...analysisHome(span), ...tab && tab !== ANALYSIS_TABS[0] ? { tab } : {}, ...Object.keys(set).length ? { filters: set } : {} };
}

/** What is open over a place, without the span and filters it is counted by. */
export const analysisLayer = ({ list, card, check, drill }: AnalysisLayer): AnalysisLayer =>
  ({ list, card, ...check ? { check } : {}, ...drill ? { drill } : {} });
/** A layer counted by a face's span and filters: the face holds the only copy of them, whichever tab the layer stands in. */
export const layerOn = (face: AnalysisFace, layer: AnalysisLayer): AnalysisPlace => ({ ...analysisFace(face), ...analysisLayer(layer) });

/** A day the URL names, when it is one on the calendar (2026-13-18 is not). */
const isDay = (value: string | undefined): value is string =>
  !!value && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);
/** Whole days the URL names as `from~to`, or null. */
const readDays = (value: string | null) => { const [from, to] = value?.split("~") ?? []; return isDay(from) && isDay(to) && from <= to ? { from, to } : null; };
const oneOf = <T extends string>(list: readonly T[], value: string | null): T | null => list.find(item => item === value) ?? null;

export function spanText(span: Span): string {
  return "period" in span ? span.period : `${span.from}~${span.to}`;
}
export function readSpan(value: string | null): Span {
  const period = oneOf(PERIODS, value);
  if (period) return { period };
  return readDays(value) ?? DEFAULT_SPAN;
}
export const sameSpan = (a: Span, b: Span) => spanText(a) === spanText(b);

/** The analysis the URL names, or null on the list of tasks. */
export function readAnalysis(url: URLSearchParams): AnalysisPlace | null {
  if (url.get("face") !== "analysis") return null;
  const set = oneOf(LIST_SETS, url.get("list"));
  // Every bin supplies its days; snapshot lists use the end of those days.
  const list: ListPlace | null = set ? {
    set, value: oneOf<ListValue>(analysisValuesForSet(set), url.get("measure")),
    group: oneOf<Group>([...TASK_GROUPS, ...USAGE_GROUPS], url.get("group")), member: url.get("member"),
    days: readDays(url.get("bin")),
    ...url.get("model") !== null || url.get("effort") !== null ? { filter: { model: url.get("model"), effort: url.get("effort") } } : {},
  } : null;
  // A row needs its breakdown; a breakdown without a row is the whole of one that is counted from launches (skills,
  // tools, MCP: every launch that used one).
  if (list && (list.group === null ? list.member !== null : list.member === null && !WHOLE_GROUPS.has(list.group))) { list.group = null; list.member = null; }
  const card = url.get("card");
  const check = validCheck(url.get("check"));
  const drill = readDrill(url);
  const place: AnalysisPlace = { ...analysisFace({ span: readSpan(url.get("span")),
    tab: oneOf(ANALYSIS_TABS, url.get("purpose")) ?? undefined, filters: readFilters(url) }),
    list, card: card === null ? null : readCard(card) };
  if (check) place.check = check;
  if (drill) place.drill = drill;
  return place;
}

/** The comparison's URL fields (`withSize`, `withCheck`, …); a value the commands would refuse is left out. */
function readFilters(url: URLSearchParams): CompareFilters {
  const filters: CompareFilters = {};
  for (const name of COMPARE_FILTERS) {
    const value = url.get(filterKey(name));
    if (value && value.length <= 1024) filters[name] = value;
  }
  if (!oneOf(ANALYSIS_WORK_SIZES, filters.size ?? null)) delete filters.size;
  if (filters.since && !/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(filters.since)) delete filters.since;
  return filters;
}
const filterKey = <T extends CompareFilter>(name: T) => `with${name[0]!.toUpperCase()}${name.slice(1)}` as `with${Capitalize<T>}`;

/** The common drill-down's URL fields (`drill`, `drillTab`, `drillTask`, ...), or null unless the source is valid. */
function readDrill(url: URLSearchParams): DrillPlace | null {
  const source = oneOf(DRILL_SOURCES, url.get("drill"));
  if (!source) return null;
  const text = (suffix: string) => { const value = url.get(`drill${suffix}`); return value === null || value === "" ? null : value; };
  return normalizeDrill({
    source, tab: oneOf(DRILL_TABS, url.get("drillTab")) ?? "tasks",
    task: text("Task"), check: text("Check"), metric: oneOf(CHECK_METRICS, text("Metric")),
    cause: oneOf(FAILURE_CAUSES, text("Cause")), model: text("Model"), effort: text("Effort"),
    subjectMissing: url.get("drillSubjectMissing") === "1",
    facet: text("Facet") ?? undefined,
    by: oneOf(DIMENSION_BYS, text("By")) ?? undefined, key: text("Key") ?? undefined,
    days: readDays(text("Days")) ?? undefined,
    decisionBy: oneOf(["user", "ai"] as const, text("DecisionBy")) ?? undefined,
    decisionCode: oneOf(DECISION_CODES, text("DecisionCode")) ?? undefined,
    decisionCause: oneOf(CAUSES, text("DecisionCause")) ?? undefined,
    decisionAspect: oneOf(ASPECTS, text("DecisionAspect")) ?? undefined,
  });
}

const validCheck = (value?: string | null) => value && value.length <= ANALYSIS_CHECK_KEY_MAX_LENGTH ? value : null;

/** Keep only the tab and filters the selected source can use. */
export function normalizeDrill(selection: DrilldownSelection): DrillPlace {
  const { source, tab = "tasks", task, check, metric, cause, model, effort, subjectMissing } = selection;
  const { tabs, checkFilters, runFilters, axis, facets } = analysisDrillSources[source];
  const selectedTab = tabs.includes(tab) ? tab : "tasks";
  return {
    source, tab: selectedTab,
    ...selection.facet && facets?.includes(selection.facet) ? { facet: selection.facet } : {},
    ...axis && selection.by && selection.key ? { by: selection.by, key: selection.key } : {},
    ...selection.days ? { days: selection.days } : {},
    ...source === "decisions" ? {
      decisionBy: selection.decisionBy ?? "user", decisionCode: selection.decisionCode,
      decisionCause: selection.decisionCause, decisionAspect: selection.decisionAspect,
    } : {},
    task: task && task.length <= MAX_TASK_ID_LENGTH && TASK_SEGMENT.test(task) ? task : null,
    check: checkFilters ? validCheck(check) : null,
    metric: checkFilters ? metric ?? null : null,
    cause: runFilters ? cause ?? null : null,
    model: runFilters ? model || null : null,
    effort: runFilters ? effort || null : null,
    subjectMissing: !!subjectMissing && analysisDrillAllowsMissingSubject(selectedTab),
  };
}

/** The breakdowns whose whole has a list of its own (every launch that used any of them). */
const WHOLE_GROUPS = new Set<Group>(["skill", "tool", "mcp"]);
/** The values that say which face it is; the others say what is open over it. */
const FACE_KEYS = ["face", "span", "purpose", ...COMPARE_FILTERS.map(name => filterKey(name))] as const;
export const ANALYSIS_KEYS = [...FACE_KEYS, "list", "measure", "group", "member", "bin", "model", "effort", "card",
  "check", "drill", "drillTab", "drillTask", "drillCheck", "drillMetric", "drillCause", "drillModel", "drillEffort", "drillSubjectMissing", "drillFacet", "drillBy", "drillKey", "drillDays",
  "drillDecisionBy", "drillDecisionCode", "drillDecisionCause", "drillDecisionAspect"] as const;
/** The URL's values for a place, in one order, the defaults left out. */
export function analysisValues(place: AnalysisPlace | null): [typeof ANALYSIS_KEYS[number], string][] {
  if (!place) return [];
  const out: [typeof ANALYSIS_KEYS[number], string][] = [["face", "analysis"]];
  if (!sameSpan(place.span, DEFAULT_SPAN)) out.push(["span", spanText(place.span)]);
  if (place.tab) out.push(["purpose", place.tab]);
  for (const name of COMPARE_FILTERS) if (place.filters?.[name]) out.push([filterKey(name), place.filters[name]]);
  if (place.list) {
    out.push(["list", place.list.set]);
    if (place.list.value) out.push(["measure", place.list.value]);
    if (place.list.days) out.push(["bin", `${place.list.days.from}~${place.list.days.to}`]);
    if (place.list.group) out.push(["group", place.list.group]);
    if (place.list.group && place.list.member !== null) out.push(["member", place.list.member]);
    if (place.list.filter?.model) out.push(["model", place.list.filter.model]);
    if (place.list.filter?.effort) out.push(["effort", place.list.filter.effort]);
  }
  if (place.check) out.push(["check", place.check]);
  if (place.drill) {
    const { source, tab, task, check, metric, cause, model, effort, subjectMissing, facet, by, key, days, decisionBy, decisionCode, decisionCause, decisionAspect } = normalizeDrill(place.drill);
    out.push(["drill", source]);
    if (tab !== "tasks") out.push(["drillTab", tab]);
    if (task) out.push(["drillTask", task]);
    if (check) out.push(["drillCheck", check]);
    if (metric) out.push(["drillMetric", metric]);
    if (cause) out.push(["drillCause", cause]);
    if (model) out.push(["drillModel", model]);
    if (effort) out.push(["drillEffort", effort]);
    if (subjectMissing) out.push(["drillSubjectMissing", "1"]);
    if (facet) out.push(["drillFacet", facet]);
    if (by && key) out.push(["drillBy", by], ["drillKey", key]);
    if (days) out.push(["drillDays", `${days.from}~${days.to}`]);
    if (decisionBy) out.push(["drillDecisionBy", decisionBy]);
    if (decisionCode) out.push(["drillDecisionCode", decisionCode]);
    if (decisionCause) out.push(["drillDecisionCause", decisionCause]);
    if (decisionAspect) out.push(["drillDecisionAspect", decisionAspect]);
  }
  if (place.card) out.push(["card", place.card.end ? `${place.card.length}~${place.card.end}` : place.card.length]);
  return out;
}

/** What is open over the analysis, bottom first: the stack Back and × take away one at a time. */
export function analysisSurfaces(place: AnalysisPlace | null): string[] {
  if (!place) return [];
  const out: string[] = [];
  if (place.list) out.push(`list:${surfaceParams(analysisValues({ ...place, card: null, check: undefined, drill: undefined }))}`);
  if (place.check) out.push(`check:${place.check}`);
  if (place.drill) out.push(`drill:${surfaceParams(analysisValues({ ...place, list: null, card: null, check: undefined }))}`);
  if (place.card) out.push("card");
  return out;
}
const surfaceParams = (pairs: [string, string][]) => pairs.filter(([key]) => !(FACE_KEYS as readonly string[]).includes(key))
  .map(pair => pair.join("=")).join("&");
/** The one name of a layer, the same whatever span it is counted by. */
export const layerName = (layer: AnalysisLayer) => analysisSurfaces(layerOn(analysisHome(), layer)).at(-1) ?? "";
/** The place with only its `depth` bottom layers open. */
export function belowLayer(place: AnalysisPlace, depth: number): AnalysisPlace {
  const layers = analysisSurfaces(place).slice(0, Math.max(0, depth)).map(surface => surface.split(":")[0]);
  const next: AnalysisPlace = { ...analysisFace(place),
    list: layers.includes("list") ? place.list : null, card: layers.includes("card") ? place.card : null };
  if (layers.includes("drill") && place.drill) next.drill = place.drill;
  if (layers.includes("check") && place.check) next.check = place.check;
  return next;
}
/**
 * Whether going from one analysis to another is a step of its own, besides a layer opening (which every surface is):
 * coming to the analysis or leaving it, choosing another span, or choosing another target in a detail layer. Changing
 * only the share card's days keeps the step it was on.
 */
export function analysisMoved(before: AnalysisPlace | null, after: AnalysisPlace | null): boolean {
  if (!before || !after) return before !== after;
  const layers = (place: AnalysisPlace) => JSON.stringify(analysisValues({ ...place, card: null }));
  return !sameSpan(before.span, after.span) || layers(before) !== layers(after);
}

/** The whole days of a span, by the server's today and its first day of records. */
export function spanDays(span: Span, today: string, firstDay: string | null): { from: string; to: string } {
  if (!("period" in span)) return { from: span.from, to: span.to };
  const length = analysisPeriodDays[span.period];
  return { from: length === null ? analysisRecordStart({ firstDay, today }) : addDays(today, 1 - length), to: today };
}
export const periodOfLength = (length: number) => PERIODS.find(period => analysisPeriodDays[period] === length);

/**
 * The span as the commands take it: a named period ending today as it is; whole days as a named period of the same
 * length ending on their last day, else as the days themselves.
 */
export function spanQuery(span: Span): Record<string, string> {
  if ("period" in span) return { period: span.period };
  const length = daysBetween(span.from, span.to);
  const period = periodOfLength(length);
  return period ? { period, end: span.to } : { from: span.from, to: span.to };
}
/** The span `length` days before or after, kept within the record. */
export function stepSpan(days: { from: string; to: string }, direction: -1 | 1): { from: string; to: string } {
  const length = daysBetween(days.from, days.to);
  return { from: addDays(days.from, direction * length), to: addDays(days.to, direction * length) };
}

/**
 * A span as it is kept: whole days that end today and are as long as a named period are that period, so the period's
 * switch shows chosen and the URL stays short.
 */
export function settleSpan(days: { from: string; to: string }, today: string): Span {
  if (days.to !== today) return days;
  const length = daysBetween(days.from, days.to);
  const period = periodOfLength(length);
  return period ? { period } : days;
}
/**
 * The span the arrows move to: the span chosen now, a length of it earlier or later (whatever answer is still on screen),
 * kept within the record; null where there is nothing that way.
 */
export function stepChosen(span: Span, head: { today: string; firstDay: string | null }, direction: -1 | 1): Span | null {
  const next = stepSpan(spanDays(span, head.today, head.firstDay), direction);
  if (direction < 0 ? !head.firstDay || next.from < head.firstDay : next.to > head.today) return null;
  return settleSpan(next, head.today);
}

/** The span of the same length that ends today, or null where the chosen one already does. */
export function spanNow(span: Span, today: string): Span | null {
  if (!("from" in span) || span.to >= today) return null;
  return settleSpan({ from: addDays(today, 1 - daysBetween(span.from, span.to)), to: today }, today);
}

/** The card's days as the URL says them: a length, and after `~` the day it ends on when that is not today. */
function readCard(value: string): CardSpan {
  const [length, end] = value.split("~");
  return { length: oneOf(CARD_PERIODS, length ?? null) ?? "7d", end: isDay(end) ? end : null };
}
/** The card's days as the analysis shows them: its length (a week for a day or any other length) and its last day. */
export function cardSpanOf(span: Span): CardSpan {
  if ("period" in span) return { length: span.period === "today" ? "7d" : span.period, end: null };
  return { length: daysBetween(span.from, span.to) === analysisPeriodDays["28d"] ? "28d" : "7d", end: span.to };
}
/**
 * The days the card is counted for: its length ending on its day. The whole record ending on a day is asked as the days
 * from the record's first (`firstDay`, null while unknown: not yet asked).
 */
export function cardDays(card: CardSpan, firstDay: string | null): Span | null {
  if (!card.end) return { period: card.length };
  if (card.length !== "all") return { from: addDays(card.end, 1 - analysisPeriodDays[card.length]), to: card.end };
  return firstDay ? { from: firstDay < card.end ? firstDay : card.end, to: card.end } : null;
}
