import { useDeferredValue, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { z } from "zod";
import type { checkListResultSchema } from "@alpacawork/contract";
import { AiAddedMark, AiAddedNote } from "@/components/ui/ai-added-mark";
import { Caret } from "@/components/ui/caret";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TaskId } from "@/components/ui/task-id";
import { useCatalogCheck, useCheckFolder } from "@/data/checks";
import { useProjects } from "@/data/queries";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { cn } from "@/lib/utils";
import { closeCheckCatalog, useCheckCatalog, type CheckCatalogPlace } from "@/state/check-catalog";
import { useViewStore } from "@/state/view-store";

type Listed = z.output<typeof checkListResultSchema>;
type Summary = Listed["checks"][number];
/** Where the list opens: at one check, with the folders on its way open. */
type Focus = Pick<CheckCatalogPlace, "check" | "path">;

/** A row pressed whole, its caret first. */
const ROW = "flex min-h-control-sm w-full min-w-0 cursor-pointer touch-manipulation items-center gap-2 py-1 pr-3 text-left hover:bg-hover narrow:min-h-10 focus-visible:-outline-offset-2";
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
  return <section aria-label={t("checkCatalog.title")} data-check-catalog className="absolute inset-0 z-20 flex animate-rise flex-col bg-lit">
    <div className="flex min-h-12 flex-none items-center gap-2 border-b border-rule pt-2 pe-3 pb-1.5 ps-4 narrow:ps-3">
      <button ref={back} type="button" onClick={() => closeCheckCatalog()}
        className="-ms-2 inline-flex h-8 flex-none items-center gap-0.5 rounded-md ps-1 pe-2.5 text-muted hover:bg-hover hover:text-ink narrow:h-11">
        <Icon name="left" className="size-3.5" />{t("checkCatalog.back")}</button>
      <h2 className="m-0 min-w-0 truncate text-base font-semibold">{t("checkCatalog.title")}</h2>
    </div>
    <div data-check-catalog-scroll className="min-h-0 flex-1 overflow-auto px-4 pt-3 pb-6 narrow:px-3">
      <p className="m-0 text-sm text-soft">{t("checkCatalog.scope", { project: project?.title ?? place.project })}</p>
      <p className="m-0 mt-1 text-xs text-soft">{t("checkCatalog.note")}</p>
      <label className="mt-3 mb-2 flex h-9 items-center gap-2 rounded-md border border-line px-2.5 focus-within:border-ink narrow:h-11">
        <Icon name="search" className="size-4 flex-none text-soft" />
        <input type="search" value={words} onChange={event => setWords(event.target.value)} placeholder={t("checkCatalog.search")}
          aria-label={t("checkCatalog.search")} className="min-w-0 flex-1 bg-transparent text-base outline-none" /></label>
      <CheckFolder key={text} project={place.project} path="" text={text} focus={text ? undefined : place} top />
    </div>
  </section>;
}

/** One folder's contents: its checks, then the folders inside it; or, with `text`, the checks and folders that hold it. */
function CheckFolder({ project, path, text = "", focus, top = false }: { project: string; path: string; text?: string; focus?: Focus; top?: boolean }) {
  const { t } = useTranslation("reader");
  const read = useCheckFolder(project, path, text);
  if (read.isError && !read.data) return <ReadFailure what={t("checkCatalog.unread")} error={read.error} retry={() => void read.refetch()} />;
  if (!read.data) return <RegionSkeleton shape="text" />;
  const { folders, checks } = read.data;
  if (top && !folders.length && !checks.length) return <p className="m-0 text-sm text-soft">{t(text ? "checkCatalog.noMatch" : "checkCatalog.empty")}</p>;
  // A match is found wherever it stands, so it is drawn at the top's depth with its folder said beside it.
  const flat = !!text;
  return <ul className={cn("m-0 list-none p-0", top ? "overflow-hidden rounded-sm border border-line" : "border-t border-line")}>
    {checks.map(check => <CheckRow key={check.id} project={project} check={check} focus={focus} flat={flat} />)}
    {folders.map(folder => <FolderRow key={folder.path} project={project} folder={folder} focus={focus} flat={flat} />)}
  </ul>;
}

/** The room before a row at a depth (0: the top's own rows): each level one caret and its gap further in. */
const indent = (depth: number) => ({ paddingInlineStart: `calc(var(--spacing) * ${3 + 4 * depth})` });
/** How many folders a path is inside of: a folder's rows sit one level deeper than the folder, a check's detail one more. */
const depth = (path: string) => path === "" ? 0 : path.split("/").length;

function FolderRow({ project, folder, focus, flat }: { project: string; folder: Listed["folders"][number]; focus?: Focus; flat: boolean }) {
  const { t } = useTranslation("reader");
  const [open, setOpen] = useState(() => within(folder.path, focus));
  const name = flat ? folder.path : folder.path.slice(folder.path.lastIndexOf("/") + 1);
  return <li className="border-b border-line last:border-b-0" data-check-folder={folder.path}>
    {/* The caret sits on the name's line, as on a check's, with when it is needed under the name. */}
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={cn(ROW, "flex-col items-stretch gap-0 py-1.5")}
      style={indent(flat ? 0 : depth(folder.path) - 1)}>
      <span className="flex min-w-0 items-center gap-2"><Caret open={open} /><span className="min-w-0 truncate font-semibold">{name}</span>
        <span className="flex-none text-xs tabular-nums text-soft">{t("checkCatalog.count", { count: folder.count })}</span></span>
      <span className="pl-4 text-xs text-soft">{folder.when}</span></button>
    {open && <CheckFolder project={project} path={folder.path} focus={focus} />}
  </li>;
}

function CheckRow({ project, check, focus, flat }: { project: string; check: Summary; focus?: Focus; flat: boolean }) {
  const { t } = useTranslation("reader");
  const owner = useProjects().find(({ id }) => id === check.project);
  const focused = !!focus?.check && (focus.check === check.id || focus.check === check.global?.check);
  const [open, setOpen] = useState(focused);
  const row = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const at = row.current;
    if (!focused || !at) return;
    // Only the list's own scroll moves: scrolling into view would move the window, or a phone's sheet, under the list too.
    const box = at.closest("[data-check-catalog-scroll]");
    if (box) box.scrollTop += at.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight / 3;
    at.focus({ preventScroll: true });
  }, [focused]);
  // A check this project takes from above says where from on its row; its own say nothing.
  const from = check.project === project ? null : check.project === null ? t("checkCatalog.global") : owner?.title ?? check.project;
  return <li className={cn("border-b border-line last:border-b-0", open && "bg-bg")} data-check={check.id}>
    <button ref={row} type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={ROW} style={indent(flat ? 0 : depth(check.path))}>
      <Caret open={open} />
      {/* Where the check comes from takes at most the same share of every row, its project's name shortened past it, so
          the names line up down the list; the ID is never shortened. */}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn("break-words", !open && "line-clamp-2")}>{check.text}</span>
        {flat && check.path && <span className="truncate text-xs text-soft">{check.path}</span>}</span>
      {check.auto && <AiAddedMark />}
      <span className="flex max-w-[40%] flex-none text-xs tabular-nums text-soft">{from && <span className="mr-2 truncate">{from}</span>}<span className="flex-none">{check.id}</span></span></button>
    {open && <CheckDetail project={project} check={check} flat={flat} />}
  </li>;
}

/**
 * What a check asks, read when it is opened, named as a Task's checklist names the same parts: when it is needed, the
 * pass condition, how it is checked (with this project's own way, for a check that follows a global one, and the global
 * check it comes from), and the tasks it came from.
 */
function CheckDetail({ project, check, flat }: { project: string; check: Summary; flat: boolean }) {
  const { t } = useTranslation("reader");
  const read = useCatalogCheck(project, check.id, true);
  if (read.isError) return <ReadFailure what={t("checkCatalog.unread")} error={read.error} retry={() => void read.refetch()} />;
  const full = read.data?.check;
  if (!full) return <RegionSkeleton shape="text" />;
  // A task it came from is read in the reader's place, the list closing for it.
  const open = (task: string) => useViewStore.getState().openTask(task, { reader: true });
  return <div className="flex flex-col gap-3 pr-3 pb-3 text-sm" style={indent((flat ? 0 : depth(check.path)) + 1)} data-check-detail>
    {full.auto && <AiAddedNote className="m-0 text-soft" />}
    <Part label={t("checkCatalog.when")}>{full.when}</Part>
    <Part label={t("turns.checklist.pass")}>{full.pass}</Part>
    <Part label={t("turns.checklist.howLabel")}>{t(`turns.checklist.how.${full.how}`)}
      {full.howText && <span className="block">{full.global ? t("turns.checklist.howHere", { how: full.howText }) : full.howText}</span>}
      {full.global && full.command && !full.howText && <span className="block">{t("turns.checklist.howHereCommand")}</span>}
      {full.command && <code className="block font-mono break-all">{full.command}</code>}</Part>
    {full.global && <Part label={t("turns.checklist.sourceLabel")}>{t("checkCatalog.follows", { check: full.global.check })}</Part>}
    {full.sourceTasks.length > 0 && <div className="flex flex-col gap-0.5"><p className="m-0 text-soft">{t("checkCatalog.sources")}</p>
      <div className="-ms-1.5 flex flex-wrap items-center gap-x-1">{full.sourceTasks.map(task => <button key={task} type="button" onClick={() => open(task)}
        className="inline-flex min-h-8 items-center px-1.5 tabular-nums underline underline-offset-2 hover:bg-hover narrow:min-h-11 narrow:px-2.5 focus-visible:-outline-offset-2">
        <TaskId id={task} /></button>)}</div></div>}
  </div>;
}

/** One part of an opened check: its name, then what it says. */
function Part({ label, children }: { label: string; children: ReactNode }) {
  return <div className="flex min-w-0 flex-col gap-0.5"><p className="m-0 text-soft">{label}</p><div className="m-0 whitespace-pre-wrap text-ink">{children}</div></div>;
}
