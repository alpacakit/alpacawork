import { automationBeforeEvents, automationTaskEvents } from "@alpacawork/contract/automation-program";
import type { TFunction } from "i18next";
import { actors, automationPlace, GLOBAL_SCOPE, type AutomationsPlace } from "./place";
import type { ListedAutomation } from "./shape";
import { whenNotes, whenText } from "./words";

export const valuesOf = (value: unknown): string[] =>
  (Array.isArray(value) ? value : [value]).filter((part): part is string => typeof part === "string");

export function describeAutomation(t: TFunction<"automations">, automation: ListedAutomation) {
  const version = automation.live ?? automation.latest;
  const { when, timezone } = version;
  const hook = automation.hook.exists ? "http" : "cli";
  const notes = [...whenNotes(t, when), when.filter].filter((line): line is string => !!line);
  const withCondition = version.hasCondition
    || when.on.some(({ where }) => !!where.userRequestedOnly || !!where.contains || valuesOf(where.skills).length > 0);
  const action: NonNullable<AutomationsPlace["action"]>[] = [];
  if (version.hasTasks) action.push("tasks");
  if (version.hasAi) action.push("ai");
  if (version.hasDestinations) action.push("send");
  if (automation.week.operations.length) action.push("report");
  if (!action.length) action.push("local");
  const label = when.on[0]?.event === "signal" ? t(hook === "http" ? "trigger.signalHttp" : "trigger.signalCli") : whenText(t, when, timezone);
  return { automation, on: when.on, hook, action, withCondition, notes, label };
}

export type AutomationFacts = ReturnType<typeof describeAutomation>;

type Trigger = AutomationFacts["on"][number];
type Rows = Record<string, { by: readonly string[] }>;
const taskRows: Record<string, Rows | undefined> = automationTaskEvents, beforeRows: Record<string, Rows | undefined> = automationBeforeEvents;
/** Who can cause what one trigger starts on. A reply is told apart by whose it is alone, and is the same before and after. */
function causedBy({ event, before, where }: Trigger): readonly string[] {
  if (where.role !== undefined) return [...new Set(valuesOf(where.role).map(role => role === "coordinator" ? role : "ai"))];
  if (where.by !== undefined) return valuesOf(where.by);
  const actions = valuesOf(where.action);
  const rows = (before ? undefined : taskRows[event]) ?? beforeRows[event] ?? {};
  return Object.entries(rows).flatMap(([action, { by }]) => !actions.length || actions.includes(action) ? by : []);
}

/** The scope an automation is found under: its project, or none. */
export const scopeOf = ({ project }: Pick<ListedAutomation, "project">): string => project ?? GLOBAL_SCOPE;

const includes = (filter: unknown, value: string | undefined) => !value || filter === undefined || valuesOf(filter).includes(value);
const isRole = (by: string) => actors.run.some(role => role === by);
/** Whether one trigger is what the filters on what starts it ask for. */
export const matchesTrigger = (trigger: Trigger, { trigger: event, from, to, by }: AutomationsPlace): boolean =>
  (!event || event === trigger.event) && includes(trigger.where.from, from) && includes(trigger.where.action, to)
  && (!by || (isRole(by) ? includes(trigger.where.role, by) : causedBy(trigger).includes(by)));

export function matchesAutomation(facts: AutomationFacts, place: AutomationsPlace, query: string) {
  const { automation, on, withCondition, action, notes } = facts;
  return (!place.scope || scopeOf(automation) === place.scope)
    && on.some(trigger => matchesTrigger(trigger, place))
    && (!place.hook || facts.hook === place.hook)
    && (!place.condition || withCondition === (place.condition === "with"))
    && (!place.action || action.includes(place.action))
    && (!query || [automation.id, automation.name, facts.label, ...notes].some(text => text.toLowerCase().includes(query)));
}

export function filterChoice<K extends keyof AutomationsPlace>(place: AutomationsPlace, key: K, value: AutomationsPlace[K]) {
  const next = { ...place, [key]: value };
  return automationPlace(next);
}
