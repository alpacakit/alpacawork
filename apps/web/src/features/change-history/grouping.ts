import type { HistoryEntry } from "@alpacawork/contract";
import { ApiError } from "@/data/client";
import { localDayKey } from "./place";

export const PAST_DAY_PAGE_SIZE = 20;

/** One line of the list: a change to a setting, or one task's pull requests and commits taken together. */
export type HistoryLine = {
  id: string;
  /** What the line opens on: the change itself, or the newest pull request (the newest commit without one). */
  entry: HistoryEntry;
  /** When the line last changed, which places it in its day. */
  at: number;
  /** A Git line's pull requests, then its commits, each named once and newest first. */
  refs: readonly HistoryEntry[];
  /** Every entry the line stands for. */
  seqs: ReadonlySet<number>;
};

export type ChangeHistoryDayGroup = {
  dayKey: string;
  sampleAt: number;
  isToday: boolean;
  entries: HistoryEntry[];
  lines: HistoryLine[];
};

export type TodayTimelineChunk =
  | { kind: "line"; line: HistoryLine }
  | { kind: "minor-group"; id: string; lines: HistoryLine[] };

export type DayPageSlice = {
  items: HistoryLine[];
  page: number;
  totalPages: number;
  startIndex: number;
  endIndex: number;
  hasNewer: boolean;
  hasOlder: boolean;
};

/** A commit's target is its SHA, a pull request's its address. */
const COMMIT_SHA = /^[a-f0-9]{7,64}$/i;
export const isPullRequest = (entry: Pick<HistoryEntry, "target">) => !COMMIT_SHA.test(entry.target.id);

/** The same for one commit recorded once whole and once, by a Run that knew no more, in short. */
export const gitRefKey = (entry: Pick<HistoryEntry, "target">) =>
  isPullRequest(entry) ? entry.target.id : entry.target.id.slice(0, 7);

/** Takes a task's Git references together where its newest one stands; every other entry is a line of its own. */
export function historyLines(entries: readonly HistoryEntry[]): HistoryLine[] {
  const git = new Map<string, HistoryEntry[]>();
  const heads: { id: string; entries: HistoryEntry[] }[] = [];
  for (const entry of entries) {
    if (entry.target.kind !== "git") {
      heads.push({ id: String(entry.seq), entries: [entry] });
      continue;
    }
    const id = `git-${entry.task ?? gitRefKey(entry)}`;
    const known = git.get(id);
    if (known) known.push(entry);
    else {
      const members = [entry];
      git.set(id, members);
      heads.push({ id, entries: members });
    }
  }
  return heads.map(({ id, entries: members }) => {
    const newest = members[0]!;
    const seqs = new Set(members.map((entry) => entry.seq));
    if (newest.target.kind !== "git") return { id, entry: newest, at: newest.at, refs: [], seqs };
    const named = [...new Map([...members].reverse().map((entry) => [gitRefKey(entry), entry])).values()]
      .sort((a, b) => Number(isPullRequest(b)) - Number(isPullRequest(a)) || b.at - a.at || b.seq - a.seq);
    return { id, entry: named[0]!, at: newest.at, refs: named, seqs };
  });
}

/** Groups descending entries by local calendar day while preserving their server order. */
export function groupEntriesByDay(entries: readonly HistoryEntry[], nowMs = Date.now()): ChangeHistoryDayGroup[] {
  const todayKey = localDayKey(nowMs);
  const groups: ChangeHistoryDayGroup[] = [];
  const byKey = new Map<string, ChangeHistoryDayGroup>();
  for (const entry of entries) {
    const dayKey = localDayKey(entry.at);
    let group = byKey.get(dayKey);
    if (!group) {
      group = { dayKey, sampleAt: entry.at, isToday: dayKey === todayKey, entries: [], lines: [] };
      byKey.set(dayKey, group);
      groups.push(group);
    }
    group.entries.push(entry);
  }
  for (const group of groups) group.lines = historyLines(group.entries);
  return groups;
}

/** The lines of entries listed outside the timeline's days: still one per task and day, named so that none repeat. */
export function linesAcrossDays(entries: readonly HistoryEntry[]): HistoryLine[] {
  return groupEntriesByDay(entries).flatMap((day) => day.lines.map((line) => ({ ...line, id: `${day.dayKey}-${line.id}` })));
}

/**
 * Folds consecutive lines of `minor` entries on today's timeline when not narrowed by search/filter,
 * keeping individual rows visible when folded mode is off.
 */
export function chunkTodayLines(lines: readonly HistoryLine[], foldMinor: boolean): TodayTimelineChunk[] {
  if (!foldMinor) return lines.map((line) => ({ kind: "line", line }));
  const chunks: TodayTimelineChunk[] = [];
  let minorRun: HistoryLine[] = [];
  const flushMinor = () => {
    if (minorRun.length === 0) return;
    chunks.push({ kind: "minor-group", id: `minor-${minorRun[0]!.id}`, lines: minorRun });
    minorRun = [];
  };
  for (const line of lines) {
    if (line.entry.minor) {
      minorRun.push(line);
    } else {
      flushMinor();
      chunks.push({ kind: "line", line });
    }
  }
  flushMinor();
  return chunks;
}

/** Paginates a past day into slices so large days stay readable. */
export function paginateDayLines(
  lines: readonly HistoryLine[],
  requestedPage: number,
  pageSize = PAST_DAY_PAGE_SIZE,
): DayPageSlice {
  const totalPages = Math.max(1, Math.ceil(lines.length / pageSize));
  const page = Math.min(Math.max(0, requestedPage), totalPages - 1);
  const startIndex = page * pageSize;
  const endIndex = Math.min(lines.length, startIndex + pageSize);
  return {
    items: lines.slice(startIndex, endIndex),
    page,
    totalPages,
    startIndex,
    endIndex,
    hasNewer: page > 0,
    hasOlder: endIndex < lines.length,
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

/** The other changes of a line's task, in timeline order. */
export function relatedTaskEntries(entries: readonly HistoryEntry[], line: HistoryLine): HistoryEntry[] {
  const { task } = line.entry;
  if (!task) return [];
  return entries.filter((other) => other.task === task && !line.seqs.has(other.seq));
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
