import type { HistoryEntry } from "@alpacawork/contract";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { HeadLine } from "@/components/ui/head-line";
import { Icon } from "@/components/ui/icon";
import { AiAddedNote } from "@/components/ui/ai-added-mark";
import { PendingRegion, ReadFailure } from "@/components/ui/loadable";
import { navigate } from "@/lib/history";
import { cn } from "@/lib/utils";
import { useNow } from "@/state/clock";
import { ChangeActions, type ActionContext } from "./ChangeActions";
import { ChangeHistoryRowDetail, FollowedRowDetail, LineMembers, RelatedChanges } from "./ChangeHistoryRowDetail";
import { useChangeHistoryDetails, useProjectNames } from "./data";
import { formatOpenedTime, gitRefsLabel, historyEntryName, isCheckFolder, KIND_ICON, kindLabel, makerOf, severalMakers } from "./format";
import { GitRefs } from "./GitRefs";
import { followsFiles, historyLines, listedForTask, relatedTaskEntries, type HistoryLine, type ListedLine } from "./grouping";
import { Makers, OpenedDeed, TaskLink } from "./LineRow";
import { DETAIL_WIDTH } from "./widths";

type Actions = {
  /** The group it is seen through. */
  group?: number;
  /** Goes to another change: one of the same line, or a related one. */
  onOpen: (seq: number) => void;
} & ActionContext;

/** One change opened from the list, in its place: the line it stands on, or where the list has not read that far, the change alone. */
export function OpenedChange({ seq, lines, entries, ...actions }: {
  seq: number;
  /** The lines of the list it was opened from. */
  lines: readonly ListedLine[];
  entries: readonly HistoryEntry[];
} & Actions) {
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
  const line = useMemo(() => entry && historyLines(listedForTask([entry], rest.inTask), rest.group !== undefined)[0], [entry, rest.group, rest.inTask]);
  if (line) return <OpenedLine seq={seq} line={line} {...rest} />;
  return isError ? <ReadFailure size="region" what={t("detail.failed")} error={error} retry={() => void refetch()} /> : <PendingRegion pending shape="rows" />;
}

/** Says that a check now read as new was an AI's own idea, once, under who made it. */
function AddedByAi({ shown }: { shown: readonly HistoryEntry[] }) {
  const { data } = useChangeHistoryDetails(shown.map(({ seq }) => seq));
  return shown.some(({ action }) => action === "created") && data?.some(({ auto }) => auto) ? <AiAddedNote className="m-0 text-xs text-soft" /> : null;
}

function OpenedLine({ seq, line, entries, group, onOpen, ...context }: {
  seq: number; line: HistoryLine; entries: readonly HistoryEntry[];
} & Actions) {
  const { t, i18n } = useTranslation("changes");
  const projectNames = useProjectNames();
  const now = useNow(), { inTask } = context;
  const entry = line.entries.find((each) => each.seq === seq) ?? line.entry;
  const git = entry.target.kind === "git", follows = followsFiles(entry), members = line.entries;
  const related = useMemo(() => inTask === undefined ? relatedTaskEntries(entries, { ...line, entry }) : [], [entries, line, entry, inTask]);
  // A line opens onto its whole day, and onto one change where that one was asked for.
  const [on, choose] = useState(seq === line.entry.seq);
  const day = group !== undefined && !git && !follows && members.length > 1 ? { on, choose } : undefined;
  // One of the line's changes is said for itself.
  const said = git || day?.on || line.entries.length === 1 ? line : historyLines([entry], group !== undefined)[0]!;
  const shown = day?.on ? [...members].reverse() : [entry];
  // A task's work in Git is listed whole under its name, and any other under what it holds, as each row has a title of its own.
  const refs = gitRefsLabel(t, line.refs, false), branches = [...new Set(line.entries.flatMap((each) => each.git?.branch ?? []))];
  const by = git && line.entry.task && line.entry.taskTitle ? { id: line.entry.task, title: line.entry.taskTitle } : undefined;
  // Who made it is named wherever it was opened from, but for the task that is the title already.
  const madeIn = { inTask: by?.id }, maker = makerOf(said.entry, madeIn);
  return <article data-change-opened={line.entry.seq} data-change-kind={entry.target.kind} className={cn("@container/changes mx-auto flex flex-col gap-4 pb-6", DETAIL_WIDTH.column)}>
    <header className="flex flex-col gap-1">
      <HeadLine className="pt-2"><div className="flex min-w-0 items-baseline gap-1.5 text-xs">
        <Icon name={KIND_ICON[entry.target.kind]} className="size-3.5 flex-none self-center text-muted" />
        {git ? <span className="font-medium text-muted">{by ? refs : kindLabel(t, "git")}</span> : <OpenedDeed line={said} />}
        {entry.check?.folder && !isCheckFolder(entry.target) && <span data-change-folder className="truncate text-soft">{entry.check.folder}</span>}
      </div></HeadLine>
      <h2 dir="auto" className="m-0 text-lg font-semibold wrap-anywhere text-ink">{by ? <TaskLink {...by} /> : git ? refs : historyEntryName(said.entry, t, projectNames)}</h2>
      <div className="flex min-w-0 items-baseline gap-3 text-xs text-soft">
        {/* Where several made it, each is named with its times below, and opens its task there. Where alpacawork did, the reason below says why. */}
        {!severalMakers(said.entries) && maker && maker.by !== "app" && <div data-change-made className="flex min-w-0 items-baseline gap-2">
          <Makers line={said} linked listedFor={madeIn} />
        </div>}
        <span data-change-time className="flex-none tabular-nums">{formatOpenedTime(said.at, now, i18n.language)}</span>
      </div>
      {branches.length > 0 && <p data-change-branch className="m-0 text-xs wrap-anywhere text-soft">{t("field.branch")} {branches.join(t("join"))}</p>}
      {entry.target.kind === "check" && <AddedByAi shown={shown} />}
    </header>
    {git ? <>
      <GitRefs refs={line.refs} opened={entry.target.id} group={group} onOpenView={context.onOpenView} />
      <RelatedChanges entries={related} inTask={entry.task ?? undefined} onSelectEntry={onOpen} />
      {/* Read apart from the list, so it comes in under all that stands. */}
      <ChangeActions shown={line.entries.slice(0, 1)} {...context} />
    </> : <>
      {members.length > 1 && <LineMembers entry={entry} members={members} day={day} onSelectEntry={onOpen} />}
      {follows
        ? <FollowedRowDetail entry={entry} group={group} {...context} />
        : <ChangeHistoryRowDetail shown={shown} relatedEntries={related} onSelectEntry={onOpen} {...context} />}
    </>}
  </article>;
}
