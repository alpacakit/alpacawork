import { changeHistoryKindSchema, type ChangeHistoryKind } from "@alpacawork/contract";
import { viewerTarget } from "@/domain/viewer-target";

export const CHANGE_HISTORY_KINDS = changeHistoryKindSchema.options;
export const CHANGE_HISTORY_DAY_PRESETS = ["today", "yesterday", "7d", "30d"] as const;

/** Whether a day filter asks for a single day, not for a stretch of days or all of them. */
export const isOneDay = (day: string | undefined): boolean => day !== undefined && day !== "7d" && day !== "30d";

/**
 * Where the change history face stands, as the URL says it (`face=changes`).
 * Filtering and expanded row (`chGroup`, `chKind`, `chTarget`, `chQ`, `chDay`, `chSeq`) replace the current entry;
 * opening or switching a detail tab (`chView`) uses the shared history step rules (`history-step.ts`).
 */
export type ChangeHistoryPlace = {
  /** The group it is seen through, in place of a kind or a target. */
  group?: number;
  kind?: ChangeHistoryKind;
  target?: string;
  q?: string;
  day?: string;
  seq?: number;
  view?: string;
};

export const changeHistoryHome: ChangeHistoryPlace = {};

type Values = { get: (key: string) => string | null };

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidDayKey(value: string | null | undefined): value is string {
  if (!value) return false;
  if ((CHANGE_HISTORY_DAY_PRESETS as readonly string[]).includes(value)) return true;
  const match = ISO_DAY.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(year, month - 1, day);
  return parsed.getFullYear() === year && parsed.getMonth() === month - 1 && parsed.getDate() === day;
}

/** Detail surfaces that can open as a tab inside Change History without requiring a task context. */
export function validChangeHistoryView(raw: string | null | undefined): string | undefined {
  if (!raw || raw.length > 4096) return undefined;
  const parsed = viewerTarget(raw);
  if (!parsed) return undefined;
  const projectCatalog = parsed.kind === "check-catalog" && parsed.task.startsWith("P");
  return projectCatalog || parsed.kind === "deliverable" || parsed.kind === "automation"
    ? raw
    : undefined;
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
  const seq = place.seq && Number.isSafeInteger(place.seq) && place.seq > 0 ? place.seq : undefined;
  const view = validChangeHistoryView(place.view);
  return {
    ...(group ? { group } : {}),
    ...(kind ? { kind } : {}),
    ...(target ? { target } : {}),
    ...(q ? { q } : {}),
    ...(day ? { day } : {}),
    ...(seq ? { seq } : {}),
    ...(view ? { view } : {}),
  };
}

/** The change history face the URL names, or null on another face. */
export function readChangeHistory(url: Values): ChangeHistoryPlace | null {
  if (url.get("face") !== "changes") return null;
  const parsedKind = changeHistoryKindSchema.safeParse(url.get("chKind"));
  return changeHistoryPlace({
    group: validSeq(url.get("chGroup")),
    kind: parsedKind.success ? parsedKind.data : undefined,
    target: url.get("chTarget") ?? undefined,
    q: url.get("chQ") ?? undefined,
    day: url.get("chDay") ?? undefined,
    seq: validSeq(url.get("chSeq")),
    view: url.get("chView") ?? undefined,
  });
}

const CHANGE_HISTORY_FILTER_KEYS = ["chGroup", "chKind", "chTarget", "chQ", "chDay", "chSeq", "chView"] as const;
export const CHANGE_HISTORY_KEYS = ["face", ...CHANGE_HISTORY_FILTER_KEYS] as const;

export function changeHistoryValues(place: ChangeHistoryPlace | null): [typeof CHANGE_HISTORY_KEYS[number], string][] {
  if (!place) return [];
  const clean = changeHistoryPlace(place);
  const values: [typeof CHANGE_HISTORY_KEYS[number], string][] = [["face", "changes"]];
  if (clean.group) values.push(["chGroup", String(clean.group)]);
  if (clean.kind) values.push(["chKind", clean.kind]);
  if (clean.target) values.push(["chTarget", clean.target]);
  if (clean.q) values.push(["chQ", clean.q]);
  if (clean.day) values.push(["chDay", clean.day]);
  if (clean.seq) values.push(["chSeq", String(clean.seq)]);
  if (clean.view) values.push(["chView", clean.view]);
  return values;
}

/** Surfaces owned by the change history face, beneath the reader window (`surfacesOf`). */
export function changeHistorySurfaces(place: ChangeHistoryPlace | null): string[] {
  return place?.view ? [`changes-view:${place.view}`] : [];
}

/**
 * Entering or leaving change history, switching item scope, or moving between detail tabs is a history step;
 * typing search text, choosing a kind/day filter, or expanding a timeline row replaces the current entry.
 */
export function changeHistoryMoved(before: ChangeHistoryPlace | null, after: ChangeHistoryPlace | null): boolean {
  if (!before || !after) return before !== after;
  if (before.target !== after.target) return true;
  if (before.view !== after.view && Boolean(after.view)) return true;
  return false;
}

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
