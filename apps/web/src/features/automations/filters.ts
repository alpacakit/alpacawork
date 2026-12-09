import type { TFunction } from "i18next";
import { createsTasks } from "@/domain/automations";
import { automationPlace, type AutomationsPlace } from "./place";
import type { Automation, Run } from "./shape";
import { taskStateText, whenNotes, whenText } from "./words";

const eventTriggers = {
  schedule: "schedule",
  "task.state_changed": "state",
  "task.message": "message",
  "run.state_changed": "run",
  signal: "signal",
} as const;

export const valuesOf = (value: unknown): string[] =>
  (Array.isArray(value) ? value : [value]).filter((part): part is string => typeof part === "string");

export function describeAutomation(t: TFunction<"automations">, automation: Automation) {
  const version = automation.live ?? automation.latest;
  const { when, limits, ai, outside } = version.facts;
  const trigger = eventTriggers[when.event as keyof typeof eventTriggers];
  const hook = automation.hook.exists ? "http" : "cli";
  const skills = valuesOf(when.where.skills);
  const notes = [
    ...whenNotes(t, when),
    ...(skills.length ? [skills.length === 1 ? t("trigger.usedOne", { skill: skills[0] })
      : t("trigger.usedAny", { skills: skills.join(t("trigger.or")) })] : []),
    when.filter,
  ].filter((line): line is string => !!line);
  const withCondition = !!version.docs.trigger || !!when.where.userRequestedOnly || !!when.where.contains || skills.length > 0;
  const action: NonNullable<AutomationsPlace["action"]>[] = [];
  if (createsTasks(automation)) action.push("tasks");
  if (ai.length) action.push("ai");
  if (outside.length) action.push("send");
  if (automation.week?.operations.length) action.push("report");
  if (!action.length) action.push("local");
  const label = trigger === "signal" ? t(hook === "http" ? "trigger.signalHttp" : "trigger.signalCli") : whenText(t, when, limits.timezone);
  return { automation, trigger, hook, action, withCondition, notes, label, where: when.where };
}

export type AutomationFacts = ReturnType<typeof describeAutomation>;

export function matchesAutomation(facts: AutomationFacts, place: AutomationsPlace, query: string) {
  const { automation, trigger, withCondition, action, notes, where } = facts;
  const includes = (key: string, value: string | undefined) => !value || where[key] === undefined || valuesOf(where[key]).includes(value);
  return (!place.trigger || place.trigger === trigger)
    && includes("from", place.from) && includes("to", place.to)
    && (!place.by || (trigger === "message" ? where.by === place.by : includes("role", place.by)))
    && (!place.hook || facts.hook === place.hook)
    && (!place.condition || withCondition === (place.condition === "with"))
    && (!place.action || action.includes(place.action))
    && (!query || [automation.id, automation.name, facts.label, ...notes].some(text => text.toLowerCase().includes(query)));
}

export function stateChangeText(t: TFunction<"automations">, facts: AutomationFacts) {
  const label = (key: "from" | "to") => valuesOf(facts.where[key]).map(value => taskStateText(t, value)).join(t("trigger.or")) || t("trigger.anyState");
  return `${label("from")} → ${label("to")}`;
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
