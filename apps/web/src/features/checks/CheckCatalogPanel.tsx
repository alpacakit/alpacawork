import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { z } from "zod";
import type { checkListResultSchema } from "@alpacawork/contract";
import { AiAddedMark, AiAddedNote } from "@/components/ui/ai-added-mark";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { ReadFailure, useReadFailure, useWaited } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TaskId } from "@/components/ui/task-id";
import { useTypingPause } from "@/components/ui/typing-pause";
import { useCatalogCheck, useCheckFolder, type CheckScopeFilter } from "@/data/checks";
import { CHECK_LINE, CHECK_WELL, Part, WORDS_MARK } from "@/features/reader/turns/Checklist";
import { checkRegistration, followingGlobal, registrationWords } from "./check-registration";
import { useProjects } from "@/data/queries";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { cn } from "@/lib/utils";
import { closeCheckCatalog, type CheckCatalogPlace } from "@/state/check-catalog";
import { useViewStore } from "@/state/view-store";

type Listed = z.output<typeof checkListResultSchema>;
type Summary = Listed["checks"][number];
/** Which folders and check details the list keeps open, by path and check ID, across searches and scope changes. */
type CatalogFolds = {
  folders: ReadonlySet<string>;
  checks: ReadonlySet<string>;
  toggleFolder: (path: string) => void;
  toggleCheck: (check: Summary) => void;
};

/** A folder and its ancestors: opened on the way to a check's folder. */
const pathTree = (path: string | null | undefined) =>
  path ? path.split("/").map((_part, index, parts) => parts.slice(0, index + 1).join("/")) : [];
const checkOpen = (checks: ReadonlySet<string>, check: Summary) =>
  checks.has(check.id) || (!!check.global && checks.has(check.global.check));
/** The read a failure belongs to: a failure is kept only while the same search and scope are asked for again. */
const readKey = (scope: CheckScopeFilter, text = "") => `${scope}\0${text}`;

export function CheckCatalog({ place }: { place: CheckCatalogPlace }) {
  const { t } = useTranslation("reader");
  const project = useProjects().find(({ id }) => id === place.project);
  const [words, setWords] = useState("");
  // The list searches once the typing rests; until the new matches are read, the last ones stay (useCheckFolder).
  const [text, setText] = useState("");
  const [openFolders, setOpenFolders] = useState(() => new Set(pathTree(place.path)));
  const [openChecks, setOpenChecks] = useState(() => new Set(place.check ? [place.check] : []));
  const [scope, setScope] = useState<CheckScopeFilter>("all");
  const typing = useTypingPause(value => { setText(value.trim()); });
  const back = useRef<HTMLButtonElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<string | null>(place.check ?? null);
  const focusWatch = useRef<MutationObserver | null>(null);
  const stopFocus = useCallback(() => {
    pendingFocus.current = null;
    focusWatch.current?.disconnect();
    focusWatch.current = null;
  }, []);
  const toggleFolder = useCallback((path: string) => setOpenFolders(current => {
    const next = new Set(current);
    if (next.has(path)) next.delete(path); else next.add(path);
    return next;
  }), []);
  const toggleCheck = useCallback((check: Summary) => setOpenChecks(current => {
    const next = new Set(current);
    if (checkOpen(current, check)) {
      next.delete(check.id);
      if (check.global) next.delete(check.global.check);
    } else next.add(check.id);
    return next;
  }), []);
  const folds: CatalogFolds = { folders: openFolders, checks: openChecks, toggleFolder, toggleCheck };
  useEscapeLayer(true, ESCAPE_LAYER.dialog, () => closeCheckCatalog());
  // Opened for the whole list the focus starts on its way back; opened at one check, that check's row takes it once.
  useEffect(() => { if (!place.check) back.current?.focus({ preventScroll: true }); }, [place.check]);
  useEffect(() => {
    const box = scroll.current, check = pendingFocus.current;
    if (!box || !check) return;
    const take = () => {
      if (pendingFocus.current !== check) return;
      const row = [...box.querySelectorAll<HTMLElement>("[data-check]")]
        .find(item => item.dataset.check === check || item.dataset.checkGlobal === check)?.querySelector<HTMLButtonElement>("button");
      if (!row) return;
      stopFocus();
      // Only the list's own scroll moves: scrolling into view would move the window, or a phone's sheet, under the list too.
      box.scrollTop += row.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight / 3;
      row.focus({ preventScroll: true });
    };
    const observer = new MutationObserver(take);
    focusWatch.current = observer;
    observer.observe(box, { childList: true, subtree: true });
    take();
    return () => {
      observer.disconnect();
      if (focusWatch.current === observer) focusWatch.current = null;
    };
  }, [stopFocus]);
  return <section aria-label={t("checkCatalog.title")} data-check-catalog
    className="absolute inset-0 z-20 flex animate-rise flex-col bg-lit">
    <div className="flex min-h-12 flex-none items-center gap-2 border-b border-rule pt-2 pe-3 pb-1.5 ps-4 narrow:ps-3">
      <button ref={back} type="button" onClick={() => closeCheckCatalog()}
        className="-ms-2 inline-flex h-8 flex-none items-center gap-0.5 rounded-md ps-1 pe-2.5 text-muted hover:bg-hover hover:text-ink narrow:h-11">
        <Icon name="left" className="size-3.5" />{t("checkCatalog.back")}</button>
      <h2 className="m-0 min-w-0 truncate text-base font-semibold">{t("checkCatalog.title")}</h2>
    </div>
    <div ref={scroll} data-check-catalog-scroll onFocusCapture={stopFocus}
      className="min-h-0 flex-1 overflow-auto px-4 pt-3 pb-6 narrow:px-3">
      <p className="m-0 text-sm text-soft">{t("checkCatalog.scope", { project: project?.title ?? place.project })}</p>
      <label className="mt-3 mb-2 flex h-9 items-center gap-2 rounded-md border border-line px-2.5 focus-within:border-ink narrow:h-11">
        <Icon name="search" className="size-4 flex-none text-soft" />
        <input type="search" name="check-search" value={words}
          onChange={event => { stopFocus(); setWords(event.target.value); typing.changed(event); }}
          onCompositionStart={typing.compositionStarted}
          onCompositionEnd={event => { typing.compositionEnded(); setWords(event.currentTarget.value); typing.settle(event.currentTarget.value); }}
          placeholder={t("checkCatalog.search")} aria-label={t("checkCatalog.search")} className="min-w-0 flex-1 bg-transparent text-base outline-none" /></label>
      <ScopeTabs value={scope} onChange={next => { stopFocus(); setScope(next); }} />
      <CheckFolder project={place.project} path="" text={text} scope={scope} folds={folds} top />
    </div>
  </section>;
}

/** The checks' registration scope above the folders: one choice for all, the global checks, or the project chain's. */
function ScopeTabs({ value, onChange }: { value: CheckScopeFilter; onChange: (next: CheckScopeFilter) => void }) {
  const { t } = useTranslation("reader");
  const name = useId();
  const options: { value: CheckScopeFilter; label: string }[] = [
    { value: "all", label: t("checkCatalog.scopeAll") },
    { value: "global", label: t("checkCatalog.scopeGlobal") },
    { value: "project", label: t("checkCatalog.scopeProject") },
  ];
  return <fieldset className="m-0 mb-3 flex min-w-0 border-b border-line p-0">
    <legend className="sr-only">{t("checkCatalog.registration")}</legend>
    {options.map(option => <label key={option.value}
      className={cn("relative flex min-h-9 min-w-0 flex-1 cursor-pointer items-center justify-center border-b-2 border-transparent px-1 text-center text-sm whitespace-nowrap text-muted transition-colors narrow:min-h-11 hover:bg-hover hover:text-ink has-[:checked]:border-working has-[:checked]:font-semibold has-[:checked]:text-ink has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-ink")}>
      <input type="radio" name={name} value={option.value} checked={value === option.value}
        onChange={() => { if (value !== option.value) onChange(option.value); }} className="sr-only" />
      {option.label}
    </label>)}
  </fieldset>;
}

/**
 * One folder's contents: its checks, then the folders inside it; or, with `text`, the checks and folders that hold it.
 * Drawn as a Task's checklist draws its checks: the top a list between two rules, each folder a quiet heading over its
 * rows one step in. `when`: the folder's own, which a check that says the same does not repeat.
 */
function CheckFolder({ project, path, text, scope, folds, when, top }: {
  project: string; path: string; text?: string; scope: CheckScopeFilter; folds: CatalogFolds; when?: string; top?: boolean;
}) {
  const read = useCheckFolder(project, path, text, scope);
  return <FolderContents read={read} failure={useReadFailure(read, readKey(scope, text))}
    {...{ project, path, scope, folds, when, top }} shown />;
}

/**
 * Opened, a line unfolds once what it holds is read (or could not be), moving once to its whole height rather than to a
 * placeholder and on again when the words arrive. Its chevron turns at once; a read that goes past the unseen wait shows
 * as the turning ring in the chevron's place, so the press is seen to be taken.
 */
function useReadLine(open: boolean, waiting: boolean) {
  const busy = open && waiting;
  return { shown: open && !waiting, busy, mark: <DisclosureChevron open={open} busy={useWaited(busy)} /> };
}

/** A read's failure, kept while it is asked again (useReadFailure), so an opened line stays open over it. */
type Failure = ReturnType<typeof useReadFailure>;
/** What reading a folder's contents shows: its rows, the failure that kept them, or the wait. */
const folderFace = (read: ReturnType<typeof useCheckFolder>, failure: Failure) => read.data ? "read" as const : failure.failed ? "failed" as const : "wait" as const;
/** What reading one check shows: the failure, its words, or the wait (a read that fails over held words shows the failure). */
const checkFace = (read: ReturnType<typeof useCatalogCheck>, failure: Failure) => failure.failed ? "failed" as const : read.data?.check ? "read" as const : "wait" as const;

/** A folder's contents, read by whoever holds its height: it moves to them rather than taking their height at once. */
function FolderContents({ read, failure, project, path, scope, folds, when, top = false, shown }: {
  read: ReturnType<typeof useCheckFolder>; failure: Failure; project: string; path: string; scope: CheckScopeFilter;
  folds: CatalogFolds; when?: string; top?: boolean; shown: boolean;
}) {
  const { t } = useTranslation("reader");
  const face = folderFace(read, failure);
  if (face === "failed") return <ReadFailure what={t("checkCatalog.unread")} error={failure.error} retry={failure.retry} />;
  if (face === "wait") return <RegionSkeleton shape="text" />;
  const { folders, checks } = read.data!;
  // Drawn for the conditions it was found for: a list kept while new words are read changes all at once when they arrive.
  const found = read.data!.text;
  const resultScope = read.data!.scope ?? scope;
  if (top && !folders.length && !checks.length) {
    const words = resultScope !== "all" ? "checkCatalog.noFilterMatch" : found ? "checkCatalog.noMatch" : "checkCatalog.empty";
    return <p className="m-0 text-sm text-soft">{t(words)}</p>;
  }
  // A match is found wherever it stands, so it is drawn at the top's depth with its folder said under it.
  const flat = !!found;
  return <ul className={cn("m-0 list-none p-0", top ? "border-b border-rule py-1" : "pb-1 pl-3")}>
    {checks.map(check => <CheckRow key={check.id} project={project} check={check} folds={folds} flat={flat} when={when} />)}
    {folders.map(folder => <FolderRow key={folder.path} project={project} folder={folder} scope={scope} folds={folds}
      flat={flat} top={top} parentShown={shown} />)}
  </ul>;
}

/** A folder is a heading over its rows, quieter than they are, its count beside its name and when it is needed under it. */
function FolderRow({ project, folder, scope, folds, flat, top, parentShown }: {
  project: string; folder: Listed["folders"][number]; scope: CheckScopeFilter; folds: CatalogFolds;
  flat: boolean; top: boolean; parentShown: boolean;
}) {
  const { t } = useTranslation("reader");
  const open = folds.folders.has(folder.path);
  const name = flat ? folder.path : folder.path.slice(folder.path.lastIndexOf("/") + 1);
  // A hidden open folder keeps its last visible scope: changing scope does not read it until its parent shows it again.
  const readScopeRef = useRef<CheckScopeFilter | null>(parentShown ? scope : null);
  if (parentShown) readScopeRef.current = scope;
  const readScope = readScopeRef.current;
  const read = useCheckFolder(project, folder.path, "", readScope ?? scope, open && readScope !== null);
  const failure = useReadFailure(read, readKey(readScope ?? scope));
  const face = folderFace(read, failure);
  const line = useReadLine(open && parentShown, face === "wait");
  return <li className={cn(top && "border-t border-rule first:border-t-0")} data-check-folder={folder.path}>
    <button type="button" aria-expanded={open} aria-busy={line.busy || undefined}
      onClick={() => folds.toggleFolder(folder.path)} className={CHECK_LINE}>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-2"><span className="min-w-0 truncate font-semibold">{name}</span>
          <span className="flex-none text-xs tabular-nums">{t("checkCatalog.count", { count: folder.count })}</span></span>
        <span className="text-xs break-words">{folder.when}</span></span>
      <span className="flex h-lh flex-none items-center">{line.mark}</span></button>
    <DisclosureBody open={line.shown} swap={face}>
      <FolderContents read={read} failure={failure} project={project} path={folder.path} scope={scope} folds={folds}
        when={folder.when} shown={line.shown} /></DisclosureBody>
  </li>;
}

function CheckRow({ project, check, folds, flat, when }: {
  project: string; check: Summary; folds: CatalogFolds; flat: boolean; when?: string;
}) {
  const { t } = useTranslation("reader");
  const projects = useProjects();
  const registration = checkRegistration(check.project, project, projects);
  const follows = followingGlobal(check.project, check.id, check.global);
  const open = checkOpen(folds.checks, check);
  const read = useCatalogCheck(project, check.id, open);
  const failure = useReadFailure(read);
  const face = checkFace(read, failure);
  const line = useReadLine(open, face === "wait");
  return <li data-check={check.id} data-check-global={check.global?.check}>
    <button type="button" aria-expanded={open} aria-busy={line.busy || undefined} onClick={() => folds.toggleCheck(check)} className={CHECK_LINE}>
      {/* The words take the line's width. An AI's own check leads its words with the mark, as a Task's own check does, so the
          mark stands at one place on every row; the number ends the line. */}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={cn("break-words text-ink", !line.shown && "line-clamp-2")}>{check.auto && <span className={WORDS_MARK}><AiAddedMark /></span>}{check.text}</span>
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          {flat && check.path && <span className="min-w-0 text-xs break-words wrap-anywhere">{check.path}</span>}
          <span data-check-registration className="min-w-0 text-xs break-words">{registrationWords(registration, t)}</span>
          {follows && <span data-check-follows className="min-w-0 text-xs break-words">{t("turns.checklist.follows", { check: follows })}</span>}
        </span></span>
      <span className="flex h-lh flex-none items-center"><span className="text-xs tabular-nums">{check.id}</span></span>
      <span className="flex h-lh flex-none items-center">{line.mark}</span></button>
    <DisclosureBody open={line.shown} swap={face}>
      <CheckDetail read={read} failure={failure} project={project} check={check} when={flat ? undefined : when} /></DisclosureBody>
  </li>;
}

/**
 * What a check asks, read when it is opened, named as a Task's checklist names the same parts: when it is needed (unless
 * its folder says the same), the pass condition, how it is checked (with this project's own way, for a check that follows
 * a global one), and where it comes from: the project above or the global check, and the tasks it came from. An AI's own
 * check says so last.
 */
function CheckDetail({ read, failure, project, check, when }: { read: ReturnType<typeof useCatalogCheck>; failure: Failure; project: string; check: Summary; when?: string }) {
  const { t } = useTranslation("reader");
  const projects = useProjects();
  const registration = checkRegistration(check.project, project, projects);
  const follows = followingGlobal(check.project, check.id, check.global);
  const face = checkFace(read, failure);
  if (face === "failed") return <ReadFailure what={t("checkCatalog.unread")} error={failure.error} retry={failure.retry} />;
  if (face === "wait") return <RegionSkeleton shape="text" />;
  const full = read.data!.check;
  // A task it came from is read in the reader's place, the list closing for it.
  const open = (task: string) => useViewStore.getState().openTask(task, { reader: true });
  return <div className={cn(CHECK_WELL, "bg-well")} data-check-detail>
    {full.when.trim() !== when?.trim() && <Part label={t("checkCatalog.when")}><p className="m-0 whitespace-pre-wrap wrap-anywhere text-ink">{full.when}</p></Part>}
    <Part label={t("turns.checklist.pass")}><p className="m-0 whitespace-pre-wrap wrap-anywhere text-ink">{full.pass}</p></Part>
    <Part label={t("turns.checklist.howLabel")}><p className="m-0 text-ink">{t(`turns.checklist.how.${full.how}`)}</p>
      {full.howText && <p className="m-0 whitespace-pre-wrap wrap-anywhere text-ink">{full.global ? t("checkCatalog.howHere", { how: full.howText }) : full.howText}</p>}
      {full.global && full.command && !full.howText && <p className="m-0 text-ink">{t("checkCatalog.howHereCommand")}</p>}
      {full.command && <code className="font-mono wrap-anywhere whitespace-pre-wrap text-ink">{full.command}</code>}</Part>
    <Part label={t("turns.checklist.sourceLabel")}>
      <p className="m-0 text-ink">{registrationWords(registration, t)}</p>
      {follows && <p className="m-0 text-ink">{t("turns.checklist.follows", { check: follows })}</p>}
      {/* On a phone each number is 44px to press, standing in the flow so wrapped lines keep apart; the list's own lines
          keep the room of one line of words above and below, as a row of checks does (CHECK_LINE). */}
      {full.sourceTasks.length > 0 && <p className="m-0 flex flex-wrap items-baseline gap-x-2 narrow:-my-[calc((--spacing(11)-1lh)/2)] narrow:gap-x-4"><span className="text-soft">{t("checkCatalog.sources")}</span>
        {full.sourceTasks.map(task => <button key={task} type="button" onClick={() => open(task)}
          className="-mx-1 inline-flex items-center rounded-sm px-1 tabular-nums text-ink underline underline-offset-2 hover:bg-hover narrow:min-h-11"><TaskId id={task} /></button>)}</p>}</Part>
    {full.auto && <AiAddedNote className="m-0 text-soft" />}
  </div>;
}
