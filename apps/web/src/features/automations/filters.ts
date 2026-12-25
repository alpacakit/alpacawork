import type { TFunction } from "i18next";
import { automationPlace, type AutomationsPlace } from "./place";
import type { ListedAutomation, Run } from "./shape";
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

export function matchesAutomation(facts: AutomationFacts, place: AutomationsPlace, query: string) {
  const { automation, on, withCondition, action, notes } = facts;
  const includes = (filter: unknown, value: string | undefined) => !value || filter === undefined || valuesOf(filter).includes(value);
  return on.some(({ event, where }) => (!place.trigger || place.trigger === event)
      && includes(where.from, place.from) && includes(where.action, place.to) && includes(event === "run" ? where.role : where.by, place.by))
    && (!place.hook || facts.hook === place.hook)
    && (!place.condition || withCondition === (place.condition === "with"))
    && (!place.action || action.includes(place.action))
    && (!query || [automation.id, automation.name, facts.label, ...notes].some(text => text.toLowerCase().includes(query)));
}

export function filterChoice<K extends keyof AutomationsPlace>(place: AutomationsPlace, key: K, value: AutomationsPlace[K]) {
  const next = { ...place, [key]: value };
  if (key === "trigger" && value !== "schedule" && next.tab === "calendar") next.tab = "list";
  return automationPlace(next);
}

export function matchesResult(run: Run, result: AutomationsPlace["result"]) {
  switch (result) {
    case "all": return true;
    case "failed": return run.state === "failed";
    case "tasks": return run.tasks.length > 0;
    default: return run.state !== "skipped";
  }
}
