import { i18n } from "@alpacawork/i18n";
import { analysisWaitKinds } from "@alpacawork/contract/analysis";
import { dayWithWeekday, duration, format, waitDuration, type Kind } from "./format";
import type { ListValue } from "./contract";
import type { DrillPlace, DrillSource, ListPlace } from "./place";

/**
 * What a list says of itself: its title (the number it was opened from), the name of its column (what each task's
 * value is) and how a value is written. Lists without a measurement show each task's outcome.
 */
const word = (key: string, options?: Record<string, unknown>) => i18n.t(`analysis:${key}`, options);

/** `column`: the name of its amounts, where the list's own name says which tasks they went to instead. */
type Measure = { name: string; column?: string; format: Kind | ((amount: number) => string) };
const judgmentMeasure = { name: "judgments.count", format: "times" } as const;
const waitMeasure = { name: "waitAges.title", format: waitDuration };
const MEASURES: Record<ListValue, Measure> = {
  lead: { name: "def.leadName", format: duration },
  submits: { name: "until.submits", format: "times" },
  questions: { name: "until.questions", format: "questions" },
  deliverablePrs: { name: "until.deliverablePrs", format: "prs" },
  you: { name: "time.you", format: duration },
  ai: { name: "time.ai", format: duration },
  other: { name: "time.other", format: duration },
  launches: { name: "usage.launches", format: "times" },
  runMs: { name: "usage.runMs", format: duration },
  newConversations: { name: "usage.newConversations", format: "times" },
  tokens: { name: "usage.tokens", format: "tokens" },
  output: { name: "usage.output", format: "tokens" },
  outputSpeed: { name: "trend.speed", format: "speed" },
  input: { name: "usage.input", format: "tokens" },
  cache: { name: "usage.cache", format: "tokens" },
  cost: { name: "compare.cost", column: "list.periodCost", format: "money" },
  wasted: { name: "usage.wasted", column: "usage.tokens", format: "tokens" },
  wastedStopped: { name: "outcome.stopped", column: "usage.tokens", format: "tokens" },
  wastedStalled: { name: "usage.wastedStalled", column: "usage.tokens", format: "tokens" },
  calls: { name: "usage.calls", format: "times" },
  answers: judgmentMeasure, accepts: judgmentMeasure, sendBacks: judgmentMeasure, stops: judgmentMeasure,
  review: waitMeasure, answer: waitMeasure,
  under1Day: waitMeasure, from1To3Days: waitMeasure, from3To7Days: waitMeasure, atLeast7Days: waitMeasure,
};
function measureOf({ set, value, group }: ListPlace): Measure | null {
  // A skill counts once in each launch that used it.
  if (value === "calls" && group === "skill") return { ...MEASURES.calls, name: "usage.skillUses" };
  return value ? MEASURES[value] : set === "judged" ? judgmentMeasure : set === "waitingForUser" ? waitMeasure : null;
}

/** What a list lists (the number it was opened from): a count's own name, or, for an amount of the AI's use, the tasks it went to. */
export function listTitle(list: ListPlace): string {
  if (list.set === "judged") return word(`judgments.${list.value ?? "title"}`);
  if (list.set === "waitingForUser") {
    if (!list.value) return word("waitingForUser.title");
    return word(analysisWaitKinds.some(kind => kind === list.value) ? `time.${list.value}` : `waitAges.${list.value}`);
  }
  if (list.value === "questions") return word("until.questionsList");
  if (list.value === "deliverablePrs") return word("until.deliverablePrsList");
  const measure = list.set === "used" && measureOf(list);
  if (measure) return word("list.usedTitle", { name: word(measure.name) });
  return word({ passed: "tasks.passed", reworked: "tasks.reworked", stopped: "tasks.stopped", accepted: "tasks.accepted", finished: "tasks.finished", used: "usage.tasks" }[list.set]);
}
/** The amounts a drill-down's tasks are told by, where its number is one: what of a row, and how it is written. */
type DrillAmount = { of: "tokens" | "runMs" | "cost"; format: Kind | ((amount: number) => string); name?: string; column?: string };
const DRILL_AMOUNTS: Record<string, DrillAmount> = {
  cost: { of: "cost", format: "money", name: "compare.cost", column: "compare.costOne" },
  tokens: { of: "tokens", format: "tokens" }, firstTokens: { of: "tokens", format: "tokens" }, laterTokens: { of: "tokens", format: "tokens" },
  aiMs: { of: "runMs", format: duration }, thisTaskWaitMs: { of: "runMs", format: duration },
};
const facetWord = (source: DrillSource, facet: string) => word(`overview.metric.${facet === "corrected" && source === "acceptance" ? "withCorrections" : facet}`);

/** What a drill-down lists: its title is the most particular of its conditions, the number that was pressed, and `about` the others. */
export function drillWords({ source, check, metric, facet, cause, decisionBy, decisionCode, decisionCause, decisionAspect }: DrillPlace): { title: string; about: string[] } {
  const whole = word(`overview.source.${source}`);
  const named = facet && facetWord(source, facet);
  // "Once" says nothing of what it counts by itself.
  const own = named && (source === "multipleSendBacks" ? `${whole} ${named}` : DRILL_AMOUNTS[facet] ? word("list.usedTitle", { name: DRILL_AMOUNTS[facet].name ? word(DRILL_AMOUNTS[facet].name) : named }) : named);
  const [title, ...rest] = [decisionAspect && word(`aspect.${decisionAspect}`), decisionCause && word(`cause.${decisionCause}`), decisionCode && word(`overview.decision.${decisionCode}`),
    cause && word(`overview.failure.${cause}`), own, metric && word(`overview.metric.${metric}`)].filter(each => !!each) as string[];
  return title === undefined ? { title: whole, about: check ? [check] : [] }
    : { title, about: [check, ...rest, decisionBy && word(`overview.metric.${decisionBy}`), title.startsWith(whole) ? null : whole].filter(each => !!each) as string[] };
}

/** The sources whose records are times something happened; the others count things. */
const TIMES: ReadonlySet<DrillSource> = new Set(["decisions", "multipleSendBacks", "runFailures", "launches", "turnActivity"]);
/** The column of a drill-down's tasks: the amount pressed, else how many records of each task it counts; none where each task counts once. */
export function drillMeasure({ source, facet }: DrillPlace): { column: string; write: (row: { count: number; tokens: number | null; runMs: number | null; cost: number | null }) => string; amount: boolean } | null {
  const amount = facet && DRILL_AMOUNTS[facet];
  if (amount) return { column: amount.column ? word(amount.column) : facetWord(source, facet), amount: true, write: row => {
    const value = row[amount.of];
    return value === null ? "—" : typeof amount.format === "function" ? amount.format(value) : format(amount.format, value);
  } };
  return source === "acceptance" || source === "dimensionAcceptance" ? null
    : { column: word(`overview.source.${source}`), amount: false, write: ({ count }) => format(TIMES.has(source) ? "times" : "tasks", count) };
}

/** The name of the cost column: a list that counts Runs says what those of its days cost, any other what each task cost up to its acceptance, or so far. */
export const costColumn = (countsRuns: boolean) => word(countsRuns ? "list.periodCost" : "compare.costOne");

/**
 * A list's heading: what it lists, then how many tasks, apart ("出力のタスク・3件", "Output · 3 tasks"). The count
 * always says it counts tasks, in English too (which writes no count word elsewhere): beside a name like "Output" a
 * bare number would read as the amount.
 */
export const heading = (title: string, count: string) => `${title}${word("sep")}${count}`;
export const listCount = (count: number) => word("list.count", { count, n: count.toLocaleString(i18n.resolvedLanguage ?? "en") });
export const waitingListTime = (day: string, today: string) =>
  day === today ? word("list.asOfNow") : word("list.asOfDay", { day: dayWithWeekday(day) });

export function listMeasure(list: ListPlace) {
  const measure = measureOf(list);
  if (!measure) return null;
  const kind = measure.format;
  return { column: word(measure.column ?? measure.name), write: typeof kind === "function" ? kind : (amount: number) => format(kind, amount) };
}

/**
 * Whether a list shows the column of the day each task finished, decided by what the list is, never by the rows read
 * so far. Lists of tasks waiting at a snapshot omit it. Lists of tasks ending on a single day already say that day
 * in the heading. Usage and judgment lists can include tasks ending on any day, so they always show the column.
 */
export const showsDays = (list: Pick<ListPlace, "set">, days: { from: string; to: string } | null) =>
  list.set !== "waitingForUser" && (list.set === "used" || list.set === "judged" || !days || days.from !== days.to);
