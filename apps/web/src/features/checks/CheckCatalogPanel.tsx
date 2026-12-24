import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { z } from "zod";
import type { checkListResultSchema } from "@alpacawork/contract";
import { AiAddedMark, AiAddedNote } from "@/components/ui/ai-added-mark";
import { Button } from "@/components/ui/button";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { ProjectTile } from "@/components/ui/project-tile";
import { Seg } from "@/components/ui/tabs";
import { toolbarField } from "@/components/ui/input";
import { Icon } from "@/components/ui/icon";
import { ReadFailure, useReadFailure, useWaited } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TaskId } from "@/components/ui/task-id";
import { useTypingPause } from "@/components/ui/typing-pause";
import { useCatalogCheck, useCheckFolder, type CheckScopeFilter } from "@/data/checks";
import { ApiError } from "@/data/client";
import { Part } from "@/features/reader/turns/Checklist";
import { followingGlobal } from "./check-registration";
import { CheckRegistration } from "./CheckRegistration";
import { CheckVerification } from "./CheckVerification";
import { useProjects } from "@/data/queries";
import { useWidthBucket } from "@/lib/element-width";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { cn } from "@/lib/utils";
import type { CheckCatalogView } from "@/domain/viewer-target";
import { openItemChangeHistory } from "@/features/change-history/open";
import { useViewStore } from "@/state/view-store";
import { CHECK_LINE, CHECK_WELL } from "@/components/ui/check-look";

type Listed = z.output<typeof checkListResultSchema>;
type Summary = Listed["checks"][number];
/** What the list shows: open folders and check details by path and ID, and the one check whose row still takes focus. */
type CatalogState = {
  folders: ReadonlySet<string>;
  checks: ReadonlySet<string>;
  focusCheck: string | null;
  toggleFolder: (path: string) => void;
  toggleCheck: (check: Summary) => void;
  clearFocus: () => void;
};

/** A folder and its ancestors: opened on the way to a check's folder. */
const pathTree = (path: string | null | undefined) =>
  path ? path.split("/").map((_part, index, parts) => parts.slice(0, index + 1).join("/")) : [];
/** A folder opened with those it is in, each now the last opened of its depth. */
const opened = (all: ReadonlySet<string>, path: string | null | undefined) => {
  const tree = pathTree(path);
  return new Set([...[...all].filter(each => !tree.includes(each)), ...tree]);
};
const toggled = (all: ReadonlySet<string>, one: string) => {
  const next = new Set(all);
  if (!next.delete(one)) next.add(one);
  return next;
};
/** The read a failure belongs to: a failure is kept only while the same search and scope are asked for again. */
const readKey = (scope: CheckScopeFilter, text = "") => `${scope}\0${text}`;

/** The panel stands on the right column's text line unless its caller passes the pane it sits in. */
export function CheckCatalogPanel({ project: projectId, view = {}, onScopeChange, className }: {
  project: string; view?: CheckCatalogView; onScopeChange: (scope: CheckCatalogView["scope"]) => void; className?: string;
}) {
  const { t } = useTranslation("reader");
  const project = useProjects().find(({ id }) => id === projectId);
  const [words, setWords] = useState("");
  // The list searches once the typing rests; until the new matches are read, the last ones stay (useCheckFolder).
  const [text, setText] = useState("");
  const [openFolders, setOpenFolders] = useState(() => new Set(pathTree(view.path)));
  const [openChecks, setOpenChecks] = useState<Set<string>>(() => new Set());
  const [focus, setFocus] = useState<"pending" | { id: string } | null>(view.check ? "pending" : null);
  const target = useCatalogCheck(projectId, view.check ?? "", focus === "pending");
  const failure = useReadFailure(target);
  const destination = target.data?.replacement ?? target.data?.check;
  // Apply the destination once without remounting the list or moving focus after the user starts browsing.
  if (focus === "pending" && destination) {
    setOpenFolders(current => opened(current, destination.path));
    setOpenChecks(current => new Set([...current, destination.id]));
    setFocus({ id: destination.id });
  }
  const missing = failure.error instanceof ApiError && failure.error.code === "not_found";
  const focusCheck = focus && focus !== "pending" ? focus.id : null;
  const scope = view.scope ?? "all";
  const typing = useTypingPause(value => { setText(value.trim()); });
  const clearFocus = useCallback(() => setFocus(null), []);
  const toggleFolder = (path: string) => setOpenFolders(openFolders.has(path) ? toggled(openFolders, path) : opened(openFolders, path));
  const toggleCheck = ({ id, path }: Summary) => {
    // Its folders open with it, so it stays shown whichever width the panel turns to.
    if (!openChecks.has(id)) setOpenFolders(opened(openFolders, path));
    setOpenChecks(toggled(openChecks, id));
  };
  const panel = useRef<HTMLElement>(null);
  const railed = useWidthBucket(panel, width => width >= RAIL_ROOM, { ignoreZero: true });
  const state: CatalogState = { folders: openFolders, checks: openChecks, focusCheck, toggleFolder, toggleCheck, clearFocus };
  return <section ref={panel} aria-label={t("checkCatalog.title")} data-check-catalog
    className={cn("pane-side flex min-h-0 flex-1 flex-col", className)}>
    {focus === "pending" && failure.failed && <div className="px-pane pt-3">
      <ReadFailure error={failure.error} retry={missing ? undefined : failure.retry} />
    </div>}
    <div ref={measureScrollGutter} data-sheet-scroll data-check-catalog-scroll onFocusCapture={clearFocus} className="min-h-0 flex-1 overflow-auto pt-3 pb-6 scroll-gutter">
      <p className="m-0 flex items-center gap-1.5 text-sm text-muted">
        {project && <ProjectTile name={project.title} color={project.color} size={16} />}
        <span className="min-w-0 wrap-anywhere">{t("checkCatalog.scope", { project: project?.title ?? projectId })}</span>
      </p>
      <label className={cn(toolbarField, "mt-3 mb-2 flex items-center gap-2 px-3")}>
        <Icon name="search" className="size-4 flex-none text-soft" />
        <input type="search" name="check-search" value={words}
          onChange={event => { clearFocus(); setWords(event.target.value); typing.changed(event); }}
          onCompositionStart={typing.compositionStarted}
          onCompositionEnd={event => { typing.compositionEnded(); setWords(event.currentTarget.value); typing.settle(event.currentTarget.value); }}
          placeholder={t("checkCatalog.search")} aria-label={t("checkCatalog.search")} className="min-w-0 flex-1 bg-transparent text-base narrow:text-md" /></label>
      <Seg label={t("checkCatalog.registration")} value={scope} className="mb-2"
        items={[
          ["all", t("checkCatalog.scopeAll")],
          ["global", t("checkCatalog.scopeGlobal")],
          ["project", t("checkCatalog.scopeProject")],
        ]} onChange={next => { clearFocus(); onScopeChange(next === "all" ? undefined : next); }} />
      <div className="@container/checks"><CheckFolder project={projectId} scope={scope} state={state} path="" text={text} top rail={railed ? {
        // The top folder read is the last opened of those still open, and picking one leaves it the only one open: the
        // folders open are all that is kept, so a tight and a wide panel cannot disagree.
        path: [...openFolders].filter(each => !each.includes("/")).at(-1),
        pick: path => { clearFocus(); setOpenFolders(new Set([...openFolders].filter(each => each.includes("/")).concat(path))); },
      } : undefined} /></div>
    </div>
  </section>;
}

/**
 * One folder's contents: its checks, then the folders inside it; or, with `text`, the checks and folders that hold it.
 * Drawn as a Task's checklist draws its checks: the top a list between two rules, each folder a quiet heading over its
 * rows one step in.
 */
function CheckFolder({ project, path, text, scope, state, top, when, rail }: {
  project: string; path: string; text?: string; scope: CheckScopeFilter; state: CatalogState; top?: boolean; when?: string; rail?: Rail;
}) {
  const read = useCheckFolder(project, path, text, scope);
  return <FolderContents read={read} failure={useReadFailure(read, readKey(scope, text))}
    {...{ project, scope, state, top, when, rail }} shown />;
}

/** The width the folders' own column needs beside the checks. */
const RAIL_ROOM = 720;
/** The top folder read beside the folders' column, and picking another. */
type Rail = { path?: string; pick: (path: string) => void };

/** The top folders in a column of their own, and beside it the whole of the one picked: the first until one is. */
function FolderRail({ folders, rail, project, scope, state }: {
  folders: Listed["folders"]; rail: Rail; project: string; scope: CheckScopeFilter; state: CatalogState;
}) {
  const { t } = useTranslation("reader");
  const shown = folders.find(({ path }) => path === rail.path) ?? folders[0]!;
  return <div className="mt-2 grid grid-cols-[--spacing(56)_minmax(0,1fr)] items-start gap-x-8">
    <nav aria-label={t("checkCatalog.folders")} data-check-folders className="sticky top-0">
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">{folders.map(folder => <li key={folder.path}>
        <button type="button" data-check-folder-pick={folder.path} aria-current={folder === shown || undefined} onClick={() => rail.pick(folder.path)}
          className="hang focus-inset flex min-h-8 items-center gap-2 rounded-control py-1 text-left text-sm text-soft hover:bg-hover hover:text-ink active:bg-press aria-[current=true]:bg-tint aria-[current=true]:font-semibold aria-[current=true]:text-ink">
          <span className="min-w-0 flex-1 break-words">{folder.path}</span>
          <span className="flex-none text-xs font-normal tabular-nums">{folder.count}</span>
        </button></li>)}</ul>
    </nav>
    <section aria-label={shown.path} data-check-folder-shown={shown.path} className="@container/checks min-w-0">
      <p className="m-0 pt-1.5 pb-2 text-sm text-soft">{shown.when}</p>
      <CheckFolder key={shown.path} {...{ project, scope, state }} path={shown.path} when={shown.when} top />
    </section>
  </div>;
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

/**
 * A folder's contents, read by whoever holds its height: it moves to them rather than taking their height at once.
 * `when`: the folder's own, which a check that says the same does not repeat.
 */
function FolderContents({ read, failure, project, scope, state, when, top = false, rail, shown }: {
  read: ReturnType<typeof useCheckFolder>; failure: Failure; project: string; scope: CheckScopeFilter;
  state: CatalogState; when?: string; top?: boolean; rail?: Rail; shown: boolean;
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
  const railed = rail && !flat && folders.length > 0;
  const list = (!railed || checks.length > 0) && <ul className={cn("m-0 list-none p-0", top ? "border-b border-line py-1" : "pb-1 pl-3")}>
    {checks.map(check => <CheckRow key={check.id} project={project} check={check} state={state} flat={flat} when={when} shown={shown} />)}
    {!railed && folders.map(folder => <FolderRow key={folder.path} project={project} folder={folder} scope={scope} state={state}
      flat={flat} top={top} parentShown={shown} />)}
  </ul>;
  return <>{list}{railed && <FolderRail {...{ folders, rail, project, scope, state }} />}</>;
}

/** A folder is a heading over its rows, quieter than they are, its count beside its name and when it is needed under it. */
function FolderRow({ project, folder, scope, state, flat, top, parentShown }: {
  project: string; folder: Listed["folders"][number]; scope: CheckScopeFilter; state: CatalogState;
  flat: boolean; top: boolean; parentShown: boolean;
}) {
  const { t } = useTranslation("reader");
  const open = state.folders.has(folder.path);
  const name = flat ? folder.path : folder.path.slice(folder.path.lastIndexOf("/") + 1);
  const read = useCheckFolder(project, folder.path, "", scope, open && parentShown);
  const failure = useReadFailure(read, readKey(scope));
  const face = folderFace(read, failure);
  const line = useReadLine(open && parentShown, face === "wait");
  return <li className={cn(top && "border-t border-line first:border-t-0")} data-check-folder={folder.path}>
    <button type="button" aria-expanded={open} aria-busy={line.busy || undefined}
      onClick={() => state.toggleFolder(folder.path)} className={CHECK_LINE}>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-2"><span className="min-w-0 truncate font-semibold text-ink">{name}</span>
          <span className="flex-none text-xs tabular-nums">{t("checkCatalog.count", { count: folder.count })}</span></span>
        <span className="text-xs break-words">{folder.when}</span></span>
      <span className="flex h-lh flex-none items-center">{line.mark}</span></button>
    <DisclosureBody open={line.shown} swap={face}>
      <FolderContents read={read} failure={failure} project={project} scope={scope} state={state}
        when={folder.when} shown={line.shown} /></DisclosureBody>
  </li>;
}

function CheckRow({ project, check, state, flat, when, shown }: {
  project: string; check: Summary; state: CatalogState; flat: boolean; when?: string; shown: boolean;
}) {
  const { t } = useTranslation("reader");
  const follows = followingGlobal(check.project, check.id, check.global);
  const open = state.checks.has(check.id);
  const visible = open && shown;
  const read = useCatalogCheck(project, check.id, visible);
  const failure = useReadFailure(read);
  const face = checkFace(read, failure);
  const line = useReadLine(visible, face === "wait");
  const focusHere = visible && state.focusCheck === check.id;
  const row = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const at = row.current;
    if (!focusHere || !at) return;
    // Only the list's own scroll moves: scrolling into view would move the window, or a phone's sheet, under the list too.
    const box = at.closest("[data-check-catalog-scroll]");
    if (box) box.scrollTop += at.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight / 3;
    at.focus({ preventScroll: true });
    state.clearFocus();
  }, [focusHere, state.clearFocus]);
  return <li data-check={check.id}>
    <button ref={row} type="button" aria-expanded={open} aria-busy={line.busy || undefined}
      onClick={() => state.toggleCheck(check)} className={CHECK_LINE}>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 @md/checks:flex-row @md/checks:items-baseline @md/checks:gap-3">
        <span className={cn("break-words text-ink @md/checks:flex-1", !line.shown && "line-clamp-2")}>{check.text}</span>
        <span className="flex min-w-0 flex-col gap-0.5 text-xs @md/checks:max-w-2/5">
          <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
            {flat && check.path && <span className="min-w-0 wrap-anywhere">{check.path}</span>}
            <CheckRegistration owner={check.project} current={project} />
          </span>
          {follows && <span data-check-follows className="min-w-0 wrap-anywhere">
            {t("turns.checklist.follows", { check: follows })}
          </span>}
        </span></span>
      <span className="flex h-lh flex-none items-center gap-1.5">
        {check.auto && <AiAddedMark />}
        <span className="font-mono text-xs tabular-nums">{check.id}</span>
      </span>
      <span className="flex h-lh flex-none items-center">{line.mark}</span></button>
    <DisclosureBody open={line.shown} swap={face}>
      <div className="pb-2"><CheckDetail read={read} failure={failure} when={flat ? undefined : when} /></div></DisclosureBody>
  </li>;
}

/** The conditions, verification method and source tasks of an expanded check. */
function CheckDetail({ read, failure, when }: { read: ReturnType<typeof useCatalogCheck>; failure: Failure; when?: string }) {
  const { t } = useTranslation("reader");
  const face = checkFace(read, failure);
  if (face === "failed") return <ReadFailure what={t("checkCatalog.unread")} error={failure.error} retry={failure.retry} />;
  if (face === "wait") return <RegionSkeleton shape="text" />;
  const full = read.data!.check;
  // A task it came from is read in the reader's place, the list closing for it.
  const open = (task: string) => useViewStore.getState().openTask(task, { reader: true });
  return <div className={cn(CHECK_WELL, "bg-well")} data-check-detail>
    {full.when.trim() !== when?.trim() && <Part label={t("checkCatalog.when")}><p className="m-0 whitespace-pre-wrap wrap-anywhere text-ink">{full.when}</p></Part>}
    <Part label={t("turns.checklist.pass")}><p className="m-0 whitespace-pre-wrap wrap-anywhere text-ink">{full.pass}</p></Part>
    <Part label={t("turns.checklist.howLabel")}><CheckVerification check={full} t={t} /></Part>
    {full.sourceTasks.length > 0 && <Part label={t("checkCatalog.sources")}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 [--touch-room-x:--spacing(1)] [--touch-room-y:2px] narrow:gap-x-4 narrow:gap-y-6 narrow:[--touch-room-x:--spacing(2)] narrow:[--touch-room-y:--spacing(3)]">
        {full.sourceTasks.map(task => <Button key={task} type="button" variant="ref" onClick={() => open(task)}
          className="touch-target tabular-nums"><TaskId id={task} /></Button>)}
      </div>
    </Part>}
    {full.auto && <AiAddedNote className="m-0 text-soft" />}
    <div className="pt-2">
      <Button type="button" variant="quiet" size="note" data-check-change-history
        onClick={() => openItemChangeHistory({ kind: "check", target: full.id, project: full.project })}
        className="hang-start [--touch-room-y:--spacing(2)]">
        <Icon name="history" className="size-3.5" />
        <span>{t("changes:openItemHistory")}</span>
      </Button>
    </div>
  </div>;
}
