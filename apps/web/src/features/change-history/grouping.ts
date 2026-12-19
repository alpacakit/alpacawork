import type { HistoryEntry } from "@alpacawork/contract";
import { ApiError } from "@/data/client";
import { localDayKey } from "./place";

export const PAST_DAY_PAGE_SIZE = 6;

export type ChangeHistoryDayGroup = {
  dayKey: string;
  sampleAt: number;
  isToday: boolean;
  entries: HistoryEntry[];
};

export type TodayTimelineChunk =
  | { kind: "entry"; entry: HistoryEntry }
  | { kind: "minor-group"; id: string; entries: HistoryEntry[] };

export type DayPageSlice = {
  items: HistoryEntry[];
  page: number;
  totalPages: number;
  startIndex: number;
  endIndex: number;
  hasNewer: boolean;
  hasOlder: boolean;
};

/** Groups descending entries by local calendar day while preserving their server order. */
export function groupEntriesByDay(entries: readonly HistoryEntry[], nowMs = Date.now()): ChangeHistoryDayGroup[] {
  const todayKey = localDayKey(nowMs);
  const groups: ChangeHistoryDayGroup[] = [];
  const byKey = new Map<string, ChangeHistoryDayGroup>();
  for (const entry of entries) {
    const dayKey = localDayKey(entry.at);
    let group = byKey.get(dayKey);
    if (!group) {
      group = { dayKey, sampleAt: entry.at, isToday: dayKey === todayKey, entries: [] };
      byKey.set(dayKey, group);
      groups.push(group);
    }
    group.entries.push(entry);
  }
  return groups;
}

/**
 * Folds consecutive `minor: true` entries on today's timeline when not narrowed by search/filter,
 * keeping individual rows visible when folded mode is off.
 */
export function chunkTodayEntries(entries: readonly HistoryEntry[], foldMinor: boolean): TodayTimelineChunk[] {
  if (!foldMinor) return entries.map((entry) => ({ kind: "entry", entry }));
  const chunks: TodayTimelineChunk[] = [];
  let minorRun: HistoryEntry[] = [];
  const flushMinor = () => {
    if (minorRun.length === 0) return;
    chunks.push({ kind: "minor-group", id: `minor-${minorRun[0]!.seq}`, entries: minorRun });
    minorRun = [];
  };
  for (const entry of entries) {
    if (entry.minor) {
      minorRun.push(entry);
    } else {
      flushMinor();
      chunks.push({ kind: "entry", entry });
    }
  }
  flushMinor();
  return chunks;
}

/** Paginates a past day into small slices (default 6 items) so large days stay readable. */
export function paginateDayEntries(
  entries: readonly HistoryEntry[],
  requestedPage: number,
  pageSize = PAST_DAY_PAGE_SIZE,
): DayPageSlice {
  const totalPages = Math.max(1, Math.ceil(entries.length / pageSize));
  const page = Math.min(Math.max(0, requestedPage), totalPages - 1);
  const startIndex = page * pageSize;
  const endIndex = Math.min(entries.length, startIndex + pageSize);
  return {
    items: entries.slice(startIndex, endIndex),
    page,
    totalPages,
    startIndex,
    endIndex,
    hasNewer: page > 0,
    hasOlder: endIndex < entries.length,
  };
}

/**
 * True when `dayKey` sits at the trailing boundary of currently loaded pages while older server pages remain,
 * meaning more entries for that day may exist on the next page.
 */
export function isDayBoundaryTruncated(
  groups: readonly ChangeHistoryDayGroup[],
  dayKey: string,
  hasNextPage: boolean,
): boolean {
  if (!hasNextPage || groups.length === 0) return false;
  return groups[groups.length - 1]!.dayKey === dayKey;
}

/** Sibling entries sharing the same non-null task reference, in timeline order. */
export function relatedTaskEntries(entries: readonly HistoryEntry[], entry: HistoryEntry): HistoryEntry[] {
  if (!entry.task) return [];
  return entries.filter((other) => other.seq !== entry.seq && other.task === entry.task);
}

/** Detects optimistic concurrency conflicts returned by restore apply (`409` or `code === "conflict"`). */
export function isRestoreConflict(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.code === "conflict") return true;
  const status = error.detail && typeof error.detail === "object" && "status" in error.detail
    ? (error.detail as { status?: unknown }).status
    : undefined;
  return status === 409;
}
