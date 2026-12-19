import { UrlViewer } from "./viewer/Viewer";
import { TaskStats } from "./turns/TaskStats";
import { TurnWordsScope } from "./turns/task-facts";
import { LazyAutomationWindow } from "@/features/automations/lazy";
import { TaskOverviewView, useTaskOverview } from "@/features/inbox/TaskOverview";
import { endTime } from '@/features/telemetry/count';
import { useObserveRead } from "@/state/read-store";
import { useAnswerCueLifetime } from "./answer-cue";
import { ReaderSwipe } from './swipe-answer';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { openTaskLink } from "@/state/bootstrap";
import { closeReaderStep } from "@/state/history-step";
import { LiveReaderPeopleContext, ReaderStatusPeopleContext, useHomeList, useLiveReaderPeople, useReaderPeople, useTaskDetail, useTaskHistoryDisplay, useReaderTask, useWorkspaceInfo } from "@/data/queries";
import type { Task, TaskDetail } from "@/data/types";
import { historyWindowRefused } from "@/data/history-resource";
import { useQueryClient } from "@tanstack/react-query";
import { AwaitedLookup } from "./AwaitedLookup";
import { failureCause, titleTurn } from "@/domain/lead";
import { OpeningForm, focusOpeningForm, useOpeningFocus } from "@/lib/opening-focus";
import { useDialogStore, type OpenInput } from "@/state/dialog-store";
import { readerOpenedByPress, storedReaderAddress, readerStartsWithHeading, useViewStore, type ReaderPane } from "@/state/view-store";
import { ResponsibleSection } from "@/features/forms/ResponsibleInputs";
import { MoveSection } from "@/features/forms/MoveInputs";
import { HoldKey } from "./HoldKey";
import { ReaderTitle } from "./ReaderTitle";
import { TaskActions } from "./TaskActions";
import { FrameButtons, ReaderHeader, readerHeadBox } from "./ReaderHeader";
import { OriginLine } from "./OriginLine";
import { ContextPage, ReportFeed } from "./ReportFeed";
import { COLUMN, looksWide } from "./reading-column";
import { FilesTab } from "./files/FilesTab";
import { MarkdownBody } from "./MarkdownBody";
import { DEFAULT_SCHEMA, renderContext, type TaskValues } from "@alpacawork/contract";
import { useFieldCatalog } from "@/data/fields";
import { shownCatalog } from "@/domain/field-display";
import { Message } from "@/components/ui/message";
import { Button } from "@/components/ui/button";
import { problemText } from "@/features/forms/problem-text";
import { Loadable, ReadFailure, ReadNote, ReadRetryContext } from "@/components/ui/loadable";
import { useConnection } from "@/data/connection";
import { cn } from "@/lib/utils";
import { hidesHeldContent } from "./ReaderReadState";
import { later } from "@/lib/later";
import { useReaderHeaderAway } from "./reader-header-away";
import { subscribeScroll } from "@/lib/scroll-hub";
import { syncScrolled, watchScrollEdge } from "@/lib/scroll-edge";
import { useStickyHeads } from "./sticky-heads";
import { useWheelBack } from "./wheel-back";
import { useReaderReportPosition } from "./reading-position";
import { cancelWorkAfterSend } from "./work-after-send";
import { useReaderRestoration } from "./reading-restoration";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TaskReadingLine } from "./TaskReadingLine";
import { TurnReason } from "./TurnReason";
import { ReaderPanel, ReaderPanelSlot } from "./ReaderPanel";
import { ReaderEntries } from "./ReaderEntries";
import { EmptyDeck, ReaderOperationStatus, useDeckEmptied, useMoveOn, useReaderReads } from "./NextQuestion";
import { ReaderCardContext, useReaderShelf, useShowCard, useSitting, type ReaderCard, type Shelf } from "./next-question";
import { BottomSheetFrame, SheetScrollRoom } from "@/components/ui/bottom-sheet";
import { PreservedSurface } from "@/components/ui/preserved-surface";
import { usePageFlag } from "@/features/inbox/inbox-page";
import { useInboxStore } from "@/features/inbox/state";
import { keepFocusInside, SHEET_SURFACE, SheetControlContext, StandingGrip, useCloseOnPressBehind, useSheetControl, useTaskSheet } from "./TaskSheet";

export type ReaderMode = "sheet" | "embedded";

/**
 * The reader has one newest-first report column. The file button replaces it with the file sheet. Whichever pane is
 * open stands in the reader's one column, except wide media (HTML, image, video; COLUMN, looksWide: reading-column.ts).
 */
/**
 * History's work cards read live activity (usePeopleFor). The other panes use the reader's steady status.
 */
function LiveReaderPeople({ id, children }: { id: string; children: ReactNode }) {
  return <LiveReaderPeopleContext value={useLiveReaderPeople(id)}>{children}</LiveReaderPeopleContext>;
}

/** Which surrounding reader chrome is active: full window, history-only column, or hidden background history mount. */
export type ReaderChrome = "full" | "history" | "background";

/** Optional inline details/item surface mounted under the reader title (used by the phone sheet). */
export type ReaderInline = {
  /** Non-null while an inline details or opened-item view replaces History inside the reader. */
  place: string | null;
  /** Pane shown under an item panel. */
  pane?: ReaderPane;
  /** True while the item panel renders the URL's view target in place of UrlViewer. */
  handlesUrlView: boolean;
  /** Inline content whose folds keep their place within the visible scroll range. */
  foldFlow?: RefObject<HTMLElement | null>;
  /**
   * Renders the inline tab row and body under the task title. `reading` is the task's reading line (TaskReadingLine)
   * while an inline view is shown: the tab row is then the head's last row, so the line goes along its bottom edge.
   */
  render: (task: Task, pane: ReaderPane, reading: ReactNode) => ReactNode;
};

type ReaderTaskTab = { owner: string; pane?: ReaderPane; path?: string };

export function Reader({ mode, chrome = "full", inline, children, deskHistory, taskTab }: {
  mode: ReaderMode; chrome?: ReaderChrome; inline?: ReaderInline; children?: ReactNode; deskHistory?: { showUrlViewer: boolean }; taskTab?: ReaderTaskTab;
}) {
  const automation = useViewStore((state) => taskTab ? null : state.automation?.id ?? null);
  const whole = useViewStore((state) => state.reader.whole === true);
  // An automation open stands in the same window a task does (its frame, width, Expand and ×), with its own head.
  const sheet = mode === "sheet";
  return <div data-inbox-center className={sheet ? "contents" : "relative flex min-h-0 min-w-0 flex-1 flex-col"}>
    {automation
      ? <ReaderFrame sheet={sheet} whole={whole}><LazyAutomationWindow key={automation} id={automation} mode={mode} /></ReaderFrame>
      : <TaskReader mode={mode} chrome={chrome} inline={inline} deskHistory={deskHistory} taskTab={taskTab} />}
    {children}
  </div>;
}

function TaskReader({ mode, chrome, inline, deskHistory, taskTab }: {
  mode: ReaderMode; chrome: ReaderChrome; inline?: ReaderInline; deskHistory?: { showUrlViewer: boolean }; taskTab?: ReaderTaskTab;
}) {
  const tabs = chrome === "full";
  const onAddress = useViewStore(state => !taskTab || state.reader.open && state.selected === taskTab.owner);
  const surfaceShown = chrome !== "background";
  const { t } = useTranslation("reader");
  const selected = useViewStore((state) => taskTab?.owner ?? state.selected);
  const people = useReaderPeople(selected);
  const readerOpen = useViewStore((state) => !!taskTab || state.reader.open);
  const whole = useViewStore((state) => state.reader.whole === true);
  const turnSequence = useViewStore((state) => state.reader.turnSequence);
  const pane = useViewStore((state) => taskTab ? taskTab.pane ?? "task" : (surfaceShown && !deskHistory ? inline?.pane ?? state.reader.pane : "task"));
  const summary = useViewStore((state) => taskTab ? (onAddress && (taskTab.pane ?? "task") === "task" && state.reader.summary) : (surfaceShown && !deskHistory && !inline ? state.reader.summary : false));
  const readerPath = useViewStore((state) => (surfaceShown && state.reader.pane === "files" ? state.filePath : null));
  const filePath = taskTab ? (taskTab.path === undefined ? null : { taskId: taskTab.owner, path: taskTab.path }) : readerPath;
  const task = useReaderTask(selected);
  const completed = useDeckEmptied(task?.id);
  const open = readerOpen && !!task;
  const openingInput = useDialogStore(state => state.dialog?.kind === "input" && state.dialog.taskId === selected ? state.dialog : null);
  const stageBody = surfaceShown && mode !== "sheet" && !openingInput;
  const { titleRef, formRef } = useFocusOnOpen(open && onAddress, openingInput);
  // The folder or file the files pane shows: with the task and the pane, the reader's place.
  const shownPath = pane === "files" && filePath && filePath.taskId === task?.id ? filePath.path || null : null;
  // Each opening on a task is a card of its own: an answer started on an earlier one does not move this one.
  // Opening by hand the task whose card says every question was answered (it was the last one, held or answered here)
  // begins a new card on it.
  const cardVersion = useSitting(state => state.cardVersion);
  // Row availability may briefly change while a direct write moves it between live and finished caches.
  // Only navigation owns an opening; publishing a write must not create a new card or clear completion.
  const card = useMemo(() => !taskTab && readerOpen && selected ? { taskId: selected } : null, [taskTab, readerOpen, selected, cardVersion]);
  const sitting = !taskTab && <ReaderSitting key="sitting" card={card} taskId={task?.id} byHand={!turnSequence} />;
  // The row shows the header at once; the about and files panes wait for the opened view (body, log, files, requests).
  const detailRead = useTaskDetail(open ? task : undefined, pane === "task");
  const { detail, assessment, fetching } = detailRead;
  // Navigation may precede the personal checkpoint. A currently visible, qualified reader owns that later observation.
  const hiddenForRead = pane !== "task" && hidesHeldContent(assessment, fetching, true);
  useObserveRead(task?.id, !!(open && !hiddenForRead && assessment.project && detail && detail.id === task?.id));
  const content = useRef<HTMLDivElement>(null);
  // Where the card is read, its head over the reports: a sideways finger anywhere on it swipes the card (ReaderSwipe).
  const readArea = useRef<HTMLDivElement>(null);
  // The reader card comes in when opened; its header shares the list bar's reading direction.
  const box = useRef<HTMLElement>(null);
  const sheet = mode === "sheet";
  // The URL's task still being looked up: the reader stands where it stood, waiting for it (`AwaitedSurface`).
  const awaited = useViewStore(state => taskTab?.owner ?? storedReaderAddress(state));
  const follow = openTaskLink;
  // The same keyed panel survives moving through a task still being looked up.
  const shownTask = useRef(task);
  if (task) shownTask.current = task;
  const family = onAddress && readerOpen && shownTask.current && <ReaderPanel key="related" task={shownTask.current} onFollow={follow} />;
  if (!open || !task) return <>
    {awaited && <ReaderCardContext value={null}>
    <ReaderStatusPeopleContext value={people}><ReaderFrame sheet={sheet} whole={whole}><AwaitedSurface address={awaited} mode={mode} /></ReaderFrame></ReaderStatusPeopleContext>
    </ReaderCardContext>}{family}{sitting}</>;

  const inlinePlace = inline?.place ?? null;
  // A task named here is the reader's next step, on a phone too: `follow`.
  // Whether a finger may carry this card sideways (ReaderSwipe): its content then leaves the browser only up and down and
  // pinching. Declared here, on the content that lasts from card to card, so moving on to the next card, or an update
  // of this one, never lets go of it and takes it back: each change of it restyles all the content holds.
  const swipeable = !taskTab && !completed && !inlinePlace && pane === 'task' && task.state !== 'held';
  const surface = <>
    <ReaderOperationStatus />
    <aside
      ref={box}
      aria-label={t("reader.label")}
      data-reader-mode={mode}
      data-window=""
      data-held={task.state === "held" || undefined}
      onKeyDown={sheet && whole ? keepFocusInside : undefined}
      className={readerBox(mode)}
    >
      <EmptyDeck taskId={task.id} />
      {/* Keep the reading layout when a completion card covers it, and expose only the visible surface. */}
      <div className="contents" inert={completed} aria-hidden={completed || undefined}>
      <PreservedSurface shown={surfaceShown}>
        <ReaderSurface
          task={task}
          mode={mode}
          tabs={tabs}
          showUrlViewer={surfaceShown && onAddress}
          deskOwnsView={!!taskTab || deskHistory?.showUrlViewer === false}
          inDeskTab={!!taskTab}
          panelActive={onAddress}
          inline={inline}
          pane={pane}
          summary={summary}
          shownPath={shownPath}
          filePath={filePath}
          people={people}
          detailRead={detailRead}
          stageBody={stageBody}
          swipeable={swipeable}
          titleRef={titleRef}
          box={box}
          readArea={readArea}
          content={content}
        />
      </PreservedSurface>
      {!completed && <HoldKey task={task} />}
      {/* The reader owns Change state and Done, drawn in the conversation's row over its input. */}
      <TaskActions task={task} phone={sheet} />
      </div>
    </aside>
    <PreservedSurface shown={surfaceShown}>
      <ReaderSwipe key={task.id} task={task} box={box} reading={readArea} content={content} className={mode === "embedded" ? "absolute inset-0" : readerBox(mode)} enabled={swipeable} />
    </PreservedSurface>
  </>;
  return <>
    <ReaderCardContext value={card}>
    <ReaderStatusPeopleContext value={people}><ReaderFrame sheet={sheet} whole={whole}><OpeningForm value={formRef}>{surface}</OpeningForm></ReaderFrame></ReaderStatusPeopleContext>
    </ReaderCardContext>
    {family}
    {sitting}
  </>;
}

type TaskDetailRead = ReturnType<typeof useTaskDetail>;

/**
 * The reading surface itself (header, scrollport, report column, URL viewer). Mounted inside `PreservedSurface`
 * so hiding History behind another desktop tab preserves DOM, scroll position, and React state while suspending
 * all reading observers, scroll listeners, and live subscriptions.
 */
function ReaderSurface({
  task, mode, tabs, showUrlViewer, deskOwnsView, inDeskTab, panelActive, inline, pane, summary, shownPath, filePath, people, detailRead,
  stageBody, swipeable, titleRef, box, readArea, content,
}: {
  task: Task;
  mode: ReaderMode;
  tabs: boolean;
  showUrlViewer: boolean;
  deskOwnsView?: boolean;
  inDeskTab?: boolean;
  panelActive: boolean;
  inline?: ReaderInline;
  pane: ReaderPane;
  summary: boolean;
  shownPath: string | null;
  filePath: { taskId: string; path: string } | null;
  people: ReturnType<typeof useReaderPeople>;
  detailRead: TaskDetailRead;
  stageBody: boolean;
  swipeable: boolean;
  titleRef: RefObject<HTMLHeadingElement | null>;
  box: RefObject<HTMLElement | null>;
  readArea: RefObject<HTMLDivElement | null>;
  content: RefObject<HTMLDivElement | null>;
}) {
  const { t } = useTranslation("reader");
  const { detail, assessment, fetching, viewSettled } = detailRead;
  useAnswerCueLifetime(task.id, pane);
  // The reports do not wait for the opened view: a held History is drawn with the row, and what only the view says
  // (its questions, its review band, its images) joins it when the view arrives.
  const root = useWorkspaceInfo((info) => info.root);
  const client = useQueryClient();
  // When the wait for what the reader shows began: this opening, of this task, on this pane. Its placeholders, one
  // taking over from another as the reads move on (RegionSkeleton), keep this one time. With nothing of History held as
  // it began (`first`), one placeholder stands for all of it until the view and History are both here: drawn part by
  // part as each came, what was there moved with every part.
  const waiting = useRef({ on: "", from: 0, first: false, waited: false });
  const opening = `true/${task.id}/${pane}`;
  if (waiting.current.on !== opening) waiting.current = { on: opening, from: performance.now(), first: !client.getQueryData(["task-history", root, task.id]), waited: false };
  const { from: waitFrom, first } = waiting.current;
  // Waited once, it is not waited for again: a view read again after it failed leaves what was drawn.
  if (detail || !detailRead.query.isPending) waiting.current.waited = true;
  const waits = first && !waiting.current.waited;
  const history = useTaskHistoryDisplay(root, pane === "task" ? task.id : "", !waits);
  const reports = useMemo(() => detail ?? (pane === "task" && history.display && !waits ? rowDetail(task) : undefined),
    [detail, pane, task, history.display, waits]);
  // What was read is shown as its group's assessment allows; the held DOM stays mounted either way.
  const offline = useConnection((state) => state.offline);
  const hidden = hidesHeldContent(assessment, fetching, !!detail) && !(pane === "task" && reports);
  // Read away from the top, the head is ruled off from what passes under it via data-scrolled (no React state).
  const headerRef = useRef<HTMLElement>(null);
  const syncHeaderScrolled = useCallback((scrolled: boolean) => {
    syncScrolled(headerRef.current, scrolled ? 1 : 0);
  }, []);
  const headerLayer = useRef<HTMLDivElement>(null);
  const sheet = mode === "sheet";
  // The task's checklist stands with its details: the side column beside the middle column, the details tab of a
  // phone's sheet. A reader with its own tabs and neither beside it shows it over History.
  const detailsOverHistory = tabs && !sheet;
  const inlinePlace = inline?.place ?? null;
  const historyShown = showsTaskHistory(pane, summary, inlinePlace);
  const handlesUrlView = inline?.handlesUrlView ?? false;
  const placing = useRef<string | null>(null);
  const placeKey = `${task.id}/${pane}/${shownPath ?? ""}`;
  const { reset: resetHeader, rebase: rebaseHeader } = useReaderHeaderAway(headerLayer, content, sheet,
    `true/${placeKey}`, placing);
  useLayoutEffect(() => {
    if (inlinePlace) {
      content.current?.scrollTo(0, 0);
      syncHeaderScrolled(false);
      resetHeader();
      return;
    }
    const area = content.current;
    if (area) syncScrolled(headerRef.current, area.scrollTop);
  }, [inlinePlace, resetHeader, syncHeaderScrolled, content]);
  useEffect(() => {
    const area = content.current;
    const headerEl = headerRef.current;
    if (!area || !headerEl) return;
    syncScrolled(headerEl, area.scrollTop);
    return watchScrollEdge(area, headerEl);
  }, [content]);
  useStickyHeads(content, true);
  useWheelBack(box, !inDeskTab);
  const follow = openTaskLink;
  // Kept while `follow` is: the viewer reads its document again only when what it read changes.
  const renderProse = useCallback((words: string) => <MarkdownBody text={words} task={null} onFollow={follow} />, [follow]);
  const wide = looksWide(shownPath);
  const header = <ReaderHeader ref={headerRef} task={task} mode={mode} onFollow={follow} inDeskTab={inDeskTab} />;
  // Why the user's turn came, answered here: Continue and Retry go to the coordinator; Stop reports directly.
  const turn = titleTurn(task);
  const notes = turn && <p className="my-type-close text-sm text-turn"><TurnReason turn={turn} task={task} cause={failureCause(task, people)} /></p>;
  // An inline view puts the task's reading line under its tab row, which ends the head while that view is shown.
  const reading = <TaskReadingLine key={task.id} taskId={task.id} pane={pane} />;

  return <div ref={readArea} data-reading-header="shown" className="reader-reading relative flex min-h-0 flex-1 flex-col">
    <div ref={headerLayer} data-reader-header="shown" data-input-view={task.id} className="reader-heading relative flex-none bg-lit">
      <StandingGrip />{header}
      <ResponsibleSection task={task} /><MoveSection task={task} />
    </div>
    {/* Under the head: the reports and whatever the URL opens above them in UrlViewer. */}
    <div className="relative flex min-h-0 flex-1 flex-col">
      {historyShown && history.positioned && !historyWindowRefused(history.error) && <div className="flex justify-end px-4 narrow:px-3">
        <Button type="button" variant="quiet" onClick={() => useInboxStore.getState().moveHistoryTo(task.id, { kind: 'latest' })}>
          {t("reportFeed.jumpToLatest")}
        </Button>
      </div>}
      <div ref={content} data-sheet-scroll data-reader-content style={{ touchAction: swipeable ? "pan-y pinch-zoom" : undefined }}
        onPointerDownCapture={() => cancelWorkAfterSend()} onClickCapture={() => cancelWorkAfterSend()}
        className="reader-content min-h-0 flex-1 overflow-auto px-4 py-2 text-base [overflow-wrap:anywhere] narrow:px-3">
        {/* Every pane stands under the task's title and its tabs (ReaderEntries), which scroll with it. */}
        <div data-head-title className={`relative -mx-4 -mt-2 mb-2 border-b border-rule pb-1 narrow:-mx-3 narrow:px-3 ${COLUMN.title}`}>
          <ReaderTitle id={task.id} title={task.title} titleRef={titleRef} /><OriginLine task={task} detail={detail} />
          {inline ? inline.render(task, pane, inlinePlace && reading) : (tabs || inDeskTab) && <ReaderEntries task={task} detail={detail} pane={pane} summary={summary} hideHistory={inDeskTab && pane === "task" && !summary} panelActive={panelActive} />}
          {panelActive && <ReaderPanelSlot />}{!inlinePlace && notes}
          <span data-reader-divider aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-full" />{!inlinePlace && reading}
        </div>
        <PreservedSurface shown={!inlinePlace}>
          <ReadingColumn
            task={task}
            pane={pane}
            summary={summary}
            historyShown={historyShown}
            shownPath={shownPath}
            filePath={filePath}
            people={people}
            detailRead={detailRead}
            historyError={history.error}
            reports={reports}
            offline={offline}
            hidden={hidden}
            wide={wide}
            opening={opening}
            waitFrom={waitFrom}
            first={first}
            stageBody={stageBody}
            detailsOverHistory={detailsOverHistory}
            showUrlViewer={showUrlViewer}
            content={content}
            placing={placing}
            viewSettled={viewSettled}
            resetHeader={resetHeader}
            rebaseHeader={rebaseHeader}
            onStart={syncHeaderScrolled}
          />
        </PreservedSurface>
        <SheetScrollRoom />
      </div>
      {/* After the column, so it finds the column on the first layout pass. */}
      {inlinePlace && inline?.foldFlow && <InlineReadingPosition content={content} place={`${task.id}/inline/${inlinePlace}`} placing={placing} rebaseHeader={rebaseHeader} foldFlow={inline.foldFlow} />}
      {showUrlViewer && !handlesUrlView && !deskOwnsView && <UrlViewer task={task} renderProse={renderProse} onFollow={follow} />}
    </div>
  </div>;
}

/**
 * What a phone shows in place of History holds its place through the same owner as History, which rests meanwhile:
 * a row pressed or kept stays where it stands, and a disclosure folding there moves only what is seen. History,
 * hidden meanwhile, lays out no row in view, so it holds none of its own.
 */
function InlineReadingPosition({ content, place, placing, rebaseHeader, foldFlow }: {
  content: RefObject<HTMLDivElement | null>;
  place: string;
  placing: RefObject<string | null>;
  rebaseHeader: () => void;
  foldFlow: RefObject<HTMLElement | null>;
}) {
  useReaderReportPosition(content, place, placing, rebaseHeader, foldFlow);
  return null;
}

/**
 * The reading column's body and its scroll/anchor ownership. Wrapped in `PreservedSurface` so hiding History behind
 * either a desktop tab or a phone inline details/item view preserves DOM and scroll position while suspending live
 * subscriptions, MutationObservers, and ResizeObservers through one Owner.
 */
function ReadingColumn({
  task, pane, summary, historyShown, shownPath, filePath, people, detailRead, historyError, reports, offline, hidden, wide,
  opening, waitFrom, first, stageBody, detailsOverHistory, showUrlViewer,
  content, placing, viewSettled, resetHeader, rebaseHeader, onStart,
}: {
  task: Task;
  pane: ReaderPane;
  summary: boolean;
  historyShown: boolean;
  shownPath: string | null;
  filePath: { taskId: string; path: string } | null;
  people: ReturnType<typeof useReaderPeople>;
  detailRead: TaskDetailRead;
  historyError: unknown;
  reports: TaskDetail | undefined;
  offline: boolean;
  hidden: boolean;
  wide: boolean;
  opening: string;
  waitFrom: number;
  first: boolean;
  stageBody: boolean;
  detailsOverHistory: boolean;
  showUrlViewer: boolean;
  content: RefObject<HTMLDivElement | null>;
  placing: RefObject<string | null>;
  viewSettled: boolean;
  resetHeader: () => void;
  rebaseHeader: () => void;
  onStart: (scrolled: boolean) => void;
}) {
  const { t } = useTranslation("reader");
  const follow = openTaskLink;
  const { detail, failure, query: view, presentation, retry: retryRead } = detailRead;
  const { retry: retryReading, noteScroll } = useReaderRestoration(content, true, task.id, pane, shownPath, detail?.id, viewSettled, resetHeader, onStart, placing);
  useEffect(() => {
    const area = content.current;
    if (!area) return;
    return subscribeScroll(area, (_target, top) => noteScroll(top), "read");
  }, [content, noteScroll]);
  const column = useRef<HTMLDivElement>(null);
  // Every pane holds a row pressed in it where it was pressed; History's reports are its only rows held besides.
  // Pass our own `column` ref (attached before child layout effects run) so `useReaderReportPosition` finds
  // `[data-reader-content]` on the very first layout pass before paint.
  useReaderReportPosition(column, `${task.id}/${pane}/${shownPath ?? ""}`, placing, rebaseHeader);

  return <ReadRetryContext value={retryReading}>
    <div ref={column} data-reading-column={wide ? "wide" : ""} data-held-hidden={hidden || undefined} inert={hidden} aria-hidden={hidden || undefined}
      className={cn(!wide && COLUMN.body, hidden && "invisible")}>
      <ReaderBody stageBody={stageBody} measuredTask={!hidden && detail?.id === task.id ? task.id : null}>
        {/* A History read back too far to read again whole keeps what it showed, and offers its newest events instead. */}
        {historyShown && historyWindowRefused(historyError) && <Message data-read-failure tone="error" size="line" title={problemText(historyError)}
          action={{ label: t("reportFeed.jumpToLatest"), run: () => useInboxStore.getState().moveHistoryTo(task.id, { kind: 'latest' }) }} />}
        {presentation.kind === 'written' && !detail ? <>
          <WrittenContext fields={presentation.earlier?.values.fields ?? DEFAULT_SCHEMA} values={presentation.document.values as TaskValues} onFollow={follow} />
          {offline ? <ReadNote kind="absent" /> : view.isError ? <ReadFailure error={view.error} retry={retryRead} /> : <RegionSkeleton shape="reports" />}
        </> : offline && !reports && !view.isFetching ? <ReadNote kind="absent" />
        : <Loadable readKey={opening} query={{ ...view, ...(pane === "task" && reports && { isPending: false, isError: false }), data: pane === "task" ? reports : detail, refetch: retryRead }} skeleton={<RegionSkeleton shape="reports" waitFrom={waitFrom} />} empty={null} unwrapped>{(ready) => <>
        {/* One rule for every pane drawn: what is shown stays (a held view, or History before its view), and above it the
            view's state is said in one place: offline with no view held, or its last read failed, with a way to read it again. */}
        {offline && !detail ? <ReadNote kind="absent" /> : failure ? <ReadFailure error={failure} retry={retryRead} /> : null}
        {pane === "files" ? <FilesTab task={ready}
          path={filePath?.taskId === task.id ? filePath.path : ""} />
          : pane === "about" ? <div data-widget-page="context"><ContextPage task={ready} onFollow={follow} /></div>
          : pane === "stats" ? <div data-widget-page="stats"><TurnWordsScope><TaskStats taskId={ready.id} /></TurnWordsScope></div>
          : summary ? <ReaderOverview task={ready} />
            : <LiveReaderPeople id={task.id}><ReportFeed key={task.id} task={ready} people={people} onFollow={follow} waitFrom={waitFrom} first={first} checklistBar={detailsOverHistory} ownsUrl={showUrlViewer} /></LiveReaderPeople>}
        </>}</Loadable>}
      </ReaderBody>
    </div>
  </ReadRetryContext>;
}

/** Whether the reader draws the task's History, the only place its latest-position and window-refusal actions belong. */
const showsTaskHistory = (pane: ReaderPane, summary: boolean, inlinePlace: string | null) =>
  pane === "task" && !summary && !inlinePlace;

/** The same Overview cards as the side column, shown in History's place when the reader has its own tab row. */
function ReaderOverview({ task }: { task: Task }) {
  const { data, read } = useTaskOverview(task);
  return <div data-reader-overview data-widget-page="overview"><TaskOverviewView data={data} read={read} /></div>;
}

function ReaderBody({ stageBody, measuredTask, children }: { stageBody: boolean; measuredTask: string | null; children: ReactNode }) {
  const [shown, setShown] = useState(() => !(stageBody && readerStartsWithHeading(useViewStore.getState())));
  // Subscribe only while the heading-only initial paint is active so later event toggles never redraw the reader.
  const waitingHeading = useViewStore((state) => (shown ? false : stageBody && readerStartsWithHeading(state)));
  // A switch, restored entry, selected event, or opening input can take over while the initial heading is up.
  if (!shown && !waitingHeading) setShown(true);
  useLayoutEffect(() => {
    if (shown) return;
    let active = true;
    // On a throttled desktop, painting the heading first cut click response from 164 ms to 88 ms.
    // Queue normal-priority rendering after this frame's paint, leaving input free to go first.
    const frame = requestAnimationFrame(() => later(() => { if (active) setShown(true); }));
    return () => { active = false; cancelAnimationFrame(frame); };
  }, [shown]);
  // Measure a task opening through its visible content commit, including a staged mount.
  useEffect(() => { if (shown && measuredTask) endTime('task', measuredTask); }, [shown, measuredTask]);
  return shown ? children : null;
}

/**
 * The reader's sitting, kept beside what it draws: which questions it goes on through and what it reads ahead follow
 * the home list and the list's rows, and none of those changes redraws the reader.
 */
function ReaderSitting({ card, taskId, byHand }: { card: ReaderCard | null; taskId: string | undefined; byHand: boolean }) {
  // A card opened on a row of Your turn or Hold goes on through that shelf's questions, as the home list sections them.
  const section = useHomeList().rows.find((row) => row.taskId === taskId)?.section;
  const shelf: Shelf | null = section === "review" || section === "held" ? section : null;
  const order = useReaderShelf(card, shelf);
  useMoveOn(order.waiting);
  useReaderReads();
  useShowCard(card, shelf, byHand, order);
  return null;
}

/**
 * The reader on a task the URL names that is still being looked up: the same frame and its controls (a phone's sheet
 * keeps its height, grip and whole screen; a computer's window its width, edge and full width; × and Esc close it), and
 * the task's shape until it comes (`AwaitedLookup`). Nothing of the task shown before stays.
 */
function AwaitedSurface({ address, mode }: { address: string; mode: ReaderMode }) {
  const { t } = useTranslation("reader");
  const sheet = useSheetControl();
  const offline = useConnection((state) => state.offline);
  return <aside aria-label={t("reader.label")} data-reader-mode={mode} data-window="" data-reader-awaiting={address}
    onKeyDown={sheet?.whole ? keepFocusInside : undefined} className={readerBox(mode)}>
    <StandingGrip />
    <header {...sheet?.grip} className={`${readerHeadBox(mode)} border-rule`}>
      <div data-reader-head-row className="flex min-w-0 items-center justify-end text-xs text-muted">
        <FrameButtons />
      </div>
    </header>
    <div data-sheet-scroll className="min-h-0 flex-1 overflow-auto px-4 py-2 narrow:px-3">
      <div data-reading-column className={COLUMN.body}><ReaderPanelSlot />{!offline ? <AwaitedLookup address={address} reason={{ kind: "task_lookup_unavailable" }} skeleton={<RegionSkeleton shape="reports" />} />
        : <ReadNote kind="absent" />}</div>
      <SheetScrollRoom />
    </div>
  </aside>;
}

/**
 * The phone's reader stands in a sheet (TaskSheet): the same sheet at every height, whole only when pulled to the top.
 * A finger sliding it away, or a press on nothing behind it, closes it as × does. On a wider screen the frame is no box
 * of its own, so the window is the same element at every width.
 */
function ReaderFrame({ sheet, whole, children }: { sheet: boolean; whole: boolean; children: ReactNode }) {
  usePageFlag("data-page-reader-sheet", sheet);
  const setWhole = useViewStore((state) => state.setReaderWhole);
  const rising = useViewStore(readerOpenedByPress);
  const control = useTaskSheet({ whole, onWhole: setWhole, onAway: closeReaderStep, rising, on: sheet });
  useCloseOnPressBehind(sheet && !whole, control.frame, closeReaderStep);
  const sheetControl = useMemo(
    () => (sheet ? { frame: control.frame, grip: control.grip, toggleWhole: control.toggleWhole, whole } : null),
    [sheet, control.frame, control.grip, control.toggleWhole, whole],
  );
  return <SheetControlContext value={sheetControl}>
    <BottomSheetFrame ref={control.frame} whole={whole} on={sheet} style={sheet ? { zIndex: 20, maxHeight: "calc(100dvh - var(--bar-h, 0px))" } : undefined}>{children}</BottomSheetFrame>
  </SheetControlContext>;
}

export function readerBox(mode: ReaderMode) {
  return cn("group/reader", mode === "sheet"
    ? SHEET_SURFACE : "relative flex h-full w-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-lit");
}

/**
 * Opened from a control (a card's title), the reader takes the focus on its
 * title (the heading, reached by script only). Opened with
 * nothing focused (a shared URL), it leaves the focus alone. Closing gives
 * the focus back to the card's title (`useViewStore.closeReader`).
 */
function useFocusOnOpen(open: boolean, input: OpenInput | null) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  // Reading and input are successive intentions of one reader, never competing opening requests.
  useOpeningFocus(open ? input ?? true : null, (previous) => {
    if (input) return () => ({
      complete: !!formRef.current,
      focus: () => {
        if (!focusOpeningForm(formRef.current)) titleRef.current?.focus({ preventScroll: true });
      },
    });
    // Reading begins as the reader opens. An input ending in it opens nothing: the focus stays where it was chosen.
    if (previous) return null;
    const origin = document.activeElement;
    if (origin !== document.body && !readerFocusOpener(origin)) return null;
    return () => ({ complete: true, focus: () => {
      // A pointer opening can commit before its native focus. A shared URL leaves BODY alone.
      const active = origin === document.body ? document.activeElement : origin;
      if (readerFocusOpener(active)) titleRef.current?.focus({ preventScroll: true });
    } });
  });
  return { titleRef, formRef };
}

/** The existing main-focus boundary for reading, shared by the opening and its eventual native focus. */
function readerFocusOpener(active: Element | null) {
  return active instanceof HTMLElement && active !== document.body && !active.closest("[data-result]");
}

/** The accepted values drawn while their full view is on its way. */
function WrittenContext({ fields, values, onFollow }: {
  fields: readonly string[]; values: TaskValues; onFollow: (id: string) => void;
}) {
  const { catalog } = useFieldCatalog();
  return <MarkdownBody text={renderContext(fields, values, shownCatalog(catalog))} task={null} onFollow={onFollow} />;
}

/**
 * An opened Task before its view arrives, as its row says it: what History draws with. The parts only the view brings
 * are empty until it does (no question, no review, no file), never "could not be read".
 */
const rowDetails = new WeakMap<Task, TaskDetail>();
function rowDetail(task: Task): TaskDetail {
  let detail = rowDetails.get(task);
  if (!detail) {
    detail = { ...task, deliverableCount: 0, responsibleRevision: null, values: { values: {}, fields: [], from: null, context: "" }, logs: [], files: [],
      requestHeads: [], reply: undefined, questions: [], userQuestions: [], userReviews: [], requestedByUser: null, conversations: null };
    rowDetails.set(task, detail);
  }
  return detail;
}
