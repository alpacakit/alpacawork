import { automationIdSchema } from "@alpacawork/contract/automation";
import type { AutomationEventKind } from "@alpacawork/contract/automation-program";
import { automationPanes, automationViewOf, type AutomationView } from "@/domain/viewer-target";
export { automationPanes, type AutomationPane, type AutomationView } from "@/domain/viewer-target";

/**
 * Where the automations face stands, as the URL says it (`face=automations`): the table, run history, calendar, or lifecycle. One automation is not a place of the face: it opens in the reader's window
 * over whatever face is shown (`OpenAutomation`), as a task does.
 */
export const tabs = ["list", "runs", "calendar", "lifecycle"] as const;
export type AutomationsPane = typeof tabs[number];
/** The stretches of days the calendar shows. */
export const periods = ["day", "week", "month"] as const;
export type CalendarPeriod = typeof periods[number];
/** The scope of an automation that belongs to no project. */
export const GLOBAL_SCOPE = "global";
export const triggers = ["schedule", "request", "question", "report", "comment", "run", "task", "signal"] as const satisfies readonly AutomationEventKind[];
/** Who can be chosen as the one behind it: anyone over every trigger, and whose AI among runs. */
export const actors = { any: ["user", "coordinator", "ai"], run: ["owner", "member"] } as const;
const allActors = [...actors.any, ...actors.run] as const;
export const actorsFor = (trigger: AutomationsPlace["trigger"]): readonly typeof allActors[number][] =>
  trigger === "run" ? allActors : actors.any;
export const states = ["todo", "doing", "waiting", "held", "done", "stopped"] as const;
export const conditions = ["with", "without"] as const;
export const actions = ["tasks", "ai", "send", "local", "report"] as const;
export const results = ["result", "failed"] as const;
export const hooks = ["http", "cli"] as const;
export type AutomationsPlace = {
  tab: AutomationsPane;
  /** The calendar's stretch of days and the day it stands at; without them a day, and today, also tomorrow. */
  period?: Exclude<CalendarPeriod, "day">;
  day?: string;
  /** The month shown (YYYY-MM), where the day is one of the month beside it that fills up its weeks. */
  month?: string;
  /** The calendar also shows when the automations that are off would run. */
  off?: "shown";
  /** The one project shown (`GLOBAL_SCOPE`: those of none). */
  scope?: string;
  trigger?: typeof triggers[number];
  from?: typeof states[number];
  to?: typeof states[number];
  by?: typeof allActors[number];
  hook?: typeof hooks[number];
  condition?: typeof conditions[number];
  action?: typeof actions[number];
  result?: typeof results[number];
};

export const automationsHome: AutomationsPlace = { tab: "list" };

const CALENDAR_KEYS = ["period", "day", "month", "off"] as const;
/** What the calendar itself is set to, apart from what the automations are narrowed by. Every key has to be named, so that a new one is left out nowhere. */
export type CalendarSettings = { [Key in typeof CALENDAR_KEYS[number]]: AutomationsPlace[Key] };
export const calendarSettings = ({ period, day, month, off }: AutomationsPlace): CalendarSettings => ({ period, day, month, off });

type Values = { get: (key: string) => string | null };
const choice = <T extends string>(values: readonly T[], value: string | null) => values.find(each => each === value);

/** Keep only refinements belonging to the selected trigger. */
export function automationPlace(place: AutomationsPlace): AutomationsPlace {
  const { trigger } = place;
  return { ...place,
    from: trigger === "task" ? place.from : undefined, to: trigger === "task" ? place.to : undefined,
    by: choice(actorsFor(trigger), place.by ?? null),
    hook: trigger === "signal" ? place.hook : undefined };
}

/** The automations face the URL names, or null on another face. */
export function readAutomations(url: Values): AutomationsPlace | null {
  if (url.get("face") !== "automations") return null;
  const tab = choice(tabs, url.get("automations")) ?? "list";
  return automationPlace({ tab, ...tab === "calendar" && readCalendar(url), scope: url.get("scope") || undefined,
    trigger: choice(triggers, url.get("trigger")), from: choice(states, url.get("from")), to: choice(states, url.get("to")),
    by: choice(allActors, url.get("by")), hook: choice(hooks, url.get("hook")),
    condition: choice(conditions, url.get("condition")), action: choice(actions, url.get("action")),
    result: tab === "runs" ? choice(results, url.get("result")) : undefined });
}

function readCalendar(url: Values): CalendarSettings {
  const period = choice(["week", "month"], url.get("period")), day = url.get("day"), month = url.get("month");
  return { period, day: day && isDay(day) ? day : undefined,
    month: period === "month" && month && isDay(`${month}-01`) ? month : undefined,
    off: choice(["shown"], url.get("off")) };
}
const isDay = (value: string) => /^\d{4}-\d\d-\d\d$/.test(value) && new Date(`${value}T00:00:00Z`).toJSON()?.startsWith(value) === true;

const FILTER_KEYS = ["scope", "trigger", "from", "to", "by", "hook", "condition", "action", "result"] as const;
export const AUTOMATIONS_KEYS = ["face", "automations", ...CALENDAR_KEYS, ...FILTER_KEYS] as const;
/** The URL's values for a place, in one order. */
export function automationsValues(place: AutomationsPlace | null): [typeof AUTOMATIONS_KEYS[number], string][] {
  if (!place) return [];
  const values: ReturnType<typeof automationsValues> = [["face", "automations"]];
  if (place.tab !== "list") values.push(["automations", place.tab]);
  if (place.tab === "calendar") for (const key of CALENDAR_KEYS) if (place[key]) values.push([key, place[key]]);
  for (const key of FILTER_KEYS) {
    const value = place[key];
    if (value && (key !== "result" || place.tab === "runs")) values.push([key, value]);
  }
  return values;
}

/** Each tab is a place of its own; a filter is not. */
export function automationsMoved(before: AutomationsPlace | null, after: AutomationsPlace | null): boolean {
  if (!before || !after) return before !== after;
  return before.tab !== after.tab;
}
/** Each tab is a step, and so is each move of the calendar in time, which leaves what is open beside it. */
export const automationsStepped = (before: AutomationsPlace | null, after: AutomationsPlace | null): boolean => automationsMoved(before, after)
  || calendarStand(before) !== calendarStand(after);
/** Where the calendar stands in time, or null on another tab. */
export const calendarStand = (place: AutomationsPlace | null): string | null =>
  place?.tab === "calendar" ? `${place.period ?? "day"}:${place.day ?? ""}:${place.month ?? ""}` : null;

/** The automation open in the reader's window (`automation=A12` and its view), on any face. */
export type OpenAutomation = { id: string } & AutomationView;
export const automationResults: AutomationView = { pane: "log" };
/** Where a result opens: the one run it stands for, or its runs by their times. */
export const runsView = (newest: number, count: number): AutomationView => count > 1 ? { pane: "log", runs: newest } : { pane: "log", run: newest };
/** What stands under the page on top: a list of changes under the one opened, a run under its changes, the runs under one run, the results under the runs. */
export const underPage = ({ pane, runs, run, runChanges, change }: AutomationView): AutomationView => change !== undefined ? automationViewOf({ pane, runs, run, runChanges }) : runChanges ? { pane, ...runs !== undefined && { runs }, run } : run !== undefined && runs !== undefined ? { pane, runs } : { pane };
export const sameView = (a: AutomationView, b: AutomationView) => a.pane === b.pane && a.runs === b.runs && a.run === b.run && a.runChanges === b.runChanges && a.change === b.change;
/** Whether going from one view to the other is a step to go back from; going on along a list of changes, or back to it, is not. */
export const viewStepped = (a: AutomationView, b: AutomationView) => !sameView(a.change !== undefined ? { ...underPage(a), ...b.change !== undefined && { change: b.change } } : a, b);

export const OPEN_AUTOMATION_KEYS = ["automation", "automationTab", "automationRuns", "automationRun", "automationRunChanges", "automationChange"] as const;
/** The automation the URL opens, or null. */
export function readOpenAutomation(url: Values): OpenAutomation | null {
  const id = url.get("automation");
  if (id === null || !automationIdSchema.safeParse(id).success) return null;
  const pane = choice(automationPanes, url.get("automationTab")) ?? "log";
  const change = runNumber(url.get("automationChange"));
  if (pane !== "log") return { id, pane, ...pane === "changes" && change !== undefined && { change } };
  const runs = runNumber(url.get("automationRuns")), run = runNumber(url.get("automationRun"));
  return { id, pane, ...runs !== undefined && { runs }, ...run !== undefined && { run, ...url.get("automationRunChanges") === "1" && { runChanges: true, ...change !== undefined && { change } } } };
}
function runNumber(value: string | null): number | undefined {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}
export function openAutomationValues(open: OpenAutomation | null): [typeof OPEN_AUTOMATION_KEYS[number], string][] {
  if (!open) return [];
  const values: ReturnType<typeof openAutomationValues> = [["automation", open.id]];
  if (open.pane !== "log") values.push(["automationTab", open.pane]);
  if (open.runs !== undefined) values.push(["automationRuns", String(open.runs)]);
  if (open.run !== undefined) values.push(["automationRun", String(open.run)]);
  if (open.runChanges) values.push(["automationRunChanges", "1"]);
  if (open.change !== undefined) values.push(["automationChange", String(open.change)]);
  return values;
}
