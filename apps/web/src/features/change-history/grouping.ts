import { CHANGING_MS, FILE_CHANGE_KINDS, gitLineKey, gitTargetKey, isCommitRef, type ChangeHistoryKind, type HistoryDetail, type HistoryEntry, type HistoryValue } from "@alpacawork/contract";
import { ApiError } from "@/data/client";
import { localDayKey } from "./place";

export const PAST_DAY_PAGE_SIZE = 20;

/** One line of the list: a change to a setting, or one task's work in Git; in a group, also a day's changes to one thing. */
export type HistoryLine = {
  id: string;
  /** What the line opens on: the newest change, or the first of its Git references. */
  entry: HistoryEntry;
  /** When the line last changed, which places it in its day. */
  at: number;
  /** The entries an opened Git line moves among: what is not committed yet, pull requests, then commits, each named once and newest first. */
  refs: readonly HistoryEntry[];
  /** Every entry the line stands for, newest first. */
  entries: readonly HistoryEntry[];
  seqs: ReadonlySet<number>;
};

export type ChangeHistoryDayGroup = {
  dayKey: string;
  sampleAt: number;
  isToday: boolean;
  entries: HistoryEntry[];
  lines: HistoryLine[];
  /** In a group, the lines that only a person or the coordinator made, kept apart from `lines`. */
  ownLines: HistoryLine[];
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

const GIT_FORMS = ["uncommitted", "pull", "commit"] as const;
export const gitForm = (entry: Pick<HistoryEntry, "target" | "action">): typeof GIT_FORMS[number] =>
  entry.action === "uncommitted" ? "uncommitted" : isCommitRef(entry.target.id) ? "commit" : "pull";
export const gitRefKey = (entry: Pick<HistoryEntry, "target">) => gitTargetKey(entry.target.id);

/** Whether an entry follows files: its one row is rewritten as they change. */
export const followsFiles = (entry: Pick<HistoryEntry, "target" | "action">) =>
  entry.action === "uncommitted" || (FILE_CHANGE_KINDS as readonly ChangeHistoryKind[]).includes(entry.target.kind);

/** Whether a line's files changed so lately that they may still be changing. */
export const isChanging = (line: Pick<HistoryLine, "entries">, now: number) =>
  line.entries.some((entry) => followsFiles(entry) && now - entry.at < CHANGING_MS);

/** Made by the user, or by the coordinator on the user's words. */
const isOwn = (entry: Pick<HistoryEntry, "actor">) => entry.actor === "human" || entry.actor === "coordinator";

const lineId = (entry: HistoryEntry, byTarget: boolean) => entry.target.kind === "git"
  ? `git-${gitLineKey({ task: entry.task, workCopy: entry.workCopy, targetId: entry.target.id })}`
  : byTarget ? `${entry.target.kind}-${entry.target.id}` : String(entry.seq);

/**
 * Takes a task's Git references together where its newest one stands. `byTarget`: so are the changes to one setting;
 * otherwise each is a line of its own.
 */
export function historyLines(entries: readonly HistoryEntry[], byTarget = false): HistoryLine[] {
  const heads = new Map<string, HistoryEntry[]>();
  for (const entry of entries) {
    const id = lineId(entry, byTarget), known = heads.get(id);
    if (known) known.push(entry);
    else heads.set(id, [entry]);
  }
  return [...heads].map(([id, members]) => {
    const newest = members[0]!;
    const line = { id, at: newest.at, entries: members, seqs: new Set(members.map((entry) => entry.seq)) };
    if (newest.target.kind !== "git") return { ...line, entry: newest, refs: [] };
    const named = [...new Map([...members].reverse().map((entry) => [gitRefKey(entry), entry])).values()]
      .sort((a, b) => GIT_FORMS.indexOf(gitForm(a)) - GIT_FORMS.indexOf(gitForm(b)) || b.at - a.at || b.seq - a.seq);
    return { ...line, entry: named[0]!, refs: named };
  });
}

/**
 * Groups descending entries by local calendar day while preserving their server order. `inGroup`: as a group shows
 * them, one line for each thing that changed that day, those still changing first and the user's own apart.
 */
export function groupEntriesByDay(entries: readonly HistoryEntry[], nowMs = Date.now(), inGroup = false): ChangeHistoryDayGroup[] {
  const todayKey = localDayKey(nowMs);
  const groups: ChangeHistoryDayGroup[] = [];
  const byKey = new Map<string, ChangeHistoryDayGroup>();
  for (const entry of entries) {
    const dayKey = localDayKey(entry.at);
    let group = byKey.get(dayKey);
    if (!group) {
      group = { dayKey, sampleAt: entry.at, isToday: dayKey === todayKey, entries: [], lines: [], ownLines: [] };
      byKey.set(dayKey, group);
      groups.push(group);
    }
    group.entries.push(entry);
  }
  for (const group of groups) {
    const lines = historyLines(group.entries, inGroup);
    if (!inGroup) { group.lines = lines; continue; }
    const others = lines.filter((line) => !line.entries.every(isOwn));
    group.ownLines = lines.filter((line) => line.entries.every(isOwn));
    group.lines = [...others.filter((line) => isChanging(line, nowMs)), ...others.filter((line) => !isChanging(line, nowMs))];
  }
  return groups;
}

/**
 * The same days with the open line no higher in its day than before: what stood above it stays there, so a line that is
 * being read keeps its place when it is the one that changes.
 */
export function holdOpenLine(before: readonly ChangeHistoryDayGroup[], now: ChangeHistoryDayGroup[], openSeq: number): ChangeHistoryDayGroup[] {
  for (const { dayKey, lines } of before) {
    const stood = lines.findIndex((line) => line.seqs.has(openSeq));
    if (stood < 0) continue;
    const { id } = lines[stood]!, above = new Set(lines.slice(0, stood).map((line) => line.id));
    return now.map((day) => {
      const at = day.dayKey === dayKey ? day.lines.findIndex((line) => line.id === id) : -1;
      const last = Math.max(...day.lines.map((line, index) => above.has(line.id) ? index : -1));
      if (at < 0 || last < at) return day;
      return { ...day, lines: [...day.lines.slice(0, at), ...day.lines.slice(at + 1, last + 1), day.lines[at]!, ...day.lines.slice(last + 1)] };
    });
  }
  return now;
}

/** What several changes to one setting come to, oldest first: each field from before the first to after the last. */
export function changesTogether(details: readonly Pick<HistoryDetail, "changes">[]): HistoryValue[] {
  const fields = new Map<HistoryValue["label"], HistoryValue>();
  for (const change of details.flatMap(({ changes }) => changes)) {
    const first = fields.get(change.label);
    fields.set(change.label, first ? { ...first, after: change.after, afterSavedAt: change.afterSavedAt } : change);
  }
  return [...fields.values()].filter(({ before, after }) => before !== after);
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
