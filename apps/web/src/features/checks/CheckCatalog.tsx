import { useDeferredValue, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { z } from "zod";
import type { checkListResultSchema } from "@alpacawork/contract";
import { AiAddedMark, AiAddedNote } from "@/components/ui/ai-added-mark";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TaskId } from "@/components/ui/task-id";
import { useCatalogCheck, useCheckFolder } from "@/data/checks";
import { CHECK_LINE, CHECK_WELL, Part, WORDS_MARK } from "@/features/reader/turns/Checklist";
import { useProjects } from "@/data/queries";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { cn } from "@/lib/utils";
import { closeCheckCatalog, useCheckCatalog, type CheckCatalogPlace } from "@/state/check-catalog";
import { useViewStore } from "@/state/view-store";

type Listed = z.output<typeof checkListResultSchema>;
type Summary = Listed["checks"][number];
/** Where the list opens: at one check, with the folders on its way open. */
type Focus = Pick<CheckCatalogPlace, "check" | "path">;

const within = (path: string, focus: Focus | undefined) => !!focus?.path && (focus.path === path || focus.path.startsWith(path + "/"));

/**
 * The checks the AI picks a Task's checklist from, standing over the task it was opened from in the reader's own window
 * (on a phone, its sheet): the task's project's own, its parents' and the global ones, folder by folder, each opened to
 * when it is needed, its pass condition, how it is checked and the tasks it came from. Back (and Escape) is the task again,
 * where it was. Read only: an AI registers checks, and a person asks the coordinator to change one.
 */
export function CheckCatalogLayer({ task }: { task: string }) {
  const place = useCheckCatalog(state => state.place);
  if (!place || place.task !== task) return null;
  return <CheckCatalog key={`${place.project}/${place.check ?? ""}`} place={place} />;
}

function CheckCatalog({ place }: { place: CheckCatalogPlace }) {
  const { t } = useTranslation("reader");
  const project = useProjects().find(({ id }) => id === place.project);
  const [words, setWords] = useState("");
  const text = useDeferredValue(words.trim());
  const back = useRef<HTMLButtonElement>(null);
  useEscapeLayer(true, ESCAPE_LAYER.dialog, () => closeCheckCatalog());
  // Opened for the whole list the focus starts on its way back; opened at one check, that check's row takes it.
  useEffect(() => { if (!place.check) back.current?.focus({ preventScroll: true }); }, [place.check]);
  return <section aria-label={t("checkCatalog.title")} data-check-catalog
    className="absolute inset-0 z-20 flex animate-rise flex-col bg-lit">
    <div className="flex min-h-12 flex-none items-center gap-2 border-b border-rule pt-2 pe-3 pb-1.5 ps-4 narrow:ps-3">
      <button ref={back} type="button" onClick={() => closeCheckCatalog()}
        className="-ms-2 inline-flex h-8 flex-none items-center gap-0.5 rounded-md ps-1 pe-2.5 text-muted hover:bg-hover hover:text-ink narrow:h-11">
        <Icon name="left" className="size-3.5" />{t("checkCatalog.back")}</button>
      <h2 className="m-0 min-w-0 truncate text-base font-semibold">{t("checkCatalog.title")}</h2>
    </div>
    <div data-check-catalog-scroll className="min-h-0 flex-1 overflow-auto px-4 pt-3 pb-6 narrow:px-3">
      <p className="m-0 text-sm text-soft">{t("checkCatalog.scope", { project: project?.title ?? place.project })}</p>
      <label className="mt-3 mb-2 flex h-9 items-center gap-2 rounded-md border border-line px-2.5 focus-within:border-ink narrow:h-11">
        <Icon name="search" className="size-4 flex-none text-soft" />
        <input type="search" name="check-search" value={words} onChange={event => setWords(event.target.value)} placeholder={t("checkCatalog.search")}
          aria-label={t("checkCatalog.search")} className="min-w-0 flex-1 bg-transparent text-base outline-none" /></label>
      <CheckFolder key={text} project={place.project} path="" text={text} focus={text ? undefined : place} top />
    </div>
  </section>;
}

/**
 * One folder's contents: its checks, then the folders inside it; or, with `text`, the checks and folders that hold it.
 * Drawn as a Task's checklist draws its checks: the top a list between two rules, each folder a quiet heading over its
 * rows one step in. `when`: the folder's own, which a check that says the same does not repeat.
 */
function CheckFolder({ project, path, text, focus, when, top }: { project: string; path: string; text?: string; focus?: Focus; when?: string; top?: boolean }) {
  return <FolderContents read={useCheckFolder(project, path, text)} {...{ project, path, text, focus, when, top }} />;
}

/** What reading a folder's contents shows: its rows, the failure that kept them, or the wait. */
const folderFace = (read: ReturnType<typeof useCheckFolder>) => read.data ? "read" as const : read.isError ? "failed" as const : "wait" as const;
/** What reading one check shows: the failure, its words, or the wait (a read that fails over held words shows the failure). */
const checkFace = (read: ReturnType<typeof useCatalogCheck>) => read.isError ? "failed" as const : read.data?.check ? "read" as const : "wait" as const;

/** A folder's contents, read by whoever holds its height: it moves to them rather than taking their height at once. */
function FolderContents({ read, project, path, text = "", focus, when, top = false }: {
  read: ReturnType<typeof useCheckFolder>; project: string; path: string; text?: string; focus?: Focus; when?: string; top?: boolean;
}) {
  const { t } = useTranslation("reader");
  const face = folderFace(read);
  if (face === "failed") return <ReadFailure what={t("checkCatalog.unread")} error={read.error} retry={() => void read.refetch()} />;
  if (face === "wait") return <RegionSkeleton shape="text" />;
  const { folders, checks } = read.data!;
  if (top && !folders.length && !checks.length) return <p className="m-0 text-sm text-soft">{t(text ? "checkCatalog.noMatch" : "checkCatalog.empty")}</p>;
  // A match is found wherever it stands, so it is drawn at the top's depth with its folder said under it.
  const flat = !!text;
  return <ul className={cn("m-0 list-none p-0", top ? "border-y border-rule py-1" : "pb-1 pl-3")}>
    {checks.map(check => <CheckRow key={check.id} project={project} check={check} focus={focus} flat={flat} when={when} />)}
    {folders.map(folder => <FolderRow key={folder.path} project={project} folder={folder} focus={focus} flat={flat} top={top} />)}
  </ul>;
}

/** A folder is a heading over its rows, quieter than they are, its count beside its name and when it is needed under it. */
function FolderRow({ project, folder, focus, flat, top }: { project: string; folder: Listed["folders"][number]; focus?: Focus; flat: boolean; top: boolean }) {
  const { t } = useTranslation("reader");
  const [open, setOpen] = useState(() => within(folder.path, focus));
  const name = flat ? folder.path : folder.path.slice(folder.path.lastIndexOf("/") + 1);
  const read = useCheckFolder(project, folder.path, "", open);
  return <li className={cn(top && "border-t border-rule first:border-t-0")} data-check-folder={folder.path}>
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={CHECK_LINE}>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-2"><span className="min-w-0 truncate font-semibold">{name}</span>
          <span className="flex-none text-xs tabular-nums">{t("checkCatalog.count", { count: folder.count })}</span></span>
        <span className="text-xs break-words">{folder.when}</span></span>
      <span className="flex h-lh flex-none items-center"><DisclosureChevron open={open} /></span></button>
    <DisclosureBody open={open} swap={folderFace(read)}>
      <FolderContents read={read} project={project} path={folder.path} focus={focus} when={folder.when} /></DisclosureBody>
  </li>;
}

function CheckRow({ project, check, focus, flat, when }: { project: string; check: Summary; focus?: Focus; flat: boolean; when?: string }) {
  const focused = !!focus?.check && (focus.check === check.id || focus.check === check.global?.check);
  const [open, setOpen] = useState(focused);
  const read = useCatalogCheck(project, check.id, open);
  const row = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const at = row.current;
    if (!focused || !at) return;
    // Only the list's own scroll moves: scrolling into view would move the window, or a phone's sheet, under the list too.
    const box = at.closest("[data-check-catalog-scroll]");
    if (box) box.scrollTop += at.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight / 3;
    at.focus({ preventScroll: true });
  }, [focused]);
  return <li data-check={check.id}>
    <button ref={row} type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={CHECK_LINE}>
      {/* The words take the line's width. An AI's own check leads its words with the mark, as a Task's own check does, so the
          mark stands at one place on every row; the number ends the line. */}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={cn("break-words text-ink", !open && "line-clamp-2")}>{check.auto && <span className={WORDS_MARK}><AiAddedMark /></span>}{check.text}</span>
        {flat && check.path && <span className="truncate text-xs">{check.path}</span>}</span>
      <span className="flex h-lh flex-none items-center"><span className="text-xs tabular-nums">{check.id}</span></span>
      <span className="flex h-lh flex-none items-center"><DisclosureChevron open={open} /></span></button>
    <DisclosureBody open={open} swap={checkFace(read)}>
      <CheckDetail read={read} project={project} check={check} when={flat ? undefined : when} /></DisclosureBody>
  </li>;
}

/**
 * What a check asks, read when it is opened, named as a Task's checklist names the same parts: when it is needed (unless
 * its folder says the same), the pass condition, how it is checked (with this project's own way, for a check that follows
 * a global one), and where it comes from: the project above or the global check, and the tasks it came from. An AI's own
 * check says so last.
 */
function CheckDetail({ read, project, check, when }: { read: ReturnType<typeof useCatalogCheck>; project: string; check: Summary; when?: string }) {
  const { t } = useTranslation("reader");
  const owner = useProjects().find(({ id }) => id === check.project);
  const face = checkFace(read);
  if (face === "failed") return <ReadFailure what={t("checkCatalog.unread")} error={read.error} retry={() => void read.refetch()} />;
  if (face === "wait") return <RegionSkeleton shape="text" />;
  const full = read.data!.check;
  // A check this project takes from above says where from; its own say nothing.
  const from = check.project === project ? null : check.project === null ? t("checkCatalog.global") : owner?.title ?? check.project;
  // A task it came from is read in the reader's place, the list closing for it.
  const open = (task: string) => useViewStore.getState().openTask(task, { reader: true });
  return <div className={cn(CHECK_WELL, "bg-well")} data-check-detail>
    {full.when.trim() !== when?.trim() && <Part label={t("checkCatalog.when")}><p className="m-0 whitespace-pre-wrap wrap-anywhere text-ink">{full.when}</p></Part>}
    <Part label={t("turns.checklist.pass")}><p className="m-0 whitespace-pre-wrap wrap-anywhere text-ink">{full.pass}</p></Part>
    <Part label={t("turns.checklist.howLabel")}><p className="m-0 text-ink">{t(`turns.checklist.how.${full.how}`)}</p>
      {full.howText && <p className="m-0 whitespace-pre-wrap wrap-anywhere text-ink">{full.global ? t("turns.checklist.howHere", { how: full.howText }) : full.howText}</p>}
      {full.global && full.command && !full.howText && <p className="m-0 text-ink">{t("turns.checklist.howHereCommand")}</p>}
      {full.command && <code className="font-mono wrap-anywhere whitespace-pre-wrap text-ink">{full.command}</code>}</Part>
    {(from || full.global || full.sourceTasks.length > 0) && <Part label={t("turns.checklist.sourceLabel")}>
      {from && <p className="m-0 text-ink">{from}</p>}
      {full.global && <p className="m-0 text-ink">{t("checkCatalog.follows", { check: full.global.check })}</p>}
      {/* On a phone each number is 44px to press, standing in the flow so wrapped lines keep apart; the list's own lines
          keep the room of one line of words above and below, as a row of checks does (CHECK_LINE). */}
      {full.sourceTasks.length > 0 && <p className="m-0 flex flex-wrap items-baseline gap-x-2 narrow:-my-[calc((--spacing(11)-1lh)/2)] narrow:gap-x-4"><span className="text-soft">{t("checkCatalog.sources")}</span>
        {full.sourceTasks.map(task => <button key={task} type="button" onClick={() => open(task)}
          className="-mx-1 inline-flex items-center rounded-sm px-1 tabular-nums text-ink underline underline-offset-2 hover:bg-hover narrow:min-h-11"><TaskId id={task} /></button>)}</p>}</Part>}
    {full.auto && <AiAddedNote className="m-0 text-soft" />}
  </div>;
}
