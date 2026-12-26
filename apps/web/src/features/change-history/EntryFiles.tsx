import { exclusionRule, type HistoryEntry, type HistoryFiles } from "@alpacawork/contract";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { MoreLine } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { UnifiedFileDiff } from "@/features/reader/diff/DiffPages";
import { readDiff, type DiffEntry, type ReadDiff } from "@/features/reader/diff/diff-files";
import { buildFilesPatch } from "@/features/reader/diff/text-diff";
import { useEmbeddedDiffLook } from "@/features/reader/diff/use-embedded-diff-look";
import { offerBack } from "@/lib/notify";
import { useChangeExclusionsEdit, useChangeFiles, useReadWhileShown } from "./data";
import { formatEntryClock, makerAt, sameMaker, severalMakers, type LineMaker } from "./format";
import { FromLabel, Maker } from "./LineRow";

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

  const { parsedDiff, byKey } = useMemo(() => {
    const files = query.data?.files ?? [];
    const entries: DiffEntry[] = [];
    const lookup = new Map<string, ChangedFile>();
    const seenKeys = new Map<string, number>();
    files.forEach((file) => {
      const count = seenKeys.get(file.path) ?? 0;
      seenKeys.set(file.path, count + 1);
      const key = count === 0 ? file.path : `${file.path}#${count}`;
      lookup.set(key, file);
      if (file.withheld) {
        entries.push({
          key,
          path: file.name,
          oldPath: null,
          change: "change",
          binary: false,
          added: null,
          deleted: null,
          kept: true,
          patch: null,
          command: null,
        });
        return;
      }
      const oldMap = new Map(file.before === null ? [] : [[file.name, file.before]]);
      const newMap = new Map(file.after === null ? [] : [[file.name, file.after]]);
      const built = buildFilesPatch(oldMap, newMap);
      const read = readDiff(built.patch);
      if (read.kind === "files" && read.files.length > 0) {
        entries.push({ ...read.files[0]!, key });
      } else {
        entries.push({
          key,
          path: file.name,
          oldPath: null,
          change: file.before === null ? "new" : file.after === null ? "deleted" : "change",
          binary: false,
          added: built.added,
          deleted: built.removed,
          kept: true,
          patch: built.patch || null,
          command: null,
        });
      }
    });
    return { parsedDiff: { kind: "files", files: entries } satisfies ReadDiff, byKey: lookup };
  }, [query.data?.files]);

  const diffFiles = parsedDiff.kind === "files" ? parsedDiff.files : [];
  const { showSource, actions } = useEmbeddedDiffLook(diffFiles);

  if (query.isError && !query.data)
    return <ReadFailure what={t("detail.filesFailed")} error={query.error} retry={() => void query.refetch()} />;
  if (!query.data) return <RegionSkeleton shape="rows" />;
  const { files, more, excluded } = query.data;
  const timed = times && saysTimes([entry], query.data.times);
  if (!timed && files.length === 0 && more === 0 && excluded === 0) return null;
  return (
    <div data-change-files={entry.seq} className="flex min-w-0 flex-col gap-2">
      {timed && <div className="flex min-w-0 items-baseline gap-4 text-xs">
        {severalMakers([entry]) && <FromLabel did="changed" />}
        <ChangeTimes entries={[entry]} times={query.data.times} />
      </div>}
      {files.length > 0 && (
        <UnifiedFileDiff
          key={entry.seq}
          diff=""
          parsedDiff={parsedDiff}
          split={false}
          showSource={showSource}
          headerActions={actions}
          renderFileBody={(file) => {
            const changed = byKey.get(file.key);
            if (!changed?.withheld) return undefined;
            return <Message tone="info" size="line" className="px-pane" title={t(`detail.withheld.${changed.withheld}`)} />;
          }}
          renderFileActions={(file) => {
            const changed = byKey.get(file.key);
            return changed ? <ExcludeButton path={changed.path} holds="file" /> : null;
          }}
        />
      )}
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
    offerBack("change-excluded", "success", t("exclusions.done", { name: path.split("/").at(-1), place: t("group.settings"), setting: t("exclusions.title") }), t("exclusions.undo"),
      () => edit.mutate({ rules: lines.filter((_, at) => at !== lines.lastIndexOf(rule)).join("\n"), expectedRevision: revision }));
  } });
  return <Button type="button" variant="quiet" size="note" data-change-exclude={path} className="-ms-2 flex-none self-start" disabled={edit.isPending} onClick={exclude}>
    <Icon name="hide" className="size-3.5" />{t(`exclusions.exclude.${holds}`)}
  </Button>;
}

/** The times of what one maker did in a row, and that maker where there are others, or why where alpacawork did it. */
export function TurnBy({ at, maker }: { at: readonly number[]; maker?: LineMaker }) {
  return <>
    {at.map((each, index) => <span key={`${each}-${index}`} className="flex-none tabular-nums">{formatEntryClock(each)}</span>)}
    {maker && <span className="flex min-w-2/5 flex-1 basis-0 items-baseline gap-2">{maker.by === "app" && <FromLabel did="reason" />}<Maker maker={maker} linked /></span>}
  </>;
}

type Times = readonly HistoryFiles["times"][number][];
const whyOf = (maker: LineMaker) => maker.by === "app" ? maker.why : null;

const timesOf = (entries: readonly HistoryEntry[], times: Times): Times => times.length > 0 ? times : entries;
const isUncommitted = (entries: readonly HistoryEntry[]) => entries.at(-1)?.action === "uncommitted";

/** Whether the times say more than the one time over the title. */
const saysTimes = (entries: readonly HistoryEntry[], times: Times) => timesOf(entries, times).length > 1 || severalMakers(entries) || isUncommitted(entries);

/** When the entries changed, oldest first, and by whom, or why where alpacawork did it: those made alike in a row share its words. */
export function ChangeTimes({ entries, times }: { entries: readonly HistoryEntry[]; times: Times }) {
  const { t } = useTranslation("changes");
  const all = timesOf(entries, times), [whole, setWhole] = useState(false);
  const uncommitted = isUncommitted(entries), named = severalMakers(entries);
  if (!saysTimes(entries, times)) return null;
  const turns: { maker: LineMaker; times: Times[number][] }[] = [];
  for (const time of whole ? all : all.slice(-TIMES)) {
    const last = turns.at(-1), maker = makerAt(entries, time);
    if (last && sameMaker(last.times[0]!, time) && whyOf(last.maker) === whyOf(maker)) last.times.push(time); else turns.push({ maker, times: [time] });
  }
  return <ul data-change-times className="m-0 min-w-0 flex-1 list-none p-0 text-xs text-muted">
    {all.length > TIMES && <li><MoreLine data-change-earlier-times label={t("detail.earlierTimes", { count: all.length - TIMES })} open={whole} onClick={() => setWhole(!whole)} /></li>}
    {turns.map(({ maker, times: made }, index) => <li key={`${made[0]!.at}-${index}`} className="flex min-w-0 flex-wrap items-baseline gap-x-2 py-0.5">
      <TurnBy at={made.map(({ at }) => at)} maker={named ? maker : undefined} />
      {index === turns.length - 1 && uncommitted && <span className="flex-none">{t("action.uncommitted")}</span>}
    </li>)}
  </ul>;
}
