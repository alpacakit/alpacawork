import { UrlViewer } from "./viewer/Viewer";
import { useCheckCatalog } from "@/state/check-catalog";
import { TaskStats } from "./turns/TaskStats";
import { TurnWordsScope } from "./turns/task-facts";
import { CheckCatalogLayer } from "@/features/checks/CheckCatalog";
import { AutomationWindow } from "@/features/automations/AutomationWindow";
import { TaskAutomationRuns } from "@/features/automations/TaskAutomationRuns";
import { endTime } from '@/features/telemetry/count';
import { useObserveRead } from "@/state/read-store";
import { useAnswerCueLifetime } from "./answer-cue";
import { ReaderSwipe } from './swipe-answer';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { openTaskLink } from "@/state/bootstrap";
import { closeReaderStep, isTurnSequenceNavigation } from "@/state/history-step";
import { LiveReaderPeopleContext, ReaderStatusPeopleContext, useHomeList, useLiveReaderPeople, useReaderPeople, useTaskDetail, useTaskHistoryDisplay, useTaskRefreshing, useReaderTask, useWorkspaceInfo } from "@/data/queries";
import type { Task, TaskDetail } from "@/data/types";
import { historyWindowRefused, moveHistoryToLatest } from "@/data/history-resource";
import { useQueryClient } from "@tanstack/react-query";
import { AwaitedLookup } from "./AwaitedLookup";
import { failureCause, titleTurn } from "@/domain/lead";
import { OpeningForm, focusOpeningForm, useOpeningFocus } from "@/lib/opening-focus";
import { useDialogStore, type OpenInput } from "@/state/dialog-store";
import { readerOpenedByPress, readerShows, readerStartsWithHeading, useViewStore, type ReaderPane } from "@/state/view-store";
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
import { ReadingLine } from "@/features/chrome/ProgressLine";
import { TurnReason } from "./TurnReason";
import { ReaderPanel, ReaderPanelSlot } from "./ReaderPanel";
import { ReaderEntries } from "./ReaderEntries";
import { EmptyDeck, ReaderOperationStatus, useDeckEmptied, useMoveOn, useReaderReads } from "./NextQuestion";
import { ReaderCardContext, useReaderShelf, useShowCard, useSitting, type ReaderCard, type Shelf } from "./next-question";
import { BottomSheetFrame, SheetScrollRoom } from "@/components/ui/bottom-sheet";
import { usePageFlag } from "@/features/inbox/inbox-page";
import { keepFocusInside, SHEET_SURFACE, SheetControlContext, StandingGrip, useCloseOnPressBehind, useSheetControl, useTaskSheet } from "./TaskSheet";

export type ReaderMode = "sheet" | "embedded";

/**
 * The reader has one newest-first report column. The file button replaces it with the file sheet. Whichever pane is
 * open stands in the reader's one column, but an HTML page (COLUMN, looksWide: reading-column.ts).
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
  /** True while the active inline item renders the URL's view target in place of UrlViewer. */
  handlesUrlView: boolean;
  /** Renders the inline tab row and body under the task title. */
  render: (task: Task, pane: ReaderPane) => ReactNode;
};

export function Reader({ mode, chrome = "full", inline, children }: {
  mode: ReaderMode; chrome?: ReaderChrome; inline?: ReaderInline; children?: ReactNode;
}) {
  const automation = useViewStore((state) => state.automation?.id ?? null);
  const whole = useViewStore((state) => state.reader.whole === true);
  // An automation open stands in the same window a task does (its frame, width, Expand and ×), with its own head.
  const sheet = mode === "sheet";
  return <div data-inbox-center className={sheet ? "contents" : "relative flex min-h-0 min-w-0 flex-1 flex-col"}>
    {automation
      ? <ReaderFrame sheet={sheet} whole={whole}><AutomationWindow key={automation} id={automation} mode={mode} /></ReaderFrame>
      : <TaskReader mode={mode} chrome={chrome} inline={inline} />}
    {children}
  </div>;
}

function TaskReader({ mode, chrome, inline }: {
  mode: ReaderMode; chrome: ReaderChrome; inline?: ReaderInline;
}) {
  const tabs = chrome === "full";
  const showUrlViewer = chrome !== "background";
  const { t } = useTranslation("reader");
  const selected = useViewStore((state) => state.selected);
  const people = useReaderPeople(selected);
  const reader = useViewStore((state) => state.reader);
  const whole = reader.whole === true;
  const filePath = useViewStore((state) => state.filePath);
  const task = useReaderTask(selected);
  const completed = useDeckEmptied(task?.id);
  const open = reader.open && !!task;
  const coveredByCatalog = useCheckCatalog(state => !!task && state.place?.task === task.id);
  const openingInput = useDialogStore(state => state.dialog?.kind === "input" && state.dialog.taskId === selected ? state.dialog : null);
  const headingFirst = useViewStore(readerStartsWithHeading) && mode !== "sheet" && !openingInput;
  const { titleRef, formRef } = useFocusOnOpen(open, openingInput);
  const pane = showUrlViewer ? reader.pane : "task";
  useAnswerCueLifetime(open ? task!.id : null, pane);
  // The folder or file the files pane shows: with the task and the pane, the reader's place.
  const shownPath = pane === "files" && filePath && filePath.taskId === task?.id ? filePath.path || null : null;
  // Each opening on a task is a card of its own: an answer started on an earlier one does not move this one.
  // Opening by hand the task whose card says every question was answered (it was the last one, held or answered here)
  // begins a new card on it.
  const cardVersion = useSitting(state => state.cardVersion);
  // Row availability may briefly change while a direct write moves it between live and finished caches.
  // Only navigation owns an opening; publishing a write must not create a new card or clear completion.
  const card = useMemo(() => reader.open && selected ? { taskId: selected } : null, [reader.open, selected, cardVersion]);
  const sitting = <ReaderSitting key="sitting" card={card} taskId={task?.id} byHand={!reader.turnSequence} />;
  // The row shows the header at once; the about and files panes wait for the opened view (body, log, files, requests).
  const { detail, failure, query: view, assessment, fetching, viewSettled, presentation, retry: retryRead } = useTaskDetail(open ? task : undefined, pane === "task");
  // The reports do not wait for it: a held History is drawn with the row, and what only the view says (its questions,
  // its review band, its images) joins it when the view arrives.
  const root = useWorkspaceInfo((info) => info.root);
  const client = useQueryClient();
  // When the wait for what the reader shows began: this opening, of this task, on this pane. Its placeholders, one
  // taking over from another as the reads move on (RegionSkeleton), keep this one time. With nothing of History held as
  // it began (`first`), one placeholder stands for all of it until the view and History are both here: drawn part by
  // part as each came, what was there moved with every part.
  const waiting = useRef({ on: "", from: 0, first: false, waited: false });
  const opening = `${open}/${task?.id}/${pane}`;
  if (waiting.current.on !== opening) waiting.current = { on: opening, from: performance.now(), first: !client.getQueryData(["task-history", root, task?.id ?? ""]), waited: false };
  const { from: waitFrom, first } = waiting.current;
  // Waited once, it is not waited for again: a view read again after it failed leaves what was drawn.
  if (detail || !view.isPending) waiting.current.waited = true;
  const waits = first && !waiting.current.waited;
  const history = useTaskHistoryDisplay(root, open && pane === "task" && task ? task.id : "", !waits);
  const reports = useMemo(() => detail ?? (open && pane === "task" && task && history.display && !waits ? rowDetail(task) : undefined),
    [detail, open, pane, task, history.display, waits]);
  // What was read is shown as its group's assessment allows; the held DOM stays mounted either way.
  const offline = useConnection((state) => state.offline);
  const hidden = hidesHeldContent(assessment, fetching, !!detail) && !(pane === "task" && reports);
  // Navigation may precede the personal checkpoint. A currently visible, qualified reader owns that later observation.
  useObserveRead(task?.id, !!(open && !hidden && assessment.project && detail && detail.id === task?.id));
  // A new task or pane starts at the top; the report position below retains the row being read across live updates.
  const content = useRef<HTMLDivElement>(null);
  // Where the card is read, its head over the reports: a sideways finger anywhere on it swipes the card (ReaderSwipe).
  const readArea = useRef<HTMLDivElement>(null);
  // Read away from the top, the head is ruled off from what passes under it via data-scrolled (no React state).
  const headerRef = useRef<HTMLElement>(null);
  const clearScrolled = useCallback(() => {
    syncScrolled(headerRef.current, 0);
  }, []);
  // The reader card comes in when opened; its header shares the list bar's reading direction.
  const box = useRef<HTMLElement>(null);
  const headerLayer = useRef<HTMLDivElement>(null);
  const sheet = mode === "sheet";
  // The task's checklist and automation runs stand with its details: the side column beside the middle column, the
  // details tab of a phone's sheet. A reader with its own tabs and neither beside it shows them over History.
  const detailsOverHistory = tabs && !sheet;
  const inlinePlace = inline?.place ?? null;
  const handlesUrlView = inline?.handlesUrlView ?? false;
  const placing = useRef<string | null>(null);
  const { reset: resetHeader, rebase: rebaseHeader } = useReaderHeaderAway(headerLayer, content, open && sheet,
    `${open}/${task?.id}/${pane}/${shownPath ?? ""}`, placing);
  const { retry: retryReading, noteScroll } = useReaderRestoration(content, open && !inlinePlace, task?.id, pane, shownPath, detail?.id, viewSettled, resetHeader, clearScrolled, placing);
  useLayoutEffect(() => {
    if (!inlinePlace) return;
    content.current?.scrollTo(0, 0);
    clearScrolled();
    resetHeader();
  }, [inlinePlace, resetHeader, clearScrolled]);
  useEffect(() => {
    const area = content.current;
    if (!open || !area) return;
    const stopRead = subscribeScroll(area, (_target, top) => {
      if (!inlinePlace) noteScroll(top);
    }, "read");
    const stopEdge = headerRef.current ? watchScrollEdge(area, headerRef.current) : undefined;
    return () => { stopRead(); stopEdge?.(); };
  }, [open, inlinePlace, noteScroll]);
  useStickyHeads(content, open);
  // Every pane holds a row pressed in it where it was pressed; History's reports are its only rows held besides.
  useReaderReportPosition(content, open ? `${task!.id}/${pane}` : null, placing, rebaseHeader);
  useWheelBack(box, open);
  // The URL's task still being looked up: the reader stands where it stood, waiting for it (`AwaitedSurface`).
  const awaited = useViewStore(readerShows);
  const follow = openTaskLink;
  // Kept while `follow` is: the viewer reads its document again only when what it read changes.
  const renderProse = useCallback((words: string) => <MarkdownBody text={words} task={null} onFollow={follow} />, [follow]);
  // The same keyed panel survives moving through a task still being looked up.
  const shownTask = useRef(task);
  if (task) shownTask.current = task;
  const family = reader.open && shownTask.current && <ReaderPanel key="related" task={shownTask.current} onFollow={follow} />;
  if (!open || !task) return <>
    {awaited && <ReadRetryContext value={retryReading}>
    <ReaderCardContext value={null}>
    <ReaderStatusPeopleContext value={people}><ReaderFrame sheet={mode === "sheet"} whole={whole}><AwaitedSurface address={awaited} mode={mode} /></ReaderFrame></ReaderStatusPeopleContext>
    </ReaderCardContext>
    </ReadRetryContext>}{family}{sitting}</>;

  const walking = reader.turnSequence || isTurnSequenceNavigation();
  // A task named here is the reader's next step, on a phone too: `follow`.
  // Whether a finger may carry this card sideways (ReaderSwipe): its content then leaves the browser only up and down and
  // pinching. Declared here, on the content that lasts from card to card, so moving on to the next card, or an update
  // of this one, never lets go of it and takes it back: each change of it restyles all the content holds.
  const swipeable = !completed && !inlinePlace && pane === 'task' && task.state !== 'held';
  const wide = looksWide(shownPath);
  const header = <ReaderHeader ref={headerRef} task={task} mode={mode} onFollow={follow} walking={walking} pane={pane} />;
  // Why the user's turn came, answered here: Continue and Retry go to the coordinator; Stop reports directly.
  const turn = titleTurn(task);
  const notes = turn && <p className="my-type-close text-sm text-turn"><TurnReason turn={turn} task={task} cause={failureCause(task, people)} /></p>;
  // What it shows being read again flows along the rule under the task's head (title and tabs), standing in for
  // that rule as the screen's line does for the feed. It goes with the rule when that is scrolled away; each task's
  // reads are its own. The line shows a refresh of readable content. Before content arrives, the placeholder or
  // retry button shows the wait.
  const shownRead = !(presentation.kind === "written" && !detail) && (pane === "task" ? !!reports && history.display : !!detail);
  const reading = shownRead && <ReaderReadingLine key={task.id} root={root} taskId={task.id} reports={pane === "task"} />;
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
      {/* Keep the reading layout when a completion card or the catalog covers it, and expose only the visible surface. */}
      <div className="contents" inert={completed || coveredByCatalog} aria-hidden={completed || coveredByCatalog || undefined}>
      <div ref={readArea} data-reading-header="shown" className="reader-reading relative flex min-h-0 flex-1 flex-col">
        <div ref={headerLayer} data-reader-header="shown" data-input-view={task.id} className="reader-heading relative flex-none bg-lit">
          <StandingGrip />{header}
          <ResponsibleSection task={task} /><MoveSection task={task} />
        </div>
      {/* Under the head: the reports, and a diff or a file the URL names over them while the reader takes the screen (UrlViewer). */}
      <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={content} data-sheet-scroll data-reader-content data-phone-reading-content={inline && (inlinePlace || pane !== "task") ? "" : undefined} style={{ touchAction: swipeable ? "pan-y pinch-zoom" : undefined }}
        onPointerDownCapture={() => cancelWorkAfterSend()} onClickCapture={() => cancelWorkAfterSend()}
        className={`reader-content min-h-0 flex-1 overflow-auto px-4 py-2 text-base [overflow-wrap:anywhere] narrow:px-3`}>
        {/* Every pane stands under the task's title and its tabs (ReaderEntries), which scroll with it. */}
        <div data-head-title className={`relative -mx-4 -mt-2 mb-2 border-b border-rule pb-1 narrow:-mx-3 narrow:px-3 ${COLUMN.title}`}>
          <ReaderTitle id={task.id} title={task.title} titleRef={titleRef} /><OriginLine task={task} detail={detail} />
          {inline ? inline.render(task, pane) : tabs && <ReaderEntries task={task} detail={detail} pane={pane} />}
          <ReaderPanelSlot />{!inlinePlace && notes}
          <span data-reader-divider aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-full" />{reading}</div>
        <div hidden={!!inlinePlace} data-reading-column={wide ? "wide" : ""} data-held-hidden={hidden || undefined} inert={hidden} aria-hidden={hidden || undefined}
          className={cn(!wide && COLUMN.body, hidden && "invisible")}>
        <ReaderBody headingFirst={headingFirst} measuredTask={!hidden && detail?.id === task.id ? task.id : null}>
        {/* A History read back too far to read again whole keeps what it showed, and offers its newest events instead. */}
        {pane === "task" && historyWindowRefused(history.error) && <Message data-read-failure tone="error" size="line" title={problemText(history.error)}
          action={{ label: t("reportFeed.jumpToLatest"), run: () => moveHistoryToLatest(client, root, task.id) }} />}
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
            : <LiveReaderPeople id={task.id}>{detailsOverHistory && <TaskAutomationRuns taskId={ready.id} />}<ReportFeed key={task.id} task={ready} people={people} onFollow={follow} waitFrom={waitFrom} first={first} checklistBar={detailsOverHistory} ownsUrl={showUrlViewer} /></LiveReaderPeople>}
        </>}</Loadable>}
        </ReaderBody>
        </div>
        <SheetScrollRoom />
      </div>
      {showUrlViewer && !handlesUrlView && <UrlViewer task={task} renderProse={renderProse} onFollow={follow} />}
      </div>
      </div>
      {!completed && <HoldKey task={task} />}
      {/* The reader owns Change state and Done, drawn in the conversation's row over its input. */}
      <TaskActions task={task} phone={sheet} />
      </div>
      {/* The reader owns the check catalog when it is outside the three-column workspace's center pane. */}
      {(sheet || tabs) && <CheckCatalogLayer task={task.id} />}
    </aside>
    <ReaderSwipe key={task.id} task={task} box={box} reading={readArea} content={content} className={mode === "embedded" ? "absolute inset-0" : readerBox(mode)} enabled={swipeable} />
  </>;
  return <>
    <ReadRetryContext value={retryReading}>
    <ReaderCardContext value={card}>
    <ReaderStatusPeopleContext value={people}><ReaderFrame sheet={sheet} whole={whole}><OpeningForm value={formRef}>{surface}</OpeningForm></ReaderFrame></ReaderStatusPeopleContext>
    </ReaderCardContext>
    </ReadRetryContext>
    {family}
    {sitting}
  </>;
}

function ReaderBody({ headingFirst, measuredTask, children }: { headingFirst: boolean; measuredTask: string | null; children: ReactNode }) {
  const [shown, setShown] = useState(!headingFirst);
  // A switch or a restored entry can take over while the initial heading is up.
  if (!headingFirst && !shown) setShown(true);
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

/** Isolates refresh-status subscriptions so background fetch flips never redraw the Reader surface. */
const ReaderReadingLine = memo(function ReaderReadingLine({ root, taskId, reports }: { root: string; taskId: string; reports: boolean }) {
  const refreshing = useTaskRefreshing(root, taskId, reports);
  return <ReadingLine reading={refreshing} className="absolute inset-x-0 top-full z-1" />;
});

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
  return <SheetControlContext value={sheet ? { ...control, whole } : null}>
    <BottomSheetFrame ref={control.frame} whole={whole} on={sheet} style={sheet ? { zIndex: 20 } : undefined}>{children}</BottomSheetFrame>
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
