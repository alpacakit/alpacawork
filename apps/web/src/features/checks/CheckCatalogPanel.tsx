import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { z } from "zod";
import { foldSnippet, type checkListResultSchema } from "@alpacawork/contract";
import { originalTextIndex, textExcerpt } from "@alpacawork/core/text-excerpt";
import { AiAddedMark, AiAddedNote } from "@/components/ui/ai-added-mark";
import { Button } from "@/components/ui/button";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { ProjectTile } from "@/components/ui/project-tile";
import { Seg } from "@/components/ui/tabs";
import { SearchInput } from "@/components/ui/search-input";
import { Icon } from "@/components/ui/icon";
import { ReadFailure, TAB_WAIT_MS, useDimmed, useKeptWhileWaiting, useReadAppearance, useReadFailure, useTabWaited, useWaited } from "@/components/ui/loadable";
import { useOpeningState } from "@/components/ui/opened-place";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TaskId } from "@/components/ui/task-id";
import { pathTree, useCatalogCheck, useCatalogDrawable, useCheckFolder, type CheckScopeFilter } from "@/data/checks";
import { ApiError } from "@/data/client";
import { CheckFolderTag, Part } from "@/features/reader/turns/Checklist";
import { followingGlobal } from "./check-registration";
import { CheckRegistration } from "./CheckRegistration";
import { ChecksEmpty } from "./ChecksEmpty";
import { CheckVerification } from "./CheckVerification";
import { useProjects, useWorkspaceWritable } from "@/data/queries";
import { exampleInDraft } from "@/features/coordinator/editor/draft";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { scrollFoldBack, viewTop } from "@/lib/reading-scroll";
import { findScrollContainer } from "@/lib/motion";
import { panelBar } from "@/lib/panel-bar";
import { cn } from "@/lib/utils";
import type { CheckCatalogView } from "@/domain/viewer-target";
import { openChanges } from "@/features/inbox/state";
import { useViewStore } from "@/state/view-store";
import { CHECK_LINE } from "@/components/ui/check-look";
import { SettingList } from "@/components/settings/SettingList";
import { ITEM_LABEL } from "@/components/ui/summary-grid";

type Listed = z.output<typeof checkListResultSchema>;
type Summary = Listed["checks"][number];
/** What the list shows: open folders and check details by path and ID, and the one check whose row still takes focus. */
type CatalogState = {
  folders: ReadonlySet<string>;
  checks: ReadonlySet<string>;
  focusCheck: string | null;
  toggleFolder: (path: string) => void;
  toggleCheck: (id: string) => void;
  clearFocus: () => void;
};

/** The read a failure belongs to: a failure is kept only while the same project, scope and search are asked for again. */
const readKey = (project: string, scope: CheckScopeFilter, text = "") => `${project}\0${scope}\0${text}`;

/**
 * The panel stands on the right column's text line unless its caller passes the pane it sits in. With `inPage` it is part
 * of a page that scrolls and keeps its own side room (settings), so it adds neither, only how far a heading's ground hangs.
 * `picker` chooses the project where the page can: it names the project, and stands on the search's line.
 * Where the project has no check at all, an example takes the list's place; what was searched and opened waits behind it.
 */
export function CheckCatalogPanel({ project: projectId, view = {}, onScopeChange, className, inPage = false, picker }: {
  project: string; view?: CheckCatalogView; onScopeChange: (scope: CheckCatalogView["scope"]) => void; className?: string; inPage?: boolean; picker?: ReactNode;
}) {
  const { t } = useTranslation("reader");
  const project = useProjects().find(({ id }) => id === projectId);
  const all = useCheckFolder(projectId, "", "", "all");
  // While another project is read, what stood for the last one stands; one that could not be read is the list's to say.
  const none = useRef(false);
  if (all.data) none.current = !all.data.folders.length && !all.data.checks.length;
  else if (all.isError) none.current = false;
  const empty = none.current;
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
    setOpenFolders(current => new Set([...current, ...pathTree(destination.path)]));
    setOpenChecks(current => new Set([...current, destination.id]));
    setFocus({ id: destination.id });
  }
  const missing = failure.error instanceof ApiError && failure.error.code === "not_found";
  const focusCheck = focus && focus !== "pending" ? focus.id : null;
  const scope: CheckScopeFilter = view.scope ?? "all";
  // Opened at a check, the list is first drawn with it open at its place; browsing meanwhile takes the list as it is.
  const [opening, setOpening] = useState(focus !== null);
  const here = useCatalogDrawable(projectId, { check: opening ? focusCheck ?? view.check : undefined, folders: openFolders, checks: openChecks, scope, text });
  const drawable = !opening || here || focus === null;
  const waited = useTabWaited(!drawable);
  const arrived = useReadAppearance(drawable || waited).shown;
  // Let go only once the rows hold these reads themselves, so none is asked again.
  useEffect(() => { if (arrived) setOpening(false); }, [arrived]);
  // Another project or scope takes the list's place once, whole; until then the last one stands, dimmed when that takes time.
  const last = useKeptWhileWaiting(here && !empty ? { project: projectId, scope } : null, readKey(projectId, scope), each => readKey(each.project, each.scope),
    { drop: empty, wait: TAB_WAIT_MS });
  const on = last.busy && last.kept || { project: projectId, scope }, dim = useDimmed(last.busy && !last.waited);
  const clearFocus = useCallback(() => setFocus(null), []);
  const toggleFolder = useCallback((path: string) => setOpenFolders(current => {
    const next = new Set(current);
    if (next.has(path)) next.delete(path); else next.add(path);
    return next;
  }), []);
  const toggleCheck = useCallback((id: string) => setOpenChecks(current => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  }), []);
  const state = useMemo<CatalogState>(() => ({ folders: openFolders, checks: openChecks, focusCheck, toggleFolder, toggleCheck, clearFocus }),
    [openFolders, openChecks, focusCheck, toggleFolder, toggleCheck, clearFocus]);
  return <section aria-label={t("checkCatalog.title")} data-check-catalog
    className={cn(inPage ? "[--hang:--spacing(2)]" : "pane-side flex min-h-0 flex-1 flex-col", className)}>
    {focus === "pending" && failure.failed && <div ref={panelBar} data-panel-bar={inPage ? undefined : ""} className={inPage ? "pb-3" : "px-pane pt-3"}>
      <ReadFailure error={failure.error} retry={missing ? undefined : failure.retry} />
    </div>}
    <div onFocusCapture={clearFocus} {...!inPage && { ref: measureScrollGutter, "data-sheet-scroll": "", className: "min-h-0 flex-1 overflow-auto pt-(--page-top) pb-6 scroll-gutter [--page-top:--spacing(3)]" }}>
      {!picker && <p className="m-0 mb-3 flex items-center gap-1.5 text-sm text-muted">
        {project && <ProjectTile name={project.title} color={project.color} size={16} />}
        <span className="min-w-0 wrap-anywhere">{t("checkCatalog.scope", { project: project?.title ?? projectId })}</span>
      </p>}
      <div className={cn("flex flex-wrap items-center gap-2", empty ? "mb-4 empty:hidden" : "mb-2")}>
        {picker}
        {!empty && <SearchInput paused name="check-search" value={text} onSearch={setText} label={t("checkCatalog.search")} className="min-w-0 flex-1 basis-48" />}
      </div>
      {empty ? <ChecksEmpty /> : <><div className="mb-2 flex flex-wrap items-center gap-x-2">
        <span aria-hidden className="text-xs text-soft">{t("checkCatalog.registration")}</span>
        <Seg label={t("checkCatalog.registration")} value={scope}
          items={[
            ["all", t("checkCatalog.scopeAll")],
            ["global", t("checkCatalog.scopeGlobal")],
            ["project", t("checkCatalog.scopeProject")],
          ]} onChange={next => { clearFocus(); onScopeChange(next === "all" ? undefined : next); }} />
      </div>
      <div aria-busy={last.busy || undefined} className={dim}>
        {arrived ? <CheckFolder project={on.project} path="" text={text} scope={on.scope} state={state} top /> : <RegionSkeleton shape="text" />}
      </div></>}
    </div>
  </section>;
}

/** The sentence a match was found by, from near the words searched, where the check's own words, number or folder do not already show it. */
function foundIn(check: Summary, text: string) {
  const query = foldSnippet(text), holds = (words: string) => foldSnippet(words).includes(query);
  if ([check.text, check.id, check.path, check.global?.check ?? ""].some(holds)) return undefined;
  const sentence = [check.when, check.pass ?? ""].flatMap(words => words.split(/(?<=。)|(?<=[.!?])\s|\n/u)).find(holds)?.trim();
  return sentence && textExcerpt(sentence, originalTextIndex(sentence, foldSnippet(sentence).indexOf(query), foldSnippet));
}

/**
 * One folder's contents: its checks, then the folders inside it; or, with `text`, the checks and folders that hold it.
 * The top folders are headings on the pane's line; what each holds is a framed list of rows, as in settings, and a
 * folder inside a folder is a row of that list whose own rows are set in. The panel also watches these reads, so its own
 * renders stop here.
 */
const CheckFolder = memo(function CheckFolder({ project, path, text, scope, state, top }: {
  project: string; path: string; text?: string; scope: CheckScopeFilter; state: CatalogState; top?: boolean;
}) {
  const read = useCheckFolder(project, path, text, scope);
  return <FolderContents read={read} failure={useReadFailure(read, readKey(project, scope, text))}
    {...{ project, scope, state, top }} shown />;
});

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
function FolderContents({ read, failure, project, scope, state, when, top = false, shown }: {
  read: ReturnType<typeof useCheckFolder>; failure: Failure; project: string; scope: CheckScopeFilter;
  state: CatalogState; when?: string; top?: boolean; shown: boolean;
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
    // Nothing at all is the panel's to say (ChecksEmpty): here a search or a scope found nothing.
    return <p className="m-0 text-sm text-soft">{t(resultScope !== "all" ? "checkCatalog.noFilterMatch" : "checkCatalog.noMatch")}</p>;
  }
  // A match is found wherever it stands, so it is drawn at the top's depth with its folder said under it.
  const flat = !!found;
  const checkRows = checks.map(check => <CheckRow key={check.id} project={project} check={check} state={state} found={found} when={when} shown={shown} />);
  const folderRows = folders.map(folder => <FolderRow key={folder.path} project={project} folder={folder} scope={scope} state={state}
    flat={flat} heading={top} parentShown={shown} />);
  if (!top) return <SettingList as="ul">{checkRows}{folderRows}</SettingList>;
  return <div className="flex flex-col gap-2">
    {checks.length > 0 && <SettingList as="ul">{checkRows}</SettingList>}
    {folders.length > 0 && <ul className="row-lines m-0 list-none p-0">{folderRows}</ul>}
  </div>;
}

/** The heading that stays in sight over `rows`. */
const headingOf = (rows: Element) => rows.closest("[data-disclosure-body]")!.previousElementSibling!.getBoundingClientRect();
/** Closed from its heading kept in sight, a folder's rows go back under that heading, which stays where it was pressed. */
const backUnderHeading = (rows: HTMLElement) => scrollFoldBack(rows, findScrollContainer(rows), headingOf(rows).bottom);
/**
 * What the keyboard reaches going up comes out from under the heading, also where that stands once a phone's header
 * comes back over it. Read only then: a scroll margin of the heading's height would be written on the folder after each
 * drawing, and restyle all its rows.
 */
const outFromHeading = ({ target, currentTarget, relatedTarget }: FocusEvent<HTMLElement>) => {
  // From nowhere, the window only took its focus back: the list stays where it was read.
  if (!relatedTarget || !target.matches(":focus-visible")) return;
  const area = findScrollContainer(target), heading = headingOf(currentTarget);
  const foot = Math.max(heading.bottom, area ? viewTop(area) + heading.height : 0);
  scrollFoldBack(target, area, foot + 4);
};

/**
 * A folder, its count beside its name and when it is needed under it: a heading over its framed rows, or a row of its
 * parent's. An open heading stays in sight over its rows, so a long folder is known and closed from anywhere in it.
 */
function FolderRow({ project, folder, scope, state, flat, heading, parentShown }: {
  project: string; folder: Listed["folders"][number]; scope: CheckScopeFilter; state: CatalogState;
  flat: boolean; heading: boolean; parentShown: boolean;
}) {
  const { t } = useTranslation("reader");
  const open = state.folders.has(folder.path);
  const name = flat ? folder.path : folder.path.slice(folder.path.lastIndexOf("/") + 1);
  const read = useCheckFolder(project, folder.path, "", scope, open && parentShown);
  const failure = useReadFailure(read, readKey(project, scope));
  const face = folderFace(read, failure);
  const line = useReadLine(open && parentShown, face === "wait");
  // The line between two folders is drawn over the heading's own ground, which hides the rows that pass under it.
  return <li data-check-folder={folder.path} className={heading ? "before:z-2" : undefined}>
    <button type="button" aria-expanded={open} aria-busy={line.busy || undefined}
      onClick={() => state.toggleFolder(folder.path)} className={cn(CHECK_LINE, heading ? "hang row-lit stick-top z-1 bg-surface" : "row-press")}>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-2"><span className={cn("min-w-0 truncate font-semibold text-ink", heading && "text-read")}>{name}</span>
          <span className="flex-none text-xs tabular-nums">{t("checkCatalog.count", { count: folder.count })}</span></span>
        <span className="text-xs break-words">{folder.when}</span></span>
      <span className={cn("flex h-lh flex-none items-center", heading && "over-row-frame-end")}>{line.mark}</span></button>
    <DisclosureBody open={line.shown} swap={face} scrollBack={heading ? backUnderHeading : undefined}>
      <div className={heading ? "pt-1 pb-3" : "ms-3 pb-2"} onFocus={heading ? outFromHeading : undefined}>
        <FolderContents read={read} failure={failure} project={project} scope={scope} state={state}
          when={folder.when} shown={line.shown} />
      </div></DisclosureBody>
  </li>;
}

function CheckRow({ project, check, state, found, when, shown }: {
  project: string; check: Summary; state: CatalogState; found: string; when?: string; shown: boolean;
}) {
  const { t } = useTranslation("reader");
  const flat = !!found, match = flat ? foundIn(check, found) : undefined;
  const follows = followingGlobal(check.project, check.id, check.global);
  const open = state.checks.has(check.id);
  const visible = open && shown;
  const read = useCatalogCheck(project, check.id, visible);
  const failure = useReadFailure(read);
  const face = checkFace(read, failure);
  const line = useReadLine(visible, face === "wait");
  const focusHere = visible && state.focusCheck === check.id;
  const row = useRef<HTMLButtonElement>(null);
  const onScreen = useOpeningState() === "shown";
  useLayoutEffect(() => {
    const at = row.current;
    if (!focusHere || !onScreen || !at) return;
    // Before it is painted, so the list never shows another place first; but once the whole drawing is laid out, as a
    // folder unfolding in it takes its height only after its rows are in, and until then the list cannot scroll that far.
    queueMicrotask(() => {
      // Only the list's own scroll moves: scrolling into view would move the window, or a phone's sheet, under the list too.
      const box = at.closest("[data-sheet-scroll]");
      if (box) box.scrollTop += at.getBoundingClientRect().top - viewTop(box) - box.clientHeight / 3;
      at.focus({ preventScroll: true });
      state.clearFocus();
    });
  }, [focusHere, onScreen, state.clearFocus]);
  return <li data-check={check.id}>
    <button ref={row} type="button" aria-expanded={open} aria-busy={line.busy || undefined}
      onClick={() => state.toggleCheck(check.id)} className={cn(CHECK_LINE, "row-press")}>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="wrap-anywhere text-ink">{check.text}</span>
        {match && <span data-check-match className="line-clamp-3 min-w-0 wrap-anywhere text-xs">{match}</span>}
        {flat && <span className="flex min-w-0 text-xs"><CheckFolderTag path={check.path} /></span>}
        {follows && <span data-check-follows className="min-w-0 wrap-anywhere text-xs">
          {t("turns.checklist.follows", { check: follows })}
        </span>}
      </span>
      <span className="flex h-lh flex-none items-center gap-1.5">
        {check.project !== project && <CheckRegistration owner={check.project} current={project} mark className="flex-none text-soft" />}
        {check.auto && <AiAddedMark />}
        <span className="min-w-[4ch] text-end font-mono text-xs tabular-nums">{check.id}</span>
      </span>
      <span className="flex h-lh flex-none items-center">{line.mark}</span></button>
    <DisclosureBody open={line.shown} swap={face}>
      <div className="row-inset pt-1 pb-3"><CheckDetail read={read} failure={failure} project={project} when={flat ? undefined : when} /></div>
    </DisclosureBody>
  </li>;
}

/** The conditions, verification method, registration and source tasks of an expanded check, seen from `project`. */
function CheckDetail({ read, failure, project, when }: { read: ReturnType<typeof useCatalogCheck>; failure: Failure; project: string; when?: string }) {
  const { t } = useTranslation("reader");
  const projects = useProjects(), writable = useWorkspaceWritable();
  const face = checkFace(read, failure);
  if (face === "failed") return <ReadFailure what={t("checkCatalog.unread")} error={failure.error} retry={failure.retry} />;
  if (face === "wait") return <RegionSkeleton shape="text" />;
  const full = read.data!.check;
  const projectName = projects.find(({ id }) => id === project)?.title ?? project;
  // A task it came from is read in the reader's place, the list closing for it.
  const open = (task: string) => useViewStore.getState().openTask(task, { reader: true });
  return <div className="flex flex-col gap-3 text-sm" data-check-detail>
    {full.when.trim() !== when?.trim() && <Part label={<span className={ITEM_LABEL}>{t("checkCatalog.when")}</span>}><p className="m-0 whitespace-pre-wrap wrap-anywhere text-ink">{full.when}</p></Part>}
    <Part label={<span className={ITEM_LABEL}>{t("turns.checklist.pass")}</span>}><p className="m-0 whitespace-pre-wrap wrap-anywhere text-ink">{full.pass}</p></Part>
    <Part label={<span className={ITEM_LABEL}>{t("turns.checklist.howLabel")}</span>}><CheckVerification check={full} t={t} /></Part>
    <Part label={<span className={ITEM_LABEL}>{t("checkCatalog.registration")}</span>}><CheckRegistration owner={full.project} current={project} className="text-ink" /></Part>
    {full.sourceTasks.length > 0 && <Part label={<span className={ITEM_LABEL}>{t("checkCatalog.sources")}</span>}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 [--touch-room-x:--spacing(1)] [--touch-room-y:2px] narrow:gap-x-4 narrow:gap-y-6 narrow:[--touch-room-x:--spacing(2)] narrow:[--touch-room-y:--spacing(3)]">
        {full.sourceTasks.map(task => <Button key={task} type="button" variant="ref" onClick={() => open(task)}
          className="touch-target tabular-nums"><TaskId id={task} /></Button>)}
      </div>
    </Part>}
    {full.auto && <AiAddedNote className="m-0 text-soft" />}
    <div className="flex flex-wrap items-center gap-x-4">
      {writable && <Button type="button" variant="quiet" size="note" data-check-ask-change
        onClick={() => exampleInDraft(t("checkCatalog.askWords", { check: full.id, text: full.text, project: projectName }))}
        className="hang-start [--touch-room-y:--spacing(2)]">
        <Icon name="edit" className="size-3.5" />
        <span>{t("checkCatalog.ask")}</span>
      </Button>}
      <Button type="button" variant="quiet" size="note" data-check-change-history
        onClick={() => openChanges({ kind: "check", target: full.id })}
        className="hang-start [--touch-room-y:--spacing(2)]">
        <Icon name="changeHistory" className="size-3.5" />
        <span>{t("changes:openItemHistory")}</span>
      </Button>
    </div>
  </div>;
}
