import type { ChangeHistoryKind, HistoryEntry, HistoryGit } from "@alpacawork/contract";
import type { TFunction } from "i18next";
import type { IconName } from "@/components/ui/icon";
import { formatCalendarDate, formatClock } from "@/domain/time";
import { localDayKey } from "./place";

export function kindIcon(kind: ChangeHistoryKind): IconName {
  switch (kind) {
    case "check":
      return "checks";
    case "automation":
      return "play";
    case "project-policy":
      return "settings";
    case "git":
      return "code";
  }
}

export function kindLabel(t: TFunction<"changes">, kind: ChangeHistoryKind): string {
  return t(`kind.${kind}`);
}

export function actionLabel(t: TFunction<"changes">, action: HistoryEntry["action"]): string {
  return t(`action.${action}`);
}

export function gitStatusLabel(t: TFunction<"changes">, status: HistoryGit["status"]): string {
  return t(`gitStatus.${status}`);
}

/**
 * Translates known diff field labels (`changes:field.<key>`) while safely falling back
 * to the backend-provided label string when a new or custom field key arrives.
 */
export function fieldLabel(t: TFunction<"changes">, label: string): string {
  const key = `field.${label}`;
  const translated = t(key, { defaultValue: "" });
  return translated || label;
}

export function formatEntryClock(atMs: number, _language?: string): string {
  return formatClock(new Date(atMs).toISOString());
}

export function formatDayHeading(dayKey: string, sampleAtMs: number, language: string, t: TFunction<"changes">, nowMs = Date.now()): string {
  const todayKey = localDayKey(nowMs);
  const yesterdayDate = new Date(nowMs);
  yesterdayDate.setDate(yesterdayDate.getDate() - 1);
  const yesterdayKey = localDayKey(yesterdayDate.getTime());
  const dateText = formatCalendarDate(sampleAtMs, nowMs, language);
  if (dayKey === todayKey) return t("day.todayWithDate", { date: dateText });
  if (dayKey === yesterdayKey) return t("day.yesterdayWithDate", { date: dateText });
  return dateText;
}

export function formatDiffValue(value: string | null, t: TFunction<"changes">): string {
  if (value === null || value === "") return t("diff.empty");
  return value;
}

export function formatActor(actor: string | null, t: TFunction<"changes">): string {
  if (!actor) return t("actor.unknown");
  if (actor === "user" || actor === "human") return t("actor.user");
  if (actor === "system") return t("actor.system");
  return actor;
}
