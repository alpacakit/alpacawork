import { i18n } from "@alpacawork/i18n";
import { analysisUsageValues, analysisWaitKinds } from "@alpacawork/contract/analysis";
import { dayWithWeekday, duration, format, waitDuration, type Kind } from "./format";
import type { ListValue } from "./contract";
import type { ListPlace } from "./place";

/**
 * What a list says of itself: its title (the number it was opened from), the name of its column (what each task's
 * value is) and how a value is written. Lists without a measurement show each task's outcome.
 */
const word = (key: string, options?: Record<string, unknown>) => i18n.t(`analysis:${key}`, options);

type Measure = { name: string; format: Kind | ((amount: number) => string) };
const judgmentMeasure = { name: "judgments.count", format: "times" } as const;
const waitMeasure = { name: "waitAges.title", format: waitDuration };
const MEASURES: Record<ListValue, Measure> = {
  lead: { name: "def.leadName", format: duration },
  submits: { name: "until.submits", format: "times" },
  questions: { name: "until.questions", format: "questions" },
  deliverablePrs: { name: "until.deliverablePrs", format: "prs" },
  mentionedPrs: { name: "until.mentionedPrs", format: "prs" },
  you: { name: "time.you", format: duration },
  ai: { name: "time.ai", format: duration },
  other: { name: "time.other", format: duration },
  launches: { name: "usage.launches", format: "times" },
  runMs: { name: "usage.runMs", format: duration },
  newConversations: { name: "usage.newConversations", format: "times" },
  tokens: { name: "usage.tokens", format: "tokens" },
  output: { name: "usage.output", format: "tokens" },
  input: { name: "usage.input", format: "tokens" },
  cache: { name: "usage.cache", format: "tokens" },
  wasted: { name: "usage.wasted", format: "tokens" },
  wastedStopped: { name: "outcome.stopped", format: "tokens" },
  wastedStalled: { name: "usage.wastedStalled", format: "tokens" },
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
const USAGE = new Set<ListValue>(analysisUsageValues);

/** What a list lists (the number it was opened from): a count's own name, or, for an amount of the AI's use, the tasks it went to. */
export function listTitle(list: ListPlace): string {
  if (list.set === "judged") return word(`judgments.${list.value ?? "title"}`);
  if (list.set === "waitingForUser") {
    if (!list.value) return word("waitingForUser.title");
    return word(analysisWaitKinds.some(kind => kind === list.value) ? `time.${list.value}` : `waitAges.${list.value}`);
  }
  if (list.value === "questions") return word("until.questionsList");
  if (list.value === "deliverablePrs") return word("until.deliverablePrsList");
  if (list.value === "mentionedPrs") return word("until.mentionedPrsList");
  const measure = list.set === "used" && measureOf(list);
  if (measure) return word("list.usedTitle", { name: word(measure.name) });
  return word({ passed: "tasks.passed", reworked: "tasks.reworked", stopped: "tasks.stopped", accepted: "tasks.accepted", finished: "tasks.finished", used: "usage.tasks" }[list.set]);
}
/**
 * A list's heading: what it lists, then how many tasks, apart ("出力のタスク・3件", "Output · 3 tasks"). The count
 * always says it counts tasks, in English too (which writes no count word elsewhere): beside a name like "Output" a
 * bare number would read as the amount.
 */
export const listHeading = (list: ListPlace, count: number) => `${listTitle(list)}${word("sep")}${word("list.count", { count, n: count.toLocaleString(i18n.resolvedLanguage ?? "en") })}`;
export const waitingListTime = (day: string, today: string) =>
  day === today ? word("list.asOfNow") : word("list.asOfDay", { day: dayWithWeekday(day) });
export const usageValue = (value: ListValue | null) => value !== null && USAGE.has(value);

export function listMeasure(list: ListPlace) {
  const measure = measureOf(list);
  if (!measure) return null;
  const kind = measure.format;
  return { column: word(measure.name), write: typeof kind === "function" ? kind : (amount: number) => format(kind, amount) };
}

/**
 * Whether a list shows the column of the day each task finished, decided by what the list is, never by the rows read
 * so far. Lists of tasks waiting at a snapshot omit it. Lists of tasks ending on a single day already say that day
 * in the heading. Usage and judgment lists can include tasks ending on any day, so they always show the column.
 */
export const showsDays = (list: Pick<ListPlace, "set">, days: { from: string; to: string } | null) =>
  list.set !== "waitingForUser" && (list.set === "used" || list.set === "judged" || !days || days.from !== days.to);
