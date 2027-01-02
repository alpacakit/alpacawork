import type { TFunction } from "i18next";
import { GLOBAL_POLICY, changeHistoryKindSchema, type ChangeHistoryKind } from "@alpacawork/contract";

export const CHANGE_HISTORY_KINDS = changeHistoryKindSchema.options;
export const CHANGE_HISTORY_DAY_PRESETS = ["today", "yesterday", "7d", "30d"] as const;

export const isDayPreset = (day: string): day is typeof CHANGE_HISTORY_DAY_PRESETS[number] => (CHANGE_HISTORY_DAY_PRESETS as readonly string[]).includes(day);

/** Whether a day filter asks for a single day, not for a stretch of days or all of them. */
export const isOneDay = (day: string | undefined): boolean => day !== undefined && day !== "7d" && day !== "30d";

/**
 * Where the change history stands: its filters (`chGroup`, `chKind`, `chTarget`, `chQ`, `chDay`) and settings dialog
 * (`chSettings`), both on its face (`face=changes`) and in the address of a tab beside it.
 */
export type ChangeHistoryPlace = {
  /** The group it is seen through, in place of a kind or a target. */
  group?: number;
  kind?: ChangeHistoryKind;
  target?: string;
  q?: string;
  day?: string;
  settings?: "groups" | "exclusions";
};

/** One change read beside the list it stands on: `changes` are that list's filters, so the changes above and below are the ones it shows. */
export type OpenedChangePlace = {
  seq: number;
  changes: ChangeHistoryPlace;
  /** The list is the one beside a task, whose changes it follows. */
  ofTask?: true;
};

/** Model targets are serialized keys. Keep those in the address, never in the tab or filter label. */
export function historyScopeLabel({ kind, target }: ChangeHistoryPlace, t: TFunction<"changes">, title?: string) {
  if (!target) return null;
  if (kind === "model-rule") return title || t("kind.model-rule");
  if (kind === "policy" && target === GLOBAL_POLICY) return t("panels:settings.policy.global");
  if (kind === "automation-approval" && target === "global") return t("scope.global");
  return title && title !== target ? `${target} · ${title}` : target;
}

export const changeHistoryHome: ChangeHistoryPlace = {};

type Values = { get: (key: string) => string | null };

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidDayKey(value: string | null | undefined): value is string {
  if (!value) return false;
  if (isDayPreset(value)) return true;
  const match = ISO_DAY.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(year, month - 1, day);
  return parsed.getFullYear() === year && parsed.getMonth() === month - 1 && parsed.getDate() === day;
}

function validSeq(raw: string | null | undefined): number | undefined {
  if (!raw || !/^[1-9]\d*$/.test(raw)) return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : undefined;
}

export function changeHistoryPlace(place: ChangeHistoryPlace): ChangeHistoryPlace {
  const group = place.group && Number.isSafeInteger(place.group) && place.group > 0 ? place.group : undefined;
  const kind = !group && place.kind && changeHistoryKindSchema.safeParse(place.kind).success ? place.kind : undefined;
  const target = !group && place.target?.trim() ? place.target.trim().slice(0, 300) : undefined;
  const q = place.q?.trim() ? place.q.trim().slice(0, 200) : undefined;
  const day = isValidDayKey(place.day) ? place.day : undefined;
  return {
    ...(group ? { group } : {}),
    ...(kind ? { kind } : {}),
    ...(target ? { target } : {}),
    ...(q ? { q } : {}),
    ...(day ? { day } : {}),
    ...(place.settings && { settings: place.settings }),
  };
}

/** The filters among `url`'s values, wherever they stand (the page's URL, a tab's address). */
export function readChangeFilters(url: Values): ChangeHistoryPlace {
  const settings = url.get("chSettings");
  const parsedKind = changeHistoryKindSchema.safeParse(url.get("chKind"));
  return changeHistoryPlace({
    group: validSeq(url.get("chGroup")),
    kind: parsedKind.success ? parsedKind.data : undefined,
    target: url.get("chTarget") ?? undefined,
    q: url.get("chQ") ?? undefined,
    day: url.get("chDay") ?? undefined,
    settings: settings === "groups" || settings === "exclusions" ? settings : undefined,
  });
}

/** The change history face the URL names, or null on another face. */
export const readChangeHistory = (url: Values): ChangeHistoryPlace | null =>
  url.get("face") === "changes" ? readChangeFilters(url) : null;

const CHANGE_HISTORY_FILTER_KEYS = ["chGroup", "chKind", "chTarget", "chQ", "chDay", "chSettings"] as const;
export const CHANGE_HISTORY_KEYS = ["face", ...CHANGE_HISTORY_FILTER_KEYS] as const;

export function changeFilterValues(place: ChangeHistoryPlace): [typeof CHANGE_HISTORY_FILTER_KEYS[number], string][] {
  const clean = changeHistoryPlace(place);
  const values: [typeof CHANGE_HISTORY_FILTER_KEYS[number], string][] = [];
  if (clean.group) values.push(["chGroup", String(clean.group)]);
  if (clean.kind) values.push(["chKind", clean.kind]);
  if (clean.target) values.push(["chTarget", clean.target]);
  if (clean.q) values.push(["chQ", clean.q]);
  if (clean.day) values.push(["chDay", clean.day]);
  if (clean.settings) values.push(["chSettings", clean.settings]);
  return values;
}

export const changeHistoryValues = (place: ChangeHistoryPlace | null): [typeof CHANGE_HISTORY_KEYS[number], string][] =>
  place ? [["face", "changes"], ...changeFilterValues(place)] : [];

/** Whether `place` shows a part of the change history (an item's changes, a day's), which stands in a tab of its own beside all of it. */
export const isPartOfHistory = ({ target, day }: ChangeHistoryPlace): boolean => !!(target || day);

/** The address of a tab of the changes (`viewer-target.ts`): the change history itself, or the changes something pressed asks for. */
const tabAddressOf = (kind: "change-history" | "change-list") => (place: ChangeHistoryPlace): string => {
  const query = String(new URLSearchParams(changeFilterValues(place)));
  return query ? `${kind}?${query}` : kind;
};
export const changeHistoryAddress = tabAddressOf("change-history");
export const changeListAddress = tabAddressOf("change-list");

/** The address of the tab one change is read in: the change, and the filters of the list it stands on. */
export const openedChangeAddress = ({ seq, changes, ofTask }: OpenedChangePlace): string =>
  `change?${new URLSearchParams([["chSeq", String(seq)], ...changeFilterValues({ ...changes, settings: undefined }), ...ofTask ? [["ofTask", "1"]] : []])}`;
export function readOpenedChange(url: Values): OpenedChangePlace | null {
  const seq = validSeq(url.get("chSeq"));
  return seq === undefined ? null : { seq, changes: readChangeFilters(url), ...(url.get("ofTask") === "1" && { ofTask: true }) };
}

/** Whether the change history was entered or left, or is of another item. */
export function changeScopeMoved(before: ChangeHistoryPlace | null, after: ChangeHistoryPlace | null): boolean {
  if (!before || !after) return before !== after;
  return before.target !== after.target;
}

/**
 * Back returns from another scope or the settings. Searching and choosing a kind or a day
 * narrow the list where it stands.
 */
export const changeHistoryMoved = (before: ChangeHistoryPlace | null, after: ChangeHistoryPlace | null): boolean =>
  changeScopeMoved(before, after) || !!after?.settings && before?.settings !== after.settings;

export function localDayKey(timestampMs: number): string {
  const date = new Date(timestampMs);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Converts a local day preset or YYYY-MM-DD key to half-open Unix ms bounds `[from, to)`
 * matching `GET /api/change-history`'s `from`/`to` query contract.
 */
export function dayFilterBounds(day: string | undefined, nowMs = Date.now()): { from?: number; to?: number } {
  if (!day || !isValidDayKey(day)) return {};
  const now = new Date(nowMs);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const DAY_MS = 24 * 60 * 60 * 1000;
  if (day === "today") {
    return { from: startOfToday, to: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() };
  }
  if (day === "yesterday") {
    return { from: new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime(), to: startOfToday };
  }
  if (day === "7d") {
    return { from: new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6).getTime() };
  }
  if (day === "30d") {
    return { from: new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29).getTime() };
  }
  const match = ISO_DAY.exec(day);
  if (!match) return {};
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  const start = new Date(year, month - 1, date).getTime();
  const end = new Date(year, month - 1, date + 1).getTime();
  return start < end ? { from: start, to: end } : { from: start, to: start + DAY_MS };
}
