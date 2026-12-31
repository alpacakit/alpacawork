import type { Automation, ListedAutomation } from "@/features/automations/shape";

/**
 * The rules the automation screens read an automation by: when it runs by the clock, in words the screen writes itself
 * (the AI that wrote it never writes them), and which group of the table it stands in.
 */

/** A time of day, as the cron's minute and hour fields name it. */
export type Clock = { hour: number; minute: number };

/** The days a schedule runs on; those of the week say the `months` they run in when some are left out. */
export type ScheduleDays =
  | { kind: "daily" | "weekdays" | "weekends"; months: number[] | null }
  | { kind: "weekly"; days: number[]; months: number[] | null }
  | { kind: "monthly"; days: number[] }
  | { kind: "yearly"; dates: { month: number; day: number }[] };

/** When it runs within such a day: around the whole day, evenly from one time to another, or at each of a few times. */
export type ScheduleTimes =
  | { kind: "everyMinutes"; minutes: number }
  | { kind: "hourly"; minutes: number[] }
  | { kind: "everyHours"; hours: number; minute: number }
  | { kind: "between"; from: Clock; to: Clock; everyMinutes: number }
  | { kind: "at"; times: Clock[] };

/**
 * When a schedule runs, as the parts the screen has words for: any of `days` (a cron that names both days of the month
 * and days of the week runs on either), at `times`.
 */
export type ScheduleShape = { days: ScheduleDays[]; times: ScheduleTimes };

/** The most days, dates or times said one by one: past it, reading them all tells less than the expression. */
const MOST_LISTED = 16;
/** Times of a day at even steps are said by their step from this many on; fewer read better one by one. */
const FEWEST_STEPPED = 6;

const DAY_NAMES = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const MONTH_NAMES = ["", "JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
/** The longest each month gets (February in a leap year). */
const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * The values a cron field names from `min` to `max`, in order and without repeats: `*`, numbers, names, ranges, steps
 * and lists of them. Null for anything else (`L`, `#`…).
 */
function valuesOf(field: string, min: number, max: number, names: readonly string[] = []): number[] | null {
  const valueOf = (text: string): number | null => {
    const named = text ? names.indexOf(text.toUpperCase()) : -1;
    const value = named >= 0 ? named : /^\d+$/.test(text) ? Number(text) : null;
    return value !== null && value >= min && value <= max ? value : null;
  };
  const values = new Set<number>();
  for (const part of field.split(",")) {
    const [, range, first, last, step] = /^(\*|(\w+)(?:-(\w+))?)(?:\/(\d+))?$/.exec(part) ?? [];
    // A step needs a range to walk: "5/15" is not one every reader of cron takes.
    if (range === undefined || step !== undefined && (Number(step) < 1 || range !== "*" && last === undefined)) return null;
    const from = first === undefined ? min : valueOf(first), to = first === undefined ? max : valueOf(last ?? first);
    if (from === null || to === null || to < from) return null;
    for (let value = from; value <= to; value += Number(step ?? 1)) values.add(value);
  }
  return [...values].sort((a, b) => a - b);
}

/** The step between values that stand evenly apart; null for uneven ones. */
function evenStep(values: readonly number[]): number | null {
  const step = values.length > 1 ? values[1]! - values[0]! : 0;
  return step > 0 && values.every((value, at) => at === 0 || value - values[at - 1]! === step) ? step : null;
}
/** The step of values that go around a whole `cycle` evenly from 0, the last one to the next cycle's first included. */
const cycleStep = (values: readonly number[], cycle: number): number | null =>
  values[0] === 0 && evenStep(values) === cycle / values.length ? cycle / values.length : null;

function timesOf(minuteField: string, hourField: string): ScheduleTimes | null {
  const minutes = valuesOf(minuteField, 0, 59), hours = valuesOf(hourField, 0, 23);
  if (!minutes || !hours) return null;
  if (hours.length === 24) {
    const step = cycleStep(minutes, 60);
    if (step) return { kind: "everyMinutes", minutes: step };
    if (minutes.length <= MOST_LISTED) return { kind: "hourly", minutes };
  }
  // Hours written as a step are said as one only when it goes evenly around the day: "*/5" leaves 4 hours after 20:00.
  const hourStep = hourField.startsWith("*/") ? cycleStep(hours, 24) : null;
  if (hourStep && minutes.length === 1) return { kind: "everyHours", hours: hourStep, minute: minutes[0]! };
  const clock = (time: number): Clock => ({ hour: Math.floor(time / 60), minute: time % 60 });
  const times = hours.flatMap(hour => minutes.map(minute => hour * 60 + minute));
  const step = times.length >= FEWEST_STEPPED ? evenStep(times) : null;
  if (step) return { kind: "between", from: clock(times[0]!), to: clock(times.at(-1)!), everyMinutes: step };
  return times.length <= MOST_LISTED ? { kind: "at", times: times.map(clock) } : null;
}

function weekDaysOf(field: string, months: number[] | null): ScheduleDays | null {
  // 7 is Sunday too.
  const named = valuesOf(field, 0, field.startsWith("*") ? 6 : 7, DAY_NAMES);
  if (!named) return null;
  const days = [...new Set(named.map(day => day % 7))].sort((a, b) => a - b);
  const key = days.join();
  const kind = key === "0,1,2,3,4,5,6" ? "daily" : key === "1,2,3,4,5" ? "weekdays" : key === "0,6" ? "weekends" : null;
  return kind ? { kind, months } : { kind: "weekly", days, months };
}

/** The parts of a five-field cron (minute, hour, day of month, month, day of week); null when the screen has no words for it. */
export function scheduleShape(cron: string): ScheduleShape | null {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields as [string, string, string, string, string];
  const times = timesOf(minute, hour);
  const monthDays = valuesOf(dayOfMonth, 1, 31);
  const named = valuesOf(month, 1, 12, MONTH_NAMES);
  if (!times || !monthDays || !named) return null;
  const months = named.length === 12 ? null : named;
  const weekDays = weekDaysOf(dayOfWeek, months);
  if (!weekDays) return null;
  if (dayOfMonth === "*") return { days: [weekDays], times };
  const onWeekDays = dayOfWeek === "*" ? [] : [weekDays];
  if (monthDays.length === 31 || onWeekDays.some(({ kind }) => kind === "daily")) return { days: [{ kind: "daily", months }], times };
  // A date no calendar has (30 February) never runs.
  const dates = months?.flatMap(at => monthDays.filter(day => day <= MONTH_DAYS[at - 1]!).map(day => ({ month: at, day })));
  if ((dates ?? monthDays).length > MOST_LISTED) return null;
  const onMonthDays: ScheduleDays[] = !dates ? [{ kind: "monthly", days: monthDays }] : dates.length ? [{ kind: "yearly", dates }] : [];
  const days = [...onMonthDays, ...onWeekDays];
  return days.length ? { days, times } : null;
}

/** A time of day as the screen writes it: 9:00, 13:30. */
export const clockText = ({ hour, minute }: Clock) => `${hour}:${String(minute).padStart(2, "0")}`;

/** The groups of the automations table, in its order: those asking for a look, those on, then drafts and those off. */
export type AutomationGroup = "attention" | "on" | "rest";
type Grouped = Pick<Automation, "enabled" | "attention">;
export const groupOf = (automation: Grouped): AutomationGroup =>
  automation.attention.length ? "attention" : automation.enabled ? "on" : "rest";

/** What a list's row that is off, and asks for nothing, is written with (`[data-off]`, tokens.css); the row that is open keeps its ink. */
export const offRow = (automation: Grouped, open: boolean) => ({ "data-off": !open && groupOf(automation) === "rest" || undefined });

/** Whether what happens on tasks starts it, not a schedule or a signal. */
export const startsOnTasks = (when: ListedAutomation["latest"]["when"]) => when.on.some(({ event, where }) => event !== "schedule" && event !== "signal"
  // What is said in the coordinator's chat is on no task.
  && ![where.role ?? where.to].flat().every(who => who === "coordinator"));

/** Whether what happens on a project's tasks is what starts an automation, turned on or not (one with no project watches every project's). */
export const startsOnTasksOf = (automation: Pick<ListedAutomation, "project" | "live" | "latest">, project: string | null) =>
  startsOnTasks((automation.live ?? automation.latest).when) && (automation.project === null || automation.project === project);

/**
 * The marks beside an automation's name, when it is not simply on: off, or a draft (never turned on), or a new version
 * waiting to replace the running one.
 */
export type NameMark = "draft" | "off" | "awaiting";
export function nameMarks(automation: Pick<Automation, "enabled" | "everEnabled" | "awaitingEnable"> & Partial<Pick<Automation, "disabledReason">>): NameMark[] {
  if (automation.enabled) return automation.awaitingEnable ? ["awaiting"] : [];
  return automation.everEnabled || automation.disabledReason ? ["off"] : ["draft"];
}

/** Which day a time falls on, from `now`, in the screen's own time zone: today, tomorrow, or another date. */
export function dayFrom(at: Date, now: Date): "today" | "tomorrow" | "other" {
  const day = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((day(at) - day(now)) / 86_400_000);
  return days === 0 ? "today" : days === 1 ? "tomorrow" : "other";
}

/** Whether a project's automations show while the list is narrowed to `project` (null: every project). */
export function inProject(automationProject: string | null, project: string | null,
  projects: readonly { id: string; parentId: string | null }[]): boolean {
  if (project === null || automationProject === null) return true;
  let at: string | null = automationProject;
  const seen = new Set<string>();
  while (at !== null && !seen.has(at)) {
    if (at === project) return true;
    seen.add(at);
    at = projects.find(item => item.id === at)?.parentId ?? null;
  }
  return false;
}
