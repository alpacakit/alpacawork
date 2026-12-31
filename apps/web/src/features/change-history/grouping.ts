import { FILE_CHANGE_KINDS, gitLineKey, HISTORY_VALUE_LABELS, isCommitRef, type ChangeHistoryKind, type HistoryDetail, type HistoryEntry, type HistoryValue } from "@alpacawork/contract";
import { ApiError } from "@/data/client";
import { localDayKey } from "./place";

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

export type LineChunk =
  | { kind: "line"; line: HistoryLine }
  /** Folded under what they have in common. */
  | { kind: "minor" | "git"; id: string; lines: HistoryLine[] };

const GIT_FORMS = ["uncommitted", "pull", "commit"] as const;
export const gitForm = (entry: Pick<HistoryEntry, "target" | "action">): typeof GIT_FORMS[number] =>
  entry.action === "uncommitted" ? "uncommitted" : isCommitRef(entry.target.id) ? "commit" : "pull";

/** What a reference is called apart from its title: a pull request by its number, a commit by its short SHA. */
export function gitRefId({ target, title }: Pick<HistoryEntry, "target" | "title">): string {
  if (isCommitRef(target.id)) return target.id.slice(0, 7);
  const number = /\/pull\/(\d+)$/.exec(target.id)?.[1];
  return number ? `PR #${number}` : title;
}

/** Whether an entry follows files: its one row is rewritten as they change. */
export const followsFiles = (entry: Pick<HistoryEntry, "target" | "action">) =>
  entry.action === "uncommitted" || (FILE_CHANGE_KINDS as readonly ChangeHistoryKind[]).includes(entry.target.kind);

/** Whether a thing is the one whose own changes are listed, which says no more what it is. */
export const isShownThing = ({ kind, id }: HistoryEntry["target"], { shownTarget, shownAutomation }: { shownTarget?: string; shownAutomation?: string }) =>
  id === shownTarget || kind === "automation" && id === shownAutomation;

/** Whether the reader has yet to open something of the line. */
export const isUnread = (line: Pick<HistoryLine, "entries">) => line.entries.some((entry) => entry.unread !== null);

/** Made by the user, or by the coordinator on the user's words. */
const isOwn = (entry: Pick<HistoryEntry, "actor" | "writers">) =>
  [entry, ...entry.writers].every(({ actor }) => actor === "human" || actor === "coordinator");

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
    // Not every record of a reference comes from a deliverable: the newest that does leads to it for them all.
    const deliverables = new Map([...members].reverse().flatMap(({ target, git }) => git?.deliverable ? [[target.id, git.deliverable]] : []));
    // Nor does every record say what was done: the newest that does stands for a reference, over one that only names it again.
    const told = [...members].reverse().sort((a, b) => Number(b.action === "referenced") - Number(a.action === "referenced"));
    const named = [...new Map(told.map((entry) => [entry.target.id, entry])).values()]
      .map((entry) => ({ ...entry, git: entry.git && { ...entry.git, deliverable: deliverables.get(entry.target.id) ?? null } }))
      .sort((a, b) => GIT_FORMS.indexOf(gitForm(a)) - GIT_FORMS.indexOf(gitForm(b)) || b.at - a.at || b.seq - a.seq);
    return { ...line, entry: named[0]!, refs: named };
  });
}

/**
 * Groups descending entries by local calendar day while preserving their server order. `inGroup`: as a group shows
 * them, one line for each thing that changed that day, the user's own apart.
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
    group.lines = lines.filter((line) => !line.entries.every(isOwn));
    group.ownLines = lines.filter((line) => line.entries.every(isOwn));
  }
  return groups;
}

/** What several changes to one setting come to, oldest first: each field from before the first to after the last. */
export function changesTogether(details: readonly Pick<HistoryDetail, "changes">[]): HistoryValue[] {
  const fields = new Map<HistoryValue["label"], HistoryValue>();
  for (const change of details.flatMap(({ changes }) => changes)) {
    const first = fields.get(change.label);
    fields.set(change.label, first ? { ...first, after: change.after, afterSavedAt: change.afterSavedAt } : change);
  }
  return HISTORY_VALUE_LABELS.flatMap((label) => fields.get(label) ?? []).filter(({ before, after }) => before !== after);
}

/** The lines of entries listed outside the timeline's days: still one per task and day, named so that none repeat. */
export function linesAcrossDays(entries: readonly HistoryEntry[]): HistoryLine[] {
  return groupEntriesByDay(entries).flatMap((day) => day.lines.map((line) => ({ ...line, id: `${day.dayKey}-${line.id}` })));
}

/**
 * A day's lines as the list draws them. `fold`: runs of `minor` changes stand folded where they are, and the day's work
 * in Git, which outnumbers its settings, folded after them.
 */
export function chunkLines(lines: readonly HistoryLine[], fold: boolean): LineChunk[] {
  if (!fold) return lines.map((line) => ({ kind: "line", line }));
  const git = lines.filter((line) => line.entry.target.kind === "git"), foldsGit = git.length > 1;
  const chunks: LineChunk[] = [];
  let minorRun: HistoryLine[] = [];
  const flushMinor = () => {
    if (minorRun.length === 0) return;
    chunks.push({ kind: "minor", id: `minor-${minorRun[0]!.id}`, lines: minorRun });
    minorRun = [];
  };
  for (const line of lines) {
    if (foldsGit && line.entry.target.kind === "git") continue;
    if (line.entry.minor) {
      minorRun.push(line);
    } else {
      flushMinor();
      chunks.push({ kind: "line", line });
    }
  }
  flushMinor();
  if (foldsGit) chunks.push({ kind: "git", id: "git", lines: git });
  return chunks;
}

/** A line where a list draws it, under the key of its row there. */
export type ListedLine = { key: string; line: HistoryLine };

/** Whether a list folds its small changes and its work in Git: not where it is narrowed, nor in a group. */
export const foldsRuns = (narrowed: boolean, group: number | undefined) => !narrowed && group === undefined;

/** The lines of a list from its top to its end, those in a fold among them. */
export const listedLines = (days: readonly ChangeHistoryDayGroup[], fold: boolean): ListedLine[] => days.flatMap(({ dayKey, lines, ownLines }) =>
  [...chunkLines(lines, fold).flatMap((chunk) => chunk.kind === "line" ? [chunk.line] : chunk.lines), ...ownLines]
    .map((line) => ({ key: `${dayKey}-${line.id}`, line })));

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

/** Entries listed for a task do without its name, which would be the same on each: its work in Git goes by its references. */
export const listedForTask = (entries: readonly HistoryEntry[], task: string | undefined): readonly HistoryEntry[] =>
  task === undefined ? entries : entries.map((entry) => entry.task === task ? { ...entry, taskTitle: null } : entry);

/** The other changes of a line's task, in timeline order. */
export function relatedTaskEntries(entries: readonly HistoryEntry[], line: HistoryLine): readonly HistoryEntry[] {
  const { task } = line.entry;
  if (!task) return [];
  return listedForTask(entries.filter((other) => other.task === task && !line.seqs.has(other.seq)), task);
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
