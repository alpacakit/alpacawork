import type { HistoryEntry, HistoryRestoreInput } from "@alpacawork/contract";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { PendingRegion, ReadFailure } from "@/components/ui/loadable";
import { formatLogTime } from "@/domain/time";
import { navigate } from "@/lib/history";
import { cn } from "@/lib/utils";
import { useNow } from "@/state/clock";
import { ChangeHistoryRowDetail, FollowedRowDetail } from "./ChangeHistoryRowDetail";
import { useChangeHistoryDetails, useProjectNames } from "./data";
import { historyEntryTitle, lineEffect } from "./format";
import { followsFiles, historyLines, isChanging, relatedTaskEntries, type ChangeHistoryDayGroup, type HistoryLine } from "./grouping";
import { KindMark, Told } from "./LineRow";
import { DETAIL_WIDTH } from "./widths";

type Actions = {
  /** The group it is seen through. */
  group?: number;
  /** Goes to another change: one of the same line, or a related one. */
  onOpen: (seq: number) => void;
  onRequestRestore: (request: HistoryRestoreInput, anchor: HistoryEntry) => void;
  scoped: boolean;
  /** The task whose changes are listed: the list is what else it changed. */
  inTask?: string;
  onOpenView: (view: string) => void;
  shownAutomation?: string;
};

const linesOf = (days: readonly ChangeHistoryDayGroup[]) =>
  days.flatMap((day) => [...day.lines, ...day.ownLines].map((line) => ({ key: `${day.dayKey}-${line.id}`, line })));

/** An opened change names who made it wherever it was opened from. */
const NOWHERE = {};

/** One change opened from the list, in its place: the line it stands on, or where the list has not read that far, the change alone. */
export function OpenedChange({ seq, dayGroups, entries, ...actions }: {
  seq: number;
  dayGroups: readonly ChangeHistoryDayGroup[];
  entries: readonly HistoryEntry[];
} & Actions) {
  const lines = useMemo(() => linesOf(dayGroups), [dayGroups]);
  const found = lines.find(({ line }) => line.seqs.has(seq));
  // An entry can give way to another of its line (what was not committed is), which is then what is open.
  const stood = useRef<string>(undefined);
  if (found) stood.current = found.key;
  const next = found ? undefined : lines.find(({ key }) => key === stood.current)?.line.entry.seq;
  const { onOpen } = actions;
  // The same line is still open: no step to go back over.
  useEffect(() => { if (next !== undefined) navigate(() => onOpen(next), { write: "over" }); }, [next, onOpen]);
  if (found) return <OpenedLine key={found.key} seq={seq} line={found.line} entries={entries} {...actions} />;
  return next === undefined ? <UnlistedChange key={seq} seq={seq} entries={entries} {...actions} /> : null;
}

function UnlistedChange({ seq, ...rest }: { seq: number; entries: readonly HistoryEntry[] } & Actions) {
  const { t } = useTranslation("changes");
  const { data, isError, error, refetch } = useChangeHistoryDetails([seq]);
  const entry = data?.[0]?.entry;
  const line = useMemo(() => entry && historyLines([entry], rest.group !== undefined)[0], [entry, rest.group]);
  if (line) return <OpenedLine seq={seq} line={line} {...rest} />;
  return isError ? <ReadFailure what={t("detail.failed")} error={error} retry={() => void refetch()} /> : <PendingRegion pending shape="rows" />;
}

function OpenedLine({ seq, line, entries, group, inTask, onOpen, ...actions }: {
  seq: number; line: HistoryLine; entries: readonly HistoryEntry[];
} & Actions) {
  const { t, i18n } = useTranslation("changes");
  const projectNames = useProjectNames();
  const now = useNow();
  const entry = line.entries.find((each) => each.seq === seq) ?? line.entry;
  const git = entry.target.kind === "git", members = git ? line.refs : line.entries;
  const related = useMemo(() => inTask === undefined ? relatedTaskEntries(entries, line) : [], [entries, line, inTask]);
  // A line opens onto its whole day, and onto one change where that one was asked for.
  const [on, choose] = useState(seq === line.entry.seq);
  const day = group !== undefined && !git && members.length > 1 ? { on, choose } : undefined;
  // One of the line's changes is said for itself.
  const shown = git || day?.on || line.entries.length === 1 ? line : historyLines([entry], group !== undefined)[0]!;
  const changing = isChanging(shown, now), { of } = lineEffect(t, shown);
  return <article data-change-opened={line.entry.seq} data-change-kind={entry.target.kind} className={cn("@container/changes mx-auto pt-2 pb-6", DETAIL_WIDTH.column)}>
    <div className="flex items-center gap-2">
      <KindMark entry={entry} className="font-medium" />
      <span data-change-time className="ms-auto flex-none text-xs text-soft tabular-nums">{formatLogTime(new Date(shown.at).toISOString(), i18n.language)}</span>
    </div>
    <h2 dir="auto" className="mt-1.5 mb-1 text-lg font-semibold wrap-anywhere text-ink">{historyEntryTitle(entry, t, projectNames)}</h2>
    <p className="mt-0 mb-5 flex min-w-0 items-baseline text-xs text-soft">
      <Told line={shown} changing={changing} listedFor={NOWHERE} />
      {!changing && of && <span className="flex-none whitespace-pre"> · {of}</span>}
    </p>
    {followsFiles(entry)
      ? <FollowedRowDetail entry={entry} members={members} group={group} onSelectEntry={onOpen} />
      : <ChangeHistoryRowDetail entry={entry} members={members} day={day} group={group} relatedEntries={related} onSelectEntry={onOpen} {...actions} />}
  </article>;
}
