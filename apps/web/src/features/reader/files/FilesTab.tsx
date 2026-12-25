import { deliverablePartPath } from "@alpacawork/contract";
import { useTaskDeliverables } from "../deliverable-data";
import { deliverableTypeBadge } from "../DeliverablePartView";
import { VerdictSquare } from "../VerdictSquare";
import { openInboxDeliverable, openReaderFile } from "../../inbox/state";
import { closeDeskTab, useVisibleTaskTab } from "../../inbox/desk-tabs";
import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { Button } from "@/components/ui/button";
import { OtherFiles } from "./OtherFiles";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { Seg } from "@/components/ui/tabs";
import { taskFileUrl, taskFilesLink } from "@/data/task-file-url";
import type { TaskDetail } from "@/data/types";
import {
  WORK_FOLDER, baseName, folderOf, isMedia, mediaKind, visibleFileMedia,
  type MediaSet, type TaskFile,
} from "@/domain/task-files";
import { formatLogTime } from "@/domain/time";
import { textClip, writeClip } from "@/lib/clipboard";
import { cn } from "@/lib/utils";
import { closeView } from "@/state/history-step";
import { fileOpeningInReader, useViewStore } from "@/state/view-store";
import { SummaryCounts, useDiffNaming } from "../diff/DiffPages";
import { DiffTitle } from "../diff/commits";
import { UrlImageSlider, useOpenUrlImage } from "../ImageSlider";
import { AudioTile, VideoPoster } from "../TaskMedia";
import { fileMediaSlide, taskMediaSource } from "./file-media";
import { useFileShelves, useShelfSheet } from "./file-shelves";

export type FilesTask = Pick<TaskDetail, "id" | "title" | "files" | "deliverableCount">;

/**
 * The Deliverables tab's list, with the task's other files folded under it as a review sheet. The task folder files
 * (fileShelves) are on one page in the order a reviewer reads them: documents, then images grouped into comparable sets
 * with every version visible; each part newest first. Folders
 * holding task folder files are filters above the sheet, the work files the one filter set apart. The URL's `path`
 * is the folder. A row of either list opens in a tab of its own.
 */
export function FilesTab({ task, path }: { task: FilesTask; path: string }) {
  const setFilePath = useViewStore(state => state.setFilePath);
  return <Sheet key={task.id} task={task} folder={folderOf(path)} onOpen={next => setFilePath(task.id, next)} />;
}

/** The link to what is open, for pasting into a report or a chat. */
const copyLink = (taskId: string, path: string) => void writeClip(textClip(new URL(taskFilesLink(taskId, path), location.origin).href));

/** The media heading: one kind's own name, or the general one for a mix. */
const HEADINGS: Record<string, "files.images" | "files.videos"> = { image: "files.images", video: "files.videos" };

/** Each Task's other files as last folded or unfolded by hand, in the folder it was done in: the tab is drawn anew each time it comes forward. */
const useFilesFold = create<Record<string, { folder: string; open: boolean }>>(() => ({}));

function Sheet({ task, folder, onOpen }: { task: FilesTask; folder: string; onOpen: (path: string) => void }) {
  const { t } = useTranslation("reader");
  const hasDeliverables = task.deliverableCount > 0;
  const deliverables = useTaskDeliverables(hasDeliverables ? task.id : undefined);
  const fold = useFilesFold(state => state[task.id]);
  const [shown, setShown] = useState(100);
  const openImage = useOpenUrlImage();
  const shelves = useFileShelves(task)!;
  const { top, chip, inView, activeFolder } = useShelfSheet(shelves, folder);
  const folders: [string, string, number][] = [];
  if (shelves.folder.length > 0) folders.push(["", t("files.all"), shelves.folder.length]);
  for (const { path, count } of top) folders.push([path, baseName(path), count]);
  if (shelves.work.length > 0) folders.push([WORK_FOLDER, t("files.work"), shelves.work.length]);
  const documents = useMemo(() => inView.filter(file => !isMedia(file.name)), [inView]);
  const sets = useMemo(() => visibleFileMedia(inView), [inView]);
  const slides = useMemo(() => {
    const slide = (file: TaskFile, alt: string) => fileMediaSlide(file.name, alt, taskMediaSource(task.id, file.name, file));
    return sets.flatMap(set => set.items.map(item => slide(item.file, set.single ? baseName(item.file.name)
      : [set.label, versionOf(item, set, t)].filter(Boolean).join(" ")))).filter(item => item !== null);
  }, [sets, t, task.id]);
  const showFolder = (next: string) => {
    useFilesFold.setState({ [task.id]: { folder: folderOf(next), open: true } });
    onOpen(next);
  };
  const relative = (name: string) => name.startsWith(activeFolder) ? name.slice(activeFolder.length) : name;
  const others = <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-1">
      {/* The chips fold within their own box, so the copy stays at the end of the first line. */}
      <div role="toolbar" aria-label={t("files.path")} className="flex items-start gap-2">
        <div data-files-folders="" className="flex min-w-0 flex-1 items-start">
          <Seg label={t("files.path")} items={folders} value={chip} onChange={showFolder} onAgain={() => showFolder(chip)} />
        </div>
        <Button variant="quiet" size="icon" aria-label={t("files.copyLink")} title={t("files.copyLink")} onClick={() => copyLink(task.id, activeFolder)}>
          <Icon name="copy" className="size-3.5" />
        </Button>
      </div>
      {activeFolder !== chip && <p className="m-0 text-sm text-muted">{t("files.inFolder", { folder: activeFolder })}</p>}
      </div>
      {!inView.length && <Message tone="empty" icon="folder" title={t("files.empty")} />}
      {documents.length > 0 && <div className="flex flex-col gap-1">
        <h4 className="m-0 text-sm font-normal text-muted">{t("files.documents")}</h4>
        <ul className="m-0 flex list-none flex-col border-t border-line p-0">
          {documents.slice(0, shown).map(file => <li key={file.name} className="border-b border-line">
            <DocumentRow taskId={task.id} file={file} name={<><span className="text-muted">{folderOf(relative(file.name))}</span>{baseName(file.name)}</>} />
          </li>)}
        </ul>
        {documents.length > shown && <Button variant="quiet" className="self-start" onClick={() => setShown(count => count + 100)}>
          {t("ruleTab.more", { shown, total: documents.length })}
        </Button>}
      </div>}
      {sets.length > 0 && <div className="flex flex-col gap-2">
        <h4 className="m-0 text-sm font-normal text-muted">{t(HEADINGS[[...new Set(sets.flatMap(set => set.items.map(item => mediaKind(item.file.name))))].join()] ?? "files.media")}</h4>
        <div className="flex flex-col gap-4">
        {sets.map(set => {
          // A set is named by its name and folder; loose media by their folder, or as the others in the Task folder.
          const where = relative(set.folder);
          const name = !set.single ? set.label : where ? t("files.otherIn", { folder: where.slice(0, -1) }) : t("files.otherMedia");
          return <div key={set.key} className="flex flex-col gap-2">
            {/* A heading is needed only beside another set. */}
            {!(set.single && sets.length === 1) && <div className="flex min-w-0 items-baseline gap-2">
              <span className="min-w-0 truncate text-md font-medium">{name}</span>
              {!set.single && where && where !== `${set.label}/` && <span className="truncate text-sm text-muted">{where}</span>}
            </div>}
            {/* Every picture shows its own time under its name, as the rows do, in cells of one size, so none hides off the edge. */}
            <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-x-2 gap-y-3 p-0">
              {set.items.map(item => <li key={item.file.name} className="min-w-0">
                <button type="button" className="group flex w-full min-w-0 flex-col gap-1 rounded-control p-0 text-left" onClick={event => {
                  const path = item.file.name;
                  if (fileOpeningInReader(task.id, path).view) openReaderFile(task.id, path, { sourcePane: "files" });
                  else openImage(event.currentTarget, path);
                }}
                  aria-label={baseName(item.file.name)}>
                  <span className="block aspect-[4/3] w-full overflow-hidden rounded-control border border-line bg-surface group-hover:border-lit-line">
                    <Thumb task={task} file={item.file} className="size-full" />
                  </span>
                  <span className="w-full truncate text-xs">{set.single ? baseName(item.file.name) : versionOf(item, set, t)}</span>
                  <span className="text-xs text-muted"><FileMeta file={item.file} /></span>
                </button>
              </li>)}
            </ul>
          </div>;
        })}
        </div>
      </div>}
  </div>;
  return <section aria-label={task.title} className="flex flex-col gap-5 pt-2">
    {!!deliverables.data?.length && <div>
      <h4 className="m-0 flex items-baseline gap-2 border-b border-line pb-2 text-sm font-semibold text-ink">{t("deliverable.list")}
        <span className="text-xs font-normal tabular-nums text-muted">{deliverables.data.length}</span></h4>
      <ul className="m-0 list-none p-0">{deliverables.data.map(item => <li key={item.id} className="border-b border-line">
        <DeliverableRow taskId={task.id} item={item} />
      </li>)}</ul>
    </div>}
    {deliverables.error && <ReadFailure error={deliverables.error} retry={() => deliverables.refetch()} />}
    <UrlImageSlider images={slides} />
    {hasDeliverables
      ? task.files.length > 0 && <OtherFiles count={task.files.length} open={fold?.folder === folder ? fold.open : !!folder}
        onOpenChange={open => useFilesFold.setState({ [task.id]: { folder, open } })} bodyClassName="pt-2">{others}</OtherFiles>
      : <>
        <Message tone="empty" {...(task.files.length ? { size: "line" } : { icon: "file" })} title={t("deliverable.none")} />
        {task.files.length > 0 && others}
      </>}
  </section>;
}

/** What tells a version from the others of its set: the facets that vary among them, else its file's extension. */
const versionOf = (item: MediaSet["items"][number], set: MediaSet, t: (key: string) => string) => {
  let version = "";
  for (const facet of set.varies) {
    const value = item.facets[facet] && t(`files.facet.${item.facets[facet]}`);
    if (value) version += (version ? " " : "") + value;
  }
  return version || (item.file.name.split(".").at(-1)?.toUpperCase() ?? "");
};

/** What a list's rows have open in a tab of its own now, and the way to close it, for a row pressed again. */
function useTabRow<T>(taskId: string, select: Parameters<typeof useVisibleTaskTab<T>>[1]) {
  const { value, entry, desk } = useVisibleTaskTab(taskId, select);
  return { value, close: () => entry && desk ? closeDeskTab(desk, entry) : closeView() };
}

/** A deliverable's row; pressed again while its deliverable is in sight it closes it, as a document's row does. */
function DeliverableRow({ taskId, item }: { taskId: string; item: NonNullable<ReturnType<typeof useTaskDeliverables>["data"]>[number] }) {
  const { t } = useTranslation("reader");
  const { value: shown, close } = useTabRow(taskId, ref => ref.kind === "deliverable" && ref.deliverableId === item.id ? true : undefined);
  const ng = item.verdict_summary?.ng ?? 0;
  const hasThumb = item.latest !== null && !!item.thumbnail;
  return <button type="button" aria-current={shown || undefined} data-deliverable-pick={item.id} className="hang group grid cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-center gap-3 rounded-control py-3 text-left transition-colors duration-(--motion-fast) ease-out hover:bg-hover aria-[current=true]:bg-tint"
    onClick={() => shown ? close() : openInboxDeliverable(taskId, item.id)}>
    <span className="grid aspect-[4/3] w-[4.5rem] flex-none place-items-center overflow-hidden rounded-control border border-line bg-well text-xs font-semibold text-muted">
      {hasThumb ? <img className="size-full object-cover" alt="" loading="lazy"
        src={deliverablePartPath(item.id, item.latest!, item.thumbnail!)} />
        : <span className="font-mono">{deliverableTypeBadge(item.primary_path)}</span>}
    </span>
    <span className="min-w-0"><span className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs tabular-nums text-muted">
      <WrittenAt at={item.updated_at} />
      <span>{item.latest ? t("deliverable.version", { n: item.latest }) : t("deliverable.noVersion")}</span>
      {ng > 0 && <span className="inline-flex items-center gap-1 font-medium text-(--sent-back)">
        <VerdictSquare kind="ng" />
        <span>NG {ng}</span>
      </span>}
    </span>
      <strong className="block truncate text-base font-semibold">{item.name}</strong>
      {item.change && <span className="block truncate text-sm text-muted">{item.change}</span>}</span>
  </button>;
}

/**
 * A document's row; it opens the document in the viewer. A report diff's leads with its commits' title, by which it is
 * told from the others (its file is named by a hash), or how much it changes where its file names no commit; its file's
 * name under it. The row of the document read now stands on the tint, and pressed again closes it, as a report's diff row does.
 */
function DocumentRow({ taskId, file, name }: { taskId: string; file: TaskFile; name: ReactNode }) {
  const naming = useDiffNaming(taskId, file);
  const heading = naming && (naming.title ? <DiffTitle title={naming.title} className="min-w-0 truncate" /> : <SummaryCounts summary={naming.summary} className="min-w-0" />);
  const { value: shown, close } = useTabRow(taskId, ref => ref.kind === "file" && ref.path === file.name ? true : undefined);
  const toggle = () => shown ? close() : openReaderFile(taskId, file.name, { sourcePane: "files" });
  return <Button variant="quiet" size="touch" aria-current={shown || undefined} data-file-row={file.name}
    className={cn("flex w-full min-w-0 items-center justify-start gap-2 px-1 text-left text-base text-ink active:bg-press", shown && "bg-tint hover:bg-tint")}
    onClick={toggle}>
    <Icon name="file" className="size-4 text-muted" />
    {heading ? <TwoLines heading={heading} name={name} /> : <span className="min-w-0 flex-1 truncate">{name}</span>}
    <span className="text-sm text-muted"><FileMeta file={file} /></span>
  </Button>;
}

/** A row's name over its file's path in small letters. */
const TwoLines = ({ heading, name }: { heading: ReactNode; name: ReactNode }) => <span className="flex min-w-0 flex-1 flex-col py-1">
  {heading}
  <span className="min-w-0 truncate text-xs text-muted">{name}</span>
</span>;

/** The time a file was written, or why it cannot be read. */
function FileMeta({ file }: { file: TaskFile }) {
  const { t } = useTranslation("reader");
  return file.readable === false ? <span className="text-warn">{t("ruleTab.readFailed")}</span> : <WrittenAt at={file.at} />;
}

/** A time a file was written, as the rows show it. */
function WrittenAt({ at }: { at: string }) {
  const { i18n } = useTranslation("reader");
  return <time dateTime={at}>{formatLogTime(at, i18n.language)}</time>;
}

/** A picture of a file, or a quiet placeholder when it cannot be shown here. */
export function Thumb({ task, file, className }: { task: Pick<FilesTask, "id">; file: TaskFile; className?: string }) {
  if (file.readable === false)
    return <span className={cn("grid place-items-center text-muted", className)}><Icon name="image" className="size-5" /></span>;
  const kind = mediaKind(file.name);
  if (kind === "audio") return <AudioTile className={cn(className, "aspect-square")} />;
  const src = taskFileUrl(task.id, file.name, file.revision);
  if (kind === "video") return <VideoPoster src={src} className={className} />;
  return <img className={cn("object-contain", className)} loading="lazy" decoding="async" src={src} alt="" draggable={false} />;
}
