import { automationIdSchema } from "@alpacawork/contract/automation";
import type { AutomationEventKind } from "@alpacawork/contract/automation-program";

/**
 * Where the automations face stands, as the URL says it (`face=automations`): the table, calendar, or run history. One automation is not a place of the face: it opens in the reader's window
 * over whatever face is shown (`OpenAutomation`), as a task does.
 */
export type AutomationsPane = "list" | "calendar" | "runs";
export const triggers = ["schedule", "request", "question", "report", "comment", "run", "task", "signal"] as const satisfies readonly AutomationEventKind[];
/** Who the two triggers narrowed by an actor can be narrowed to. */
export const actors = { request: ["user", "coordinator", "ai"], run: ["owner", "member"] } as const;
const allActors = [...actors.request, ...actors.run] as const;
export const states = ["todo", "doing", "waiting", "held", "done", "stopped"] as const;
export const conditions = ["with", "without"] as const;
export const actions = ["tasks", "ai", "send", "local", "report"] as const;
export const results = ["result", "failed"] as const;
export const hooks = ["http", "cli"] as const;
export type AutomationsPlace = {
  tab: AutomationsPane;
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

type Values = { get: (key: string) => string | null };
const choice = <T extends string>(values: readonly T[], value: string | null) => values.find(each => each === value);

/** Keep only refinements belonging to the selected trigger. */
export function automationPlace(place: AutomationsPlace): AutomationsPlace {
  const { trigger } = place;
  return { tab: place.tab, trigger, condition: place.condition, action: place.action,
    result: place.result,
    from: trigger === "task" ? place.from : undefined, to: trigger === "task" ? place.to : undefined,
    by: trigger === "request" || trigger === "run" ? choice<typeof allActors[number]>(actors[trigger], place.by ?? null) : undefined,
    hook: trigger === "signal" ? place.hook : undefined };
}

/** The automations face the URL names, or null on another face. */
export function readAutomations(url: Values): AutomationsPlace | null {
  if (url.get("face") !== "automations") return null;
  const tab = url.get("automations");
  return automationPlace({ tab: tab === "calendar" || tab === "runs" ? tab : "list",
    trigger: choice(triggers, url.get("trigger")), from: choice(states, url.get("from")), to: choice(states, url.get("to")),
    by: choice(allActors, url.get("by")), hook: choice(hooks, url.get("hook")),
    condition: choice(conditions, url.get("condition")), action: choice(actions, url.get("action")),
    result: tab === "runs" ? choice(results, url.get("result")) : undefined });
}

const FILTER_KEYS = ["trigger", "from", "to", "by", "hook", "condition", "action", "result"] as const;
export const AUTOMATIONS_KEYS = ["face", "automations", ...FILTER_KEYS] as const;
/** The URL's values for a place, in one order. */
export function automationsValues(place: AutomationsPlace | null): [typeof AUTOMATIONS_KEYS[number], string][] {
  if (!place) return [];
  const values: ReturnType<typeof automationsValues> = [["face", "automations"]];
  if (place.tab !== "list") values.push(["automations", place.tab]);
  for (const key of FILTER_KEYS) {
    const value = place[key];
    if (value && (key !== "result" || place.tab === "runs")) values.push([key, value]);
  }
  return values;
}

/** Each tab is a step; a filter is not. */
export function automationsMoved(before: AutomationsPlace | null, after: AutomationsPlace | null): boolean {
  if (!before || !after) return before !== after;
  return before.tab !== after.tab;
}

/** What of the automation open is shown: what its runs came to (`log`), what it does (`about`), the changes behind it (`changes`), its program (`code`), the files it keeps (`files`). */
export const panes = ["log", "about", "changes", "code", "files"] as const;
export type AutomationPane = typeof panes[number];
/**
 * What of an automation is shown. Over its results (`log`) stand the runs that share the row of run `runs`, by their
 * times, and over them one run (`run`). The changes (`changes`) are those of every run, or of `run`.
 */
export type AutomationView = { pane: AutomationPane; runs?: number; run?: number };
/** The automation open in the reader's window (`automation=A12` and its view), on any face. */
export type OpenAutomation = { id: string } & AutomationView;
export const automationResults: AutomationView = { pane: "log" };
/** Where a result opens: the one run it stands for, or its runs by their times. */
export const runsView = (newest: number, count: number): AutomationView => count > 1 ? { pane: "log", runs: newest } : { pane: "log", run: newest };
/** What stands under the page on top: the runs under one run, the results under the runs. */
export const underPage = ({ pane, runs, run }: AutomationView): AutomationView => run !== undefined && runs !== undefined ? { pane, runs } : { pane };
export const sameView = (a: AutomationView, b: AutomationView) => a.pane === b.pane && a.runs === b.runs && a.run === b.run;

export const OPEN_AUTOMATION_KEYS = ["automation", "automationTab", "automationRuns", "automationRun"] as const;
/** The automation the URL opens, or null. */
export function readOpenAutomation(url: Values): OpenAutomation | null {
  const id = url.get("automation");
  if (id === null || !automationIdSchema.safeParse(id).success) return null;
  const pane = choice(panes, url.get("automationTab")) ?? "log";
  if (pane !== "log" && pane !== "changes") return { id, pane };
  const runs = pane === "log" ? runNumber(url.get("automationRuns")) : undefined, run = runNumber(url.get("automationRun"));
  return { id, pane, ...runs !== undefined && { runs }, ...run !== undefined && { run } };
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
  return values;
}
