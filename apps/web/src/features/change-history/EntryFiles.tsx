import { exclusionRule, type HistoryEntry, type HistoryFiles } from "@alpacawork/contract";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { DisclosureBody, DisclosureRow, MoreLine } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { DiffBlock } from "@/features/reader/diff/DiffBlock";
import { DiffLineCounts } from "@/features/reader/diff/DiffParts";
import { buildFilesPatch } from "@/features/reader/diff/text-diff";
import { offerBack } from "@/lib/notify";
import { useViewStore } from "@/state/view-store";
import { useChangeExclusionsEdit, useChangeFiles, useReadWhileShown } from "./data";
import { formatEntryClock, makerOf, type LineMaker } from "./format";
import { Maker } from "./LineRow";

type ChangedFile = HistoryFiles["files"][number];

/** How many of the times a row changed are listed: the latest. */
const TIMES = 6;

/** What an entry changed, file by file. The text is rewritten where it stands as the files change on. */
export function EntryFiles({ entry, group, times = false }: {
  entry: HistoryEntry;
  group: number | undefined;
  /** Starts with who changed them and when, where the entry follows its files. */
  times?: boolean;
}) {
  const { t } = useTranslation("changes");
  const query = useChangeFiles(entry.seq, group);
  useReadWhileShown(query.data && [query.data.unread]);
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  if (query.isError && !query.data)
    return <ReadFailure what={t("detail.filesFailed")} error={query.error} retry={() => void query.refetch()} />;
  if (!query.data) return <RegionSkeleton shape="rows" />;
  const { files, more, excluded } = query.data;
  if (!times && files.length === 0 && more === 0 && excluded === 0) return null;
  return (
    <div data-change-files={entry.seq} className="flex min-w-0 flex-col gap-2">
      {times && <ChangeTimes entries={[entry]} times={query.data.times} />}
      {files.length > 0 && <ul className="m-0 list-none p-0">
        {files.map((file) => <li key={file.path}>
          <FileChange file={file} open={chosen[file.path] ?? files.length === 1}
            onToggle={(open) => setChosen((prev) => ({ ...prev, [file.path]: open }))} />
        </li>)}
      </ul>}
      {more > 0 && <p className="m-0 text-xs text-muted">{t("detail.moreFiles", { count: more })}</p>}
      {excluded > 0 && <p data-change-files-excluded className="m-0 text-xs text-muted">{t("detail.excluded", { count: excluded, place: t("group.settings"), setting: t("exclusions.title") })}</p>}
    </div>
  );
}

/** Leaves a file, or a skill's folder, out of the change history by a rule of its own, which can be taken back. */
export function ExcludeButton({ path, holds }: { path: string; holds: "file" | "folder" }) {
  const { t } = useTranslation("changes");
  const edit = useChangeExclusionsEdit(), rule = exclusionRule(path, holds);
  const exclude = () => edit.mutate({ rule }, { onSuccess: ({ rules, revision }) => {
    const lines = rules.split("\n");
    offerBack("change-excluded", "success", t("exclusions.done", { name: path.split("/").at(-1) }), t("exclusions.undo"),
      () => edit.mutate({ rules: lines.filter((_, at) => at !== lines.lastIndexOf(rule)).join("\n"), expectedRevision: revision }));
  } });
  return <Button type="button" variant="quiet" size="note" data-change-exclude={path} className="-ms-2 flex-none self-start" disabled={edit.isPending} onClick={exclude}>
    <Icon name="hide" className="size-3.5" />{t(`exclusions.exclude.${holds}`)}
  </Button>;
}

/** A task as one link: its number and title, or the automation behind it. */
const TimeTask = ({ maker, task }: { maker: LineMaker; task: string }) => maker.by === "automation" ? <Maker maker={maker} />
  : <span className="block truncate">{[task, maker.by === "task" && maker.title].filter(Boolean).join(" ")}</span>;

type Times = readonly HistoryFiles["times"][number][];
type By = Pick<Times[number], "actor" | "task">;
const sameMaker = (a: By, b: By) => a.actor === b.actor && a.task === b.task;

/** Whether naming who made each change adds to the one the opened change names: several did, or the name leads to its task. */
export const makersTell = (times: Times) => times.some((time) => time.task !== null || !sameMaker(time, times[0]!));

/** When the entries changed, oldest first, and by whom: those one maker made in a row share its name. */
export function ChangeTimes({ entries, times }: { entries: readonly HistoryEntry[]; times: Times }) {
  const { t } = useTranslation("changes");
  const all: Times = times.length > 0 ? times : entries, [whole, setWhole] = useState(false);
  const uncommitted = entries.at(-1)?.action === "uncommitted", named = makersTell(all);
  if (all.length === 1 && !named && !uncommitted) return null;
  // A time names its maker by ID; the entries know all of them by title.
  const makerAt = (time: By) => makerOf(
    entries.flatMap((entry) => [entry, ...entry.writers]).find((maker) => sameMaker(maker, time)) ?? { ...time, taskTitle: null, madeBy: null }, false, {})!;
  const turns: Times[number][][] = [];
  for (const time of whole ? all : all.slice(-TIMES)) {
    const last = turns.at(-1);
    if (last && sameMaker(last[0]!, time)) last.push(time); else turns.push([time]);
  }
  return <ul data-change-times className="m-0 list-none p-0 text-xs text-muted">
    {all.length > TIMES && <li><MoreLine data-change-earlier-times label={t("detail.earlierTimes", { count: all.length - TIMES })} open={whole} onClick={() => setWhole(!whole)} /></li>}
    {turns.map((turn, index) => {
      const [{ task }] = turn as [Times[number]], maker = makerAt(turn[0]!);
      return <li key={turn[0]!.at} className="flex min-w-0 flex-wrap items-baseline gap-x-2 py-0.5">
        {turn.map(({ at }, each) => <span key={`${at}-${each}`} className="flex-none tabular-nums">{formatEntryClock(at)}</span>)}
        {task ? <Button type="button" variant="ref" data-change-task-link={task} className="touch-target max-w-full min-w-0 [--touch-room-y:--spacing(4)]"
          onClick={() => useViewStore.getState().openTask(task, { reader: true })}><TimeTask maker={maker} task={task} /></Button> : named && <Maker maker={maker} form="actor" />}
        {index === turns.length - 1 && uncommitted && <span className="flex-none">{t("action.uncommitted")}</span>}
      </li>;
    })}
  </ul>;
}

function FileChange({ file, open, onToggle }: { file: ChangedFile; open: boolean; onToggle: (open: boolean) => void }) {
  const { t } = useTranslation("changes");
  const { path, name, before, after, withheld } = file;
  const side = (text: string | null) => new Map(text === null ? [] : [[name, text]]);
  const diff = useMemo(() => withheld ? null : buildFilesPatch(side(before), side(after)), [name, before, after, withheld]);
  if (!diff) return <div data-change-file={path} title={path} className="flex flex-col py-2 [overflow-wrap:anywhere]">
    {name}<span className="text-xs text-muted">{t(`detail.withheld.${withheld!}`)}</span>
    <ExcludeButton path={path} holds="file" />
  </div>;
  return <div data-change-file={path}>
    <DisclosureRow open={open} title={path} count={<DiffLineCounts added={diff.added} deleted={diff.removed} />}
      onClick={() => onToggle(!open)} className="hang min-h-9 py-1 hover:bg-hover active:bg-press narrow:min-h-11">
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{name}</span>
    </DisclosureRow>
    <DisclosureBody open={open} release>
      <div className="flex flex-col gap-1 pt-1 pb-3">{diff.patch && <DiffBlock bare text={diff.patch} className="my-0" />}<ExcludeButton path={path} holds="file" /></div>
    </DisclosureBody>
  </div>;
}
