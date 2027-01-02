import { captureDesk, changeDesk, deskSourceSlot, flashDeskChange, showDesk, showSettingsLeft } from "@/features/inbox/desk-tabs";
import { readBeside } from "@/features/inbox/beside-tab";
import { tabFromView, type PressedAt } from "@/features/inbox/tab-kinds";
import { readQuery, taskReadState } from '@/data/read-model';
import { isMarkdownMediumId } from "@/domain/markdown";
import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { taskIdSchema } from "@alpacawork/contract";
import { viewerTarget, type ViewerTarget } from "@/domain/viewer-target";
import { heldTaskFiles, readerTask, taskDetail, taskIndex, useReadState, useReaderTask, useTask, useWorkspaceInfo } from "@/data/queries";
import { useWorkspaceStore } from "@/data/workspace-store";
import { queryClient } from "@/data/query-client";
import { ApiError } from "@/data/client";
import { readState, resources, shelvedReadDetail } from "@/data/resources";
import type { TaskDetail, WorkspaceInfo } from "@/data/types";
import { homeTaskSection, taskAtAddress, withinProject, type TaskIndex } from "@/domain/tasks";
import { isHandedOver } from "@/domain/handed-over";
import { useConversation } from "@/features/coordinator/coordinator";
import { openMessages } from "@/features/coordinator/handed-home";
import { fileShelves, folderSheet, isFolderPath, isMedia, pathExists, sheetOfFile } from "@/domain/task-files";
import { faceOf, fileOpeningInReader, isNarrow, keptSummary, leaveSettingsFace, openingPane, readerOn, storedReaderAddress, screenNavigation, nextStand, subscribeNarrow, TASK_LISTS, useViewStore, type Navigation, type ReaderPane } from "./view-store";
import { currentEntry, isStep, isTurnSequenceNavigation, stepEntry, writeStep } from "./history-step";
import { carryReaderPosition, noteReaderPlace, readerHistoryPosition, takeFollowedReference, whileShowingEntry } from "./reader-position";
import { unfoldLinkedFolder } from "./files-fold";
import { namesPlace, rememberNavigation, resumeLanding, type Resume } from "./resume";
import { addressesIn, setUrlValue, urlValue } from "./screen-settings";
import { useHistoryEvent } from "./history-event";
import { cameToStep, showApp } from "@/features/course/course-state";
import { openSettingsAddress, settingsAddress, settingsAt } from "./dialog-store";
import { attachScreen, navigate, onPersonMove, replaceStep, stepBefore, showScreen, traverse, type DeskIntent, type Write } from "@/lib/history";
import { AUTOMATIONS_KEYS, automationsValues, OPEN_AUTOMATION_KEYS, openAutomationValues, readAutomations, readOpenAutomation } from "@/features/automations/place";
import { ANALYSIS_KEYS, analysisValues, readAnalysis } from "@/features/analysis/place";
import { CHANGE_HISTORY_KEYS, changeHistoryValues, readChangeHistory } from "@/features/change-history/place";

const TASK_LIST_KEY = "tasks";
/** A place the URL names shows as the screen is arrived at by it, over the page of How to use left open; a reload keeps that page. */
function arriveAtUrl() {
  const [arrival] = performance.getEntriesByType?.("navigation") ?? [];
  if ((arrival as PerformanceNavigationTiming | undefined)?.type === "navigate" && namesPlace(new URL(location.href))) showApp();
}

/** The same screen showing another URL of it (a link pressed), for the intent applying it to write as its step. */
let showAt: ((url: URL, whole?: boolean) => void) | null = null;

/** Looks the URL's waited-for task up again, after the lookup failed (the reader's retry). */
export const lookUpAgain = () => navigate(showScreen);

/** A link to another state of this screen (`/?q=…`) opens in it as one history step, without loading the page again. */
export function openScreenLink(href: string, { whole, fromSlot }: LinkOpening = {}) {
  // Where it goes is fixed when it is pressed, whatever is shown when it applies. The screen shows it, and the one
  // decision of a step (`change`) writes it, as any other move: inside the reader it keeps what Back comes back to.
  const url = new URL(href, location.href);
  // The agent view (`?agent=1`) belongs to this visit: following an internal screen link must not begin marking news read.
  const visit = new URL(location.href);
  const { analysis, automations, changes, beside } = useViewStore.getState();
  if (url.searchParams.has("task") && !url.searchParams.has("face")) {
    const face = automations ? automationsValues(automations) : changes ? changeHistoryValues(changes)
      : analysis && !isNarrow() ? analysisValues(analysis) : [];
    for (const [key, value] of face) url.searchParams.set(key, value);
    if (face.length && beside) setUrlValue("beside", beside, url);
  }
  if (visit.searchParams.has("agent")) url.searchParams.set("agent", visit.searchParams.get("agent")!);
  unfoldLinkedFolder(url.searchParams.get("task"), url.searchParams.get("path"));
  leaveSettingsFace(() => navigate(() => showAt?.(url, whole), { write: "step", fromSlot }));
}

/** Decode the tab a link names; omission leaves the opening to choose its pane. */
function linkedPane(value: string | null): ReaderPane | undefined {
  if (value === null) return undefined;
  return value === "files" || value === "about" || value === "stats" ? value : "task";
}

function validPath(value: string | null, task: string | null, pane: ReaderPane, detail: TaskDetail | undefined): string | null {
  if (value === null || !task || pane !== "files") return null;
  // A folder is also there when its sheet lists files: work/ lists the work files outside it too.
  return !detail || pathExists(value, detail.files.map(file => file.name))
    || isFolderPath(value) && folderSheet(fileShelves(detail), value).files.length > 0 ? value : null;
}

/**
 * The Files tab's folder as a file of its task opens over it: the folder named while its sheet lists the file, else the
 * one whose sheet does (sheetOfFile), so that every way a file is opened (a row, a link in the task's words, a shared or
 * an old URL) shows it over the list holding it. Only an opening moves the folder: a folder chosen while a file stays
 * open in the viewer beside it is kept (a picture's slider covers the sheet, so its folder is always the one holding it).
 */
function filesPlace(path: string | null, file: string | null, detail: TaskDetail | undefined): string | null {
  if (!detail || !file || !detail.files.some(each => each.name === file)) return path;
  const shelves = fileShelves(detail);
  if (folderSheet(shelves, path ?? "").files.some(each => each.name === file)) return path;
  return sheetOfFile(shelves, file) || null;
}
/** The file of `task` open over its Files tab: its picture, or the file of its folder read in the viewer. */
function openFile(task: string | null, image: string | null, view: string | null): string | null {
  if (image) return image;
  const target = view ? viewerTarget(view) : null;
  return target?.kind === "file" && target.where === "task" && target.owner === task ? target.path : null;
}

function validImage(value: string | null, pane: ReaderPane, path: string | null, detail: TaskDetail | undefined): string | null {
  if (!value || value.length > 512) return null;
  if (pane === "files") {
    if (!isMedia(value) || path && !isFolderPath(path)) return null;
    // A picture the sheet of the path shows: its slide is there.
    if (detail && !folderSheet(fileShelves(detail), path ?? "").files.some(file => file.name === value)) return null;
    return value;
  }
  if (pane !== "task") return null;
  return isMarkdownMediumId(value) ? value : null;
}

/** Resources that open over History, some only for the task they name. */
function usesTaskPane(target: ViewerTarget | null, task: string | null): boolean {
  if (!target || !task) return false;
  if (target.kind === "checklist" || target.kind === "turns" || target.kind === "changes" || target.kind === "automations" || target.kind === "automation-calendar") return target.task === task;
  return target.kind === "deliverable" || target.kind === "deliverable-diff" || target.kind === "deliverable-html" || target.kind === "automation" || target.kind === "check-catalog" || target.kind === "change-history" || target.kind === "change-list" || target.kind === "change" || target.kind === "automation-list";
}

/** The phone panel accepts any resource it can place. */
function validView(value: string | null, task: string | null, pane: ReaderPane): string | null {
  const target = value && value.length <= 4096 ? viewerTarget(value) : null;
  if (!target) return null;
  if (isNarrow()) return tabFromView(task ?? undefined, pane, value, undefined, "phone") ? value : null;
  if (target.kind === "file") return value;
  return pane === "task" && usesTaskPane(target, task) ? value : null;
}

/** A report row's key (`log:T1:L2`, `request:Q1`, …) as the column draws it; one it does not have opens nothing. */
function validEvent(value: string | null): string | null {
  return value && value.length <= 512 ? value : null;
}

function linkedReaderPlace(url: URL) {
  return {
    pane: linkedPane(urlValue("tab", url)),
    event: validEvent(urlValue("event", url)),
    image: urlValue("image", url),
    view: urlValue("view", url),
  };
}

export type LinkOpening = { whole?: boolean; fromSlot?: PressedAt | null };
export type FollowLink = (id: string, href?: string, options?: LinkOpening) => void;

/** Follow a task reference in the reader layout chosen by its opener. A named place uses the screen URL. */
export const openTaskLink: FollowLink = (id, href, options) => {
  if (href && Object.values(linkedReaderPlace(new URL(href))).some(value => value != null)) openScreenLink(href, options);
  else useViewStore.getState().openTask(id, { reader: true, whole: options?.whole });
};

/**
 * Whether a task a URL names that the index does not hold may still be found: the address is a Task ID (`T14`; an
 * address of any other form, an old link's included, names no task) the server has not said it does not know.
 */
const awaitable = (address: string, missing: ReadonlySet<string>) => taskIdSchema.safeParse(address).success && !missing.has(address);

/** The projects the index lists: with its tasks, they tell which project holds a task (`withinProject`). */
type Projects = WorkspaceInfo["projects"];

/**
 * The project in view and what the screen opens in it (a task) are kept one here, for a URL
 * read (`readNavigation`) and for an intent (`fitProject`) alike: a task opened outside the project in view
 * widens the list to every project, wherever it was opened from (a URL, a link, a notice, a row); a project chosen
 * closes what is outside it.
 */
const outside = (id: string | null, project: string | null, index: TaskIndex, projects: Projects, root: string) =>
  id !== null && !withinProject(index.byId.has(id) ? id
    : readerTask(queryClient, root, id)?.projectId ?? id,
    project, { byId: index.byId, projects });

/** Keeps what an intent left the screen showing one with the project in view (`before`: the screen as it found it). */
function fitProject(before: { project: string | null; selected: string | null }, index: TaskIndex, projects: Projects, root: string) {
  const view = useViewStore.getState();
  const out = (id: string | null) => outside(id, view.project, index, projects, root);
  if (view.project !== before.project) {
    if (out(view.selected)) view.closeDetail();
  } else if (out(view.selected === before.selected ? null : view.selected))
    useViewStore.setState({ project: null });
}

function listForOpenedTask(id: string | null, home: WorkspaceInfo["home"], index: TaskIndex, root: string) {
  if (!id) return;
  const row = home.find(row => row.taskId === id);
  const task = readerTask(queryClient, root, id) ?? index.byId.get(id);
  // Where the list shows it: work a message is handing over already stands in progress (withHandedOver).
  const handed = row && isHandedOver(row, index.byId.get(id), openMessages(useConversation.getState().conversation));
  const section = handed ? "doing" : homeTaskSection(row?.section, task?.state);
  if (section) return section === "review" || section === "doing" ? "inbox" : "other";
}

/**
 * The URL can be repaired only from a file list qualified for projection. Restored files can be shown while the
 * live index is confirmed, but an empty restored list cannot invalidate a link.
 */
function detailOf(task: string | null, row: Parameters<typeof taskDetail>[0] | undefined, root: string): TaskDetail | undefined {
  const view = task && row ? taskReadState(queryClient, root, task).view : undefined;
  const qualified = !!task && readState(queryClient, resources.taskFiles(root, task).queryKey).assessment.project;
  return view && qualified ? taskDetail(row!, view, heldTaskFiles(queryClient, root, task!)) : undefined;
}

/**
 * `index` holds every project's tasks and `projects` the projects it lists; `missing` the addresses the server says
 * name no task. A Task ID neither in the index nor missing is waited for.
 */
export function readNavigation(url: URL, index: TaskIndex, root: string, projects: Projects, missing: ReadonlySet<string>,
  { turnSequence = isTurnSequenceNavigation(), from }: { turnSequence?: boolean; from?: Navigation } = {}): Navigation {
  // A task the URL names beside another face is the reader over it.
  const automations = readAutomations(url.searchParams), analysis = readAnalysis(url.searchParams), changes = readChangeHistory(url.searchParams);
  const requestedTask = urlValue("task", url);
  const row = requestedTask ? taskAtAddress(requestedTask, index) ?? readerTask(queryClient, root, requestedTask) : undefined;
  const refusal = requestedTask ? readQuery(queryClient, ['task', root, requestedTask])?.state.error : undefined;
  const task = row?.id ?? (refusal instanceof ApiError && refusal.code === 'forbidden' ? requestedTask : null);
  const taskAddress = requestedTask && !task && awaitable(requestedTask, missing) ? requestedTask : null;
  // The project in view is one the index lists, holding what the URL opens.
  const requestedProject = urlValue("project", url);
  const project = requestedProject && (projects.some(({ id }) => id === requestedProject)
    ? !outside(task, requestedProject, index, projects, root)
    : awaitable(requestedProject, missing)) ? requestedProject : null;
  const detail = detailOf(task, row, root);
  // What the reader shows of a task waited for is kept as the URL says it, and checked once the task is known.
  const shown = task ?? taskAddress;
  const target = linkedReaderPlace(url);
  const addressedView = target.view ? viewerTarget(target.view) : null;
  const faceDesk = !isNarrow() && faceOf({ automations, analysis, changes }) !== "use";
  const pane = shown ? openingPane({ task: shown, ...target,
    pane: target.pane ?? (usesTaskPane(addressedView, shown) ? "task" : undefined),
  }, from ? { task: readerOn(from), pane: from.pane } : undefined) : "task";
  // The Files tab's path names a folder; a file named there (a link written before files opened in the viewer) opens as
  // a file opens now (fileOpening), and the URL is written so.
  const named = urlValue("path", url);
  const opening = shown && pane === "files" && named !== null ? fileOpeningInReader(shown, named) : null;
  const media = shown && pane === "files" && target.image && isMedia(target.image) ? fileOpeningInReader(shown, target.image) : null;
  const image = media?.view ? null : target.image ?? opening?.image ?? null;
  const view = shown ? target.view ?? media?.view ?? opening?.view ?? null : null;
  const folder = opening ? opening.path : named;
  // A URL opens the file its path names (fileOpening), and a picture; a file read beside a folder the URL names stays so.
  const opened = (opening && openFile(task, opening.image, opening.view)) || image;
  const path = validPath(pane === "files" ? filesPlace(folder, opened, detail) : folder, shown, pane, detail);
  const summary = !!shown && (urlValue("summary", url) === "1"
    || (!faceDesk && keptSummary(from?.summary, { event: target.event, history: target.pane === "task" && !view })));
  return { project, task, taskAddress, pane, path, summary,
    list: TASK_LISTS.find(list => list === urlValue(TASK_LIST_KEY, url)) ?? "inbox",
    image: shown ? validImage(image, pane, path, detail) : null,
    view: validView(view, shown, pane),
    event: shown && pane === "task" ? target.event : null,
    query: urlValue("q", url) ?? "", turnSequence, automations, automation: shown ? null : readOpenAutomation(url.searchParams), analysis, changes,
    beside: faceOf({ automations, analysis, changes }) === "use" ? null : readBeside(url.searchParams),
    settings: settingsAddress(settingsAt(urlValue("settings", url))) };
}

/**
 * A move that opened a file over the Files tab (one not open before it) shows it over the list holding it (filesPlace),
 * as a URL naming it does; a move that keeps the open file (a chip, another folder) keeps the folder it chose.
 */
function settleFilesPlace(was: Navigation, index: TaskIndex, root: string) {
  const shown = screenNavigation();
  if (!shown.task || shown.pane !== "files") return;
  const opened = openFile(shown.task, shown.image, shown.view);
  if (!opened || was.task === shown.task && openFile(was.task, was.image, was.view) === opened) return;
  const detail = detailOf(shown.task, taskAtAddress(shown.task, index) ?? readerTask(queryClient, root, shown.task), root);
  const place = filesPlace(shown.path, opened, detail);
  if ((place ?? "") !== (shown.path ?? "")) useViewStore.setState({ filePath: { taskId: shown.task, path: place ?? "" } });
}

export function writeNavigation(url: URL, navigation: Navigation): URL {
  // The navigation's keys are written afresh in one order, so one navigation has one URL whatever URL it came from
  // (the repair below compares them).
  // A task and the project are named by their Task IDs.
  for (const key of ["project", "task", "tab", "summary", "path", "q", TASK_LIST_KEY, "image", "view", "event", ...AUTOMATIONS_KEYS, ...OPEN_AUTOMATION_KEYS, ...ANALYSIS_KEYS, ...CHANGE_HISTORY_KEYS, "beside", "settings"] as const) setUrlValue(key, null, url);
  const task = readerOn(navigation);
  if (navigation.project) setUrlValue("project", navigation.project, url);
  if (task) setUrlValue("task", task, url);
  if (task && navigation.pane !== "task") setUrlValue("tab", navigation.pane, url);
  if (task && navigation.summary) setUrlValue("summary", "1", url);
  if (task && navigation.path) setUrlValue("path", navigation.path, url);
  if (navigation.query) setUrlValue("q", navigation.query, url);
  if (navigation.list !== "inbox") setUrlValue(TASK_LIST_KEY, navigation.list, url);
  if (navigation.beside) setUrlValue("beside", navigation.beside, url);
  if (navigation.settings) setUrlValue("settings", navigation.settings, url);
  if (task && navigation.image) setUrlValue("image", navigation.image, url);
  if (task && navigation.view) setUrlValue("view", navigation.view, url);
  if (task && navigation.pane === "task" && navigation.event) setUrlValue("event", navigation.event, url);
  for (const [key, value] of [...automationsValues(navigation.automations), ...analysisValues(navigation.analysis),
    ...changeHistoryValues(navigation.changes), ...task ? [] : openAutomationValues(navigation.automation)]) setUrlValue(key, value, url);
  return url;
}

/** Reads every project's tasks on demand from the workspace store: a URL may name a task of any project. */
export function useUrlBootstrap() {
  useEffect(arriveAtUrl, []);
  const store = useWorkspaceStore();
  const root = useWorkspaceInfo((info) => info.root);
  const projects = useWorkspaceInfo((info) => info.projects);
  const current = useRef({ root, projects });
  current.current = { root, projects };
  const currentIndex = () => {
    const state = store.getState();
    return taskIndex(state.tasks, state.info.counts.children);
  };
  /** Shows the URL again once the data it is read with has changed: only when the screen does not show it as it is. */
  const refresh = useRef<() => void>(() => {});
  /** What the URL already names becoming known is no move of the person's: Back passes over nothing it wrote. */
  const settle = () => navigate(refresh.current, { write: "over" });
  useEffect(() => {
    let live = true;
    /** The landing's wait for its saved destination, while it lasts. */
    let resume: Resume | null = null;
    /** The address of a link being shown (`showAt`), for its intent's step (consumed by `change`). */
    let linkTarget: URL | null = null;
    const pending = new Set<string>();
    /** Addresses the server says name no task: the URL is applied without them. */
    const missing = new Set<string>();
    /** The tasks a URL names that are neither in the index yet nor known to be missing: all are looked up at once. */
    const unresolved = (url: URL, index: TaskIndex) => addressesIn(url).filter((address) => !taskAtAddress(address, index)
      && !(urlValue('task', url) === address && readerTask(queryClient, current.current.root, address))
      && !shelvedReadDetail(queryClient.getQueryState(resources.taskView(current.current.root, address).queryKey)?.error)
      && awaitable(address, missing));
    /**
     * Shows `url` as it is, whatever of it is known yet, and says what it shows: the browser's entry as it stands, or
     * (`fresh`) a new place a link names, opened as any other (no walk through the questions carried over). A task it
     * names that is still being looked up is shown as waited for (`readNavigation`), never by what the screen showed
     * before. Each such address is looked up once at a time; when the answer comes the URL is read again (`refresh`): a
     * task found is shown, one the server does not know is left out, and a failure leaves it waited for until it is
     * asked again (`lookUpAgain`).
     */
    const showNavigation = (url: URL, { fresh = false, whole }: { fresh?: boolean; whole?: boolean } = {}): Navigation => {
      const { root, projects } = current.current;
      const index = currentIndex();
      for (const address of unresolved(url, index).filter((address) => !pending.has(address))) {
        pending.add(address);
        void queryClient.fetchQuery(resources.taskView(root, address)).then(() => {
          pending.delete(address);
          // The page row enters the workspace index on the query notification.
          if (live) settle();
        }).catch((error: unknown) => {
          pending.delete(address);
          if (shelvedReadDetail(error) || !(error instanceof ApiError && error.code === "not_found")) return;
          missing.add(address);
          if (live) settle();
        });
      }
      const navigation = readNavigation(url, index, root, projects, missing, fresh
        ? { turnSequence: false, from: screenNavigation() } : undefined);
      if (!fresh && !currentEntry() && !url.searchParams.has(TASK_LIST_KEY) && !navigation.analysis && !navigation.automations && !navigation.changes) {
        navigation.list = listForOpenedTask(navigation.task, store.getState().info.home, index, root) ?? navigation.list;
      }
      // What a person did before the first index came (the screen not up yet) takes precedence over the URL.
      const search = useViewStore.getState();
      if (!search.navigationReady && search.queryEditedBeforeNavigation) navigation.query = search.query;
      if (!search.navigationReady) navigation.settings = openSettingsAddress() ?? navigation.settings;
      whileShowingEntry(() => useViewStore.getState().applyNavigation(navigation, fresh ? nextStand(search, readerOn(navigation) ?? navigation.automation?.id ?? null, whole) : currentEntry()?.sheet));
      // A link to a row jumps to it as a time mark does; Back to a reference instead returns to where the reader left.
      if (navigation.task && navigation.event && !readerHistoryPosition(navigation.task)) useHistoryEvent.getState().pick(navigation.task, navigation.event);
      return navigation;
    };
    const applyUrl = () => {
      const { root } = current.current;
      const url = new URL(location.href);
      const navigation = showNavigation(url);
      const canonical = writeNavigation(new URL(url), navigation);
      const prior = currentEntry();
      showDesk(navigation, prior?.desk);
      const desk = captureDesk(navigation) ?? (prior?.desk?.task === readerOn(navigation) ? prior?.desk : undefined);
      if (canonical.href !== url.href || !prior || !prior.desk && desk) {
        writeStep(false, stepEntry({ desk, readerPosition: prior?.readerPosition, turnSequence: prior?.turnSequence, sheet: useViewStore.getState().reader.sheet }), canonical);
      }
      rememberNavigation(root, canonical, !!navigation.taskAddress);
    };
    /** Where the browser is, shown: Back, Forward, the page's own move there, a link to a state of the screen. */
    const show = (source?: "history") => {
      const before = source === "history" ? captureDesk(screenNavigation()) : undefined;
      resume?.cancel();
      // A browser history step is a new navigation. A search edit made while
      // the previous entry was unresolved belongs to that entry alone.
      useViewStore.setState({ queryEditedBeforeNavigation: false, searchOpen: false });
      applyUrl();
      if (source === "history") flashDeskChange(before, captureDesk(screenNavigation()));
      cameToStep();
    };
    /**
     * Writes what an intent left the screen showing into the URL, as a step of its own or over the current one
     * (`isStep`).
     */
    const change = (run: () => void, write?: Write, deskIntent?: DeskIntent) => {
      const view = useViewStore.getState();
      const before = { project: view.project, selected: view.selected };
      // A move that leaves the settings hides them before it is given: until it is written, the URL still names them.
      const beforeScreen = { ...screenNavigation(), settings: settingsAddress(settingsAt(urlValue("settings", new URL(location.href)))) };
      const beforeDesk = captureDesk(beforeScreen);
      run();
      showSettingsLeft();
      // A link pressed: its own address is what its step is written from (its settings, what else it names).
      const base = linkTarget;
      linkTarget = null;
      // A reference followed belongs to this intent's step alone, whether it takes one or not.
      const followed = takeFollowedReference();
      if (!live) return;
      const { root, projects } = current.current;
      const index = currentIndex();
      fitProject(before, index, projects, root);
      const beforeUrl = new URL(location.href);
      const was = readNavigation(beforeUrl, index, root, projects, missing);
      settleFilesPlace(was, index, root);
      const after = screenNavigation();
      // The list goes to where the task opened is listed. Under a phone's sheet it stays as the person left it: what opens
      // while the sheet is up is the sheet's next step.
      const onSheet = isNarrow() && (readerOn(beforeScreen) !== null || beforeScreen.automation !== null);
      if (!onSheet && after.task !== beforeScreen.task && !after.analysis && !after.automations && !after.changes && !base?.searchParams.has(TASK_LIST_KEY)) {
        after.list = listForOpenedTask(after.task, store.getState().info.home, index, root) ?? after.list;
        useViewStore.setState({ list: after.list });
      }
      changeDesk(beforeScreen, after, base !== null, deskIntent);
      const desk = captureDesk(after);
      // A task still waited for is written back as the URL names it (`writeNavigation`).
      const nextUrl = writeNavigation(new URL(base ?? beforeUrl), after);
      // A landing still waiting keeps its URL as it was spelled: only another place is a move, never the spelling.
      const stood = resume?.waiting() ? writeNavigation(new URL(beforeUrl), was) : beforeUrl;
      const { sheet } = useViewStore.getState().reader;
      if (nextUrl.href === stood.href && JSON.stringify(beforeDesk) === JSON.stringify(desk)) {
        // The same place: only how tall the sheet stands there is noted on its step.
        const entry = currentEntry();
        if (entry && JSON.stringify(entry.sheet) !== JSON.stringify(sheet)) replaceStep({ ...entry, sheet }, beforeUrl);
        return;
      }
      resume?.cancel();
      const push = isStep(was, after, beforeUrl, nextUrl, write, beforeDesk, desk);
      const readerPosition = carryReaderPosition(currentEntry(), was, after, push, followed, beforeUrl);
      const save = () => {
        writeStep(push, stepEntry({ desk, readerPosition, turnSequence: after.turnSequence, sheet }), nextUrl);
        rememberNavigation(root, nextUrl, !!after.taskAddress);
        if (!useViewStore.getState().navigationReady) applyUrl();
      };
      const closes = typeof write === "object" ? write.closes : undefined;
      const previous = (closes || write === "close" && nextUrl.href !== beforeUrl.href) ? stepBefore(nextUrl, closes) : undefined;
      if (previous === undefined) { save(); return; }
      traverse(previous, () => {
        // Keep surviving tabs as they stood at close, including changes made during the visit.
        if (JSON.stringify(currentEntry()?.desk) !== JSON.stringify(desk)) showDesk(screenNavigation(), desk);
      }, save);
    };
    refresh.current = () => {
      if (resume?.waiting()) return;
      const { root, projects } = current.current;
      const index = currentIndex();
      const url = new URL(location.href);
      // The URL as it is read now (a task or pane gone after a feed update, an address found or not), and the screen as
      // it is: shown again only when either differs from the URL, or the screen waits for what is now known.
      const navigation = readNavigation(url, index, root, projects, missing);
      const shown = screenNavigation();
      const canonical = writeNavigation(new URL(url), navigation).href;
      if (canonical !== url.href || writeNavigation(new URL(url), shown).href !== canonical
        || navigation.task !== shown.task) applyUrl();
    };
    // The page was opened afresh (not reloaded, not come back to): the first navigation it applies is where it landed.
    const launch = new URL(location.href);
    resume = !currentEntry() ? resumeLanding(launch, root, () => current.current.projects, applyUrl) : null;
    if (resume) {
      // Show the launch's list while waiting, without committing it over the unverified saved destination.
      showNavigation(launch);
      resume.check();
    } else applyUrl();
    const showLink = (url: URL, whole?: boolean) => {
      linkTarget = url;
      showNavigation(url, { fresh: true, whole });
    };
    showAt = showLink;
    // What the reader shows: its task, or the address it waits for (a bound intent given meanwhile acts on that).
    const detach = attachScreen({ change, show, sourceSlot: deskSourceSlot, shown: () => storedReaderAddress(useViewStore.getState()) });
    // A place noted on the step left and not yet kept is that step's, not the one shown now's, even where both show the
    // same place. The page's own steps keep it first (`stepBack`, `change`).
    const offPersonMove = onPersonMove(noteReaderPlace);
    const offLayout = subscribeNarrow(() => {
      if (isNarrow()) return;
      // The phone reads the address directly. On entering the desk, restore this entry as for Back or Forward.
      navigate(() => {
        if (!isNarrow() && !resume?.waiting()) showDesk(screenNavigation(), currentEntry()?.desk);
      }, { write: "over" });
    });
    return () => {
      live = false;
      resume?.stop();
      detach();
      offPersonMove();
      offLayout();
      if (showAt === showLink) showAt = null;
      refresh.current = () => {};
    };
  }, []);
  // The opened task's view and files, as the reader reads them: once they arrive, a tab or path they do not show is repaired.
  const opened = useViewStore(storedReaderAddress);
  const openedRow = useTask(opened);
  const readable = useReaderTask(opened);
  const view = useQuery({ ...resources.taskView(root, opened ?? ""), enabled: false }).data;
  const fileQuery = resources.taskFiles(root, opened ?? "");
  const files = useQuery({ ...fileQuery, enabled: false }).data;
  const { assessment: { project: filesQualified } } = useReadState(fileQuery.queryKey);
  useEffect(() => {
    // A task or pane can disappear after a feed update; the URL is read again, in turn with every other intent.
    settle();
  }, [openedRow, root, view, files, filesQualified, readable, projects]);
}
