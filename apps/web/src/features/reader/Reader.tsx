import { UrlViewer } from "./viewer/Viewer";
import { LazyAutomationWindow } from "@/features/automations/lazy";
import { endTime } from '@/features/telemetry/count';
import { useObserveRead } from "@/state/read-store";
import { useAnswerCueLifetime } from "./answer-cue";
import { ReaderSwipe } from './swipe-answer';
import { CardBehind } from './next-card';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { useComposedRefs } from "radix-ui/internal";
import { useTranslation } from "react-i18next";
import { openTaskLink } from "@/state/bootstrap";
import { closeReaderStep, readerReturns } from "@/state/history-step";
import { LiveReaderPeopleContext, ReaderStatusPeopleContext, useHomeList, useLiveReaderPeople, useReaderPeople, useTaskDetail, useTaskHistoryDisplay, useReaderTask, useWorkspaceInfo } from "@/data/queries";
import type { Task, TaskDetail } from "@/data/types";
import { historyWindowRefused } from "@/data/history-resource";
import { useQuery } from "@tanstack/react-query";
import { AwaitedLookup } from "./AwaitedLookup";
import { failureCause, taskSetup, titleTurn } from "@/domain/lead";
import { OpeningForm, focusOpeningForm, useOpeningFocus } from "@/lib/opening-focus";
import { useDialogStore, type OpenInput } from "@/state/dialog-store";
import { readerOpenedByPress, storedReaderAddress, useViewStore } from "@/state/view-store";
import { ResponsibleSection } from "@/features/forms/ResponsibleInputs";
import { MoveSection } from "@/features/forms/MoveInputs";
import { HoldKey } from "./HoldKey";
import { ReaderTitle } from "./ReaderTitle";
import { TaskActions } from "./TaskActions";
import { FrameButtons, READER_HEAD_PANE, ReaderHeader, readerHeadBox } from "./ReaderHeader";
import { OriginLine } from "./OriginLine";
import { ReportFeed } from "./ReportFeed";
import { COLUMN } from "./reading-column";
import { MarkdownBody } from "./MarkdownBody";
import { DEFAULT_SCHEMA, renderContext, userTurn, type TaskValues } from "@alpacawork/contract";
import { useFieldCatalog } from "@/data/fields";
import { shownCatalog } from "@/domain/field-display";
import { Message } from "@/components/ui/message";
import { Button } from "@/components/ui/button";
import { problemText } from "@/features/forms/problem-text";
import { Loadable, ReadFailure, ReadNote, ReadRetryContext, useKeptWhileWaiting } from "@/components/ui/loadable";
import { useConnection } from "@/data/connection";
import { useOfflineShown } from "@/data/reach";
import { useOpeningWait } from "@/data/read-scheduler";
import { turnResources } from "@/data/turns";
import { cn } from "@/lib/utils";
import { hidesHeldContent } from "./ReaderReadState";
import { useViewerEntry, ViewerEntryId } from "./viewer/reading";
import { openingHeaderRoom, useReaderHeaderAway } from "./reader-header-away";
import { subscribeScroll } from "@/lib/scroll-hub";
import { syncScrolled, watchScrollEdge } from "@/lib/scroll-edge";
import { useStickyHeads } from "./sticky-heads";
import { useWheelBack } from "./wheel-back";
import { useReaderReportPosition } from "./reading-position";
import { cancelWorkAfterSend } from "./work-after-send";
import { useReaderRestoration } from "./reading-restoration";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TaskReadingLine } from "./TaskReadingLine";
import { TaskSetupNotice, TaskSetupQuestionContext, TurnReason } from "./TurnReason";
import { EmptyDeck, ReaderOperationStatus, useDeckEmptied, useMoveOn, useReadNext, useReaderReads } from "./NextQuestion";
import { ReaderCardContext, useReaderShelf, useShowCard, useSitting, type ReaderCard, type Shelf } from "./next-question";
import { SheetScrollRoom } from "@/components/ui/bottom-sheet";
import { PreservedSurface } from "@/components/ui/preserved-surface";
import { useHistoryShowing, useInboxStore } from "@/features/inbox/state";
import { SHEET_SURFACE, StandingGrip, TaskSheet, useSheetControl } from "./TaskSheet";
import { measureScrollGutter } from "@/lib/scroll-gutter";

export type ReaderMode = "sheet" | "embedded";

/** The reader has one newest-first report column; an inline surface on a phone stands in its place. */
/**
 * History's work cards read live activity (usePeopleFor). The other panes use the reader's steady status.
 */
function LiveReaderPeople({ id, children }: { id: string; children: ReactNode }) {
  return <LiveReaderPeopleContext value={useLiveReaderPeople(id)}>{children}</LiveReaderPeopleContext>;
}

/** Which surrounding reader chrome is active: visible history-only column or hidden background history mount. */
export type ReaderChrome = "history" | "background";

/** Optional inline details/item surface mounted under the reader title (used by the phone sheet). */
export type ReaderInline = {
  /** Non-null while an inline details or opened-item view replaces History inside the reader. */
  place: string | null;
  /** True while the item panel renders the URL's view target in place of UrlViewer. */
  handlesUrlView: boolean;
  /** Inline content whose folds keep their place within the visible scroll range. */
  foldFlow?: RefObject<HTMLElement | null>;
  /**
   * Renders the inline body under the task title, and its tab row into `head`, the end of the reader's head: the row
   * leaves and comes back with the head. `reading` is the task's reading line (TaskReadingLine) while an inline view is
   * shown, for the row's bottom edge.
   */
  render: (task: Task, reading: ReactNode, head: HTMLElement | null) => ReactNode;
};

type ReaderTaskTab = { owner: string };

export function Reader({ mode, chrome = "history", inline, children, deskHistory, taskTab }: {
  mode: ReaderMode; chrome?: ReaderChrome; inline?: ReaderInline; children?: ReactNode; deskHistory?: { showUrlViewer: boolean }; taskTab?: ReaderTaskTab;
}) {
  return <div data-inbox-center className={mode === "sheet" ? "contents" : "relative flex min-h-0 min-w-0 flex-1 flex-col"}>
    <ReaderWindow mode={mode} chrome={chrome} inline={inline} deskHistory={deskHistory} taskTab={taskTab} />
    {children}
  </div>;
}

/** The one window of the reader (a phone's sheet), on a task or an automation: going from one to the other, it stays. */
function ReaderWindow({ mode, chrome, inline, deskHistory, taskTab }: {
  mode: ReaderMode; chrome: ReaderChrome; inline?: ReaderInline; deskHistory?: { showUrlViewer: boolean }; taskTab?: ReaderTaskTab;
}) {
  // All of what it shows, not only which: its reading's step is read in the same drawing as the place in it.
  const automation = useViewStore((state) => taskTab ? null : state.automation), entry = useViewerEntry();
  const onAddress = useViewStore(state => !taskTab || state.reader.open && state.selected === taskTab.owner);
  const surfaceShown = chrome !== "background";
  const { t } = useTranslation("reader");
  const selected = useViewStore((state) => taskTab?.owner ?? state.selected);
  const people = useReaderPeople(selected);
  const readerOpen = useViewStore((state) => !!taskTab || state.reader.open);
  const turnSequence = useViewStore((state) => state.reader.turnSequence);
  const task = useReaderTask(selected);
  const completed = useDeckEmptied(task?.id);
  const open = readerOpen && !!task;
  const openingInput = useDialogStore(state => state.dialog?.kind === "input" && state.dialog.taskId === selected ? state.dialog : null);
  const { titleRef, formRef } = useFocusOnOpen(open && onAddress, openingInput);
  // Each opening on a task is a card of its own: an answer started on an earlier one does not move this one.
  // Opening by hand the task whose card says every question was answered (it was the last one, held or answered here)
  // begins a new card on it.
  const cardVersion = useSitting(state => state.cardVersion);
  // Row availability may briefly change while a direct write moves it between live and finished caches.
  // Only navigation owns an opening; publishing a write must not create a new card or clear completion.
  const card = useMemo(() => !taskTab && readerOpen && selected ? { taskId: selected } : null, [taskTab, readerOpen, selected, cardVersion]);
  const sheet = mode === "sheet";
  const sitting = !taskTab && <ReaderSitting key="sitting" card={card} taskId={task?.id} byHand={!turnSequence} />;
  // The row shows the header at once; the body waits for the opened view (body, log, files, requests).
  const detailRead = useTaskDetail(open ? task : undefined, true);
  const { assessment } = detailRead;
  // A view held from before the user's turn says nothing about the Task now: no question of it, and nothing read.
  const stale = useOpeningWait(state => state.stale && state.task === task?.id);
  const detail = stale ? undefined : detailRead.detail;
  const sizedCard = useRef<ReaderCard | null>(null);
  // History can have a pending question even while the task's status reports a placement problem.
  const projectedQuestion = !!task?.userQuestionId || userTurn(task?.ball ?? null)?.reason === "question";
  const pendingQuestions = detail?.userQuestions;
  const waitingQuestion = !!task && task.state !== "held" && (projectedQuestion || !!pendingQuestions?.length);
  // Size the phone reader once per opening. The first question read can arrive after the task's header.
  useLayoutEffect(() => {
    if (!sheet || !card || sizedCard.current === card || (!waitingQuestion && pendingQuestions == null)) return;
    sizedCard.current = card;
    const { reader, view, event, setReaderWhole } = useViewStore.getState();
    // `summary` stays set under an item opened over it; only the summary itself in view keeps the sheet's own height.
    const summaryInView = reader.summary && view === null;
    // Gone back to, or read again, it stands as tall as it was left.
    const chosen = readerOpenedByPress({ reader }) ? reader.whole : reader.whole !== undefined;
    if (waitingQuestion && !chosen && reader.pane === "task" && !summaryInView && !event) setReaderWhole(true);
  }, [card, sheet, waitingQuestion, pendingQuestions]);
  // Navigation may precede the personal checkpoint. A currently visible, qualified reader owns that later observation.
  useObserveRead(task?.id, !!(open && assessment.project && detail && detail.id === task?.id));
  const content = useRef<HTMLDivElement>(null);
  // Where the card is read, its head over the reports: a sideways finger anywhere on it swipes the card (ReaderSwipe).
  const readArea = useRef<HTMLDivElement>(null);
  // The reader card comes in when opened; its header shares the list bar's reading direction.
  const box = useRef<HTMLElement>(null);
  // The URL's task still being looked up: the reader stands where it stood, waiting for it (`AwaitedSurface`).
  const awaited = useViewStore(state => taskTab?.owner ?? storedReaderAddress(state));
  const framed = (shows: string, card: ReaderCard | null, content: ReactNode) => <>
    <ReaderCardContext value={card}>
    <ReaderStatusPeopleContext value={people}><ReaderFrame sheet={sheet} shows={shows}>{content}</ReaderFrame></ReaderStatusPeopleContext>
    </ReaderCardContext>
    {sitting}
  </>;
  if (automation) return framed(automation.id, null, <ViewerEntryId value={entry}><LazyAutomationWindow id={automation.id} mode={mode} /></ViewerEntryId>);
  if (!open || !task) return awaited ? framed(awaited, null, <AwaitedSurface address={awaited} mode={mode} />) : <>{null}{sitting}</>;

  const inlinePlace = inline?.place ?? null;
  // A task named here is the reader's next step, on a phone too: `follow`.
  // Whether a finger may carry this card sideways (ReaderSwipe): its content then leaves the browser only up and down and
  // pinching. Declared here, on the content that lasts from card to card, so moving on to the next card, or an update
  // of this one, never lets go of it and takes it back: each change of it restyles all the content holds.
  const swipeable = !taskTab && !completed && !inlinePlace && task.state !== 'held';
  const surface = <>
    <ReaderOperationStatus />
    <CardBehind />
    <aside
      ref={box}
      aria-label={t("reader.label")}
      data-reader-mode={mode}
      data-reader-task={task.id}
      data-window=""
      data-held={task.state === "held" || undefined}
      className={readerBox(mode)}
    >
      <EmptyDeck taskId={task.id} />
      {/* Keep the reading layout when a completion card covers it, and expose only the visible surface. */}
      <div className="contents" inert={completed} aria-hidden={completed || undefined}>
      <PreservedSurface shown={surfaceShown}>
        <ReaderSurface
          task={task}
          mode={mode}
          showUrlViewer={surfaceShown && onAddress}
          deskOwnsView={!!taskTab || deskHistory?.showUrlViewer === false}
          inDeskTab={!!taskTab}
          inline={inline}
          people={people}
          detailRead={detailRead}
          swipeable={swipeable}
          titleRef={titleRef}
          box={box}
          readArea={readArea}
          content={content}
        />
      </PreservedSurface>
      {!completed && <HoldKey task={task} />}
      {/* The reader owns Change state and Done, drawn in the conversation's row over its input. */}
      <TaskActions task={task} phone={sheet} waitingQuestion={waitingQuestion} />
      </div>
    </aside>
    <PreservedSurface shown={surfaceShown}>
      <ReaderSwipe key={task.id} task={task} box={box} reading={readArea} content={content} className={mode === "embedded" ? "absolute inset-0" : readerBox(mode)} enabled={swipeable} />
    </PreservedSurface>
  </>;
  return framed(task.id, card, <OpeningForm value={formRef}>{surface}</OpeningForm>);
}

type TaskDetailRead = ReturnType<typeof useTaskDetail>;

/**
 * The reading surface itself (header, scrollport, report column, URL viewer). Mounted inside `PreservedSurface`
 * so hiding History behind another desktop tab preserves DOM, scroll position, and React state while suspending
 * all reading observers, scroll listeners, and live subscriptions.
 */
function ReaderSurface({
  task, mode, showUrlViewer, deskOwnsView, inDeskTab, inline, people, detailRead,
  swipeable, titleRef, box, readArea, content,
}: {
  task: Task;
  mode: ReaderMode;
  showUrlViewer: boolean;
  deskOwnsView?: boolean;
  inDeskTab?: boolean;
  inline?: ReaderInline;
  people: ReturnType<typeof useReaderPeople>;
  detailRead: TaskDetailRead;
  swipeable: boolean;
  titleRef: RefObject<HTMLHeadingElement | null>;
  box: RefObject<HTMLElement | null>;
  readArea: RefObject<HTMLDivElement | null>;
  content: RefObject<HTMLDivElement | null>;
}) {
  const { t } = useTranslation("reader");
  const { detail, assessment, fetching, viewSettled } = detailRead;
  useAnswerCueLifetime(task.id, "task");
  const root = useWorkspaceInfo((info) => info.root);
  const history = useTaskHistoryDisplay(root, task.id);
  // History alone says whether the task has a checklist. Observe the same Query the feed will use before mounting rows.
  const checklist = useQuery({ ...turnResources.checklist(root, task.id, history.checklist), notifyOnChangeProps: ["data", "error", "isFetchedAfterMount"] });
  const waiting = useRef({ key: "", from: 0, first: false });
  const opening = JSON.stringify([root, task.id]);
  if (waiting.current.key !== opening) waiting.current = { key: opening, from: performance.now(), first: !history.display };
  const { from: waitFrom, first } = waiting.current;
  const unavailable = useOfflineShown();
  // A cached History can open from the task row. A new History waits for its view and known checklist in the same region.
  // Retrying after the first result keeps the History that already appeared.
  const readAwaited = useOpeningWait((state) => state.task === task.id);
  const initialPending = !unavailable && (
    readAwaited
    || (!history.display && !history.error && !detailRead.query.isError)
    || (first && detailRead.query.isPending)
    || (history.checklist !== undefined && !checklist.data && !checklist.error && !checklist.isFetchedAfterMount)
  );
  const reports = useMemo(() => detail ?? (history.display ? rowDetail(task) : undefined), [detail, task, history.display]);
  // What was read is shown as its group's assessment allows; the held DOM stays mounted either way.
  const offline = useConnection((state) => state.offline);
  const hidden = hidesHeldContent(assessment, fetching, !!detail) && !reports;
  // Read away from the top, the head is ruled off from what passes under it via data-scrolled (no React state).
  const headerRef = useRef<HTMLElement>(null);
  const syncHeaderScrolled = useCallback((scrolled: boolean) => {
    syncScrolled(headerRef.current, scrolled ? 1 : 0);
  }, []);
  const headerLayer = useRef<HTMLDivElement>(null);
  const sheet = mode === "sheet";
  const [openingRoom] = useState(() => sheet ? openingHeaderRoom() : undefined);
  const inlinePlace = inline?.place ?? null;
  const historyShown = !inlinePlace;
  const handlesUrlView = inline?.handlesUrlView ?? false;
  const placing = useRef<string | null>(null);
  const placeKey = `${task.id}/task/`;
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
  const scroller = useComposedRefs<HTMLDivElement>(content, measureScrollGutter);
  useWheelBack(box, !inDeskTab);
  const follow = openTaskLink;
  // Kept while `follow` is: the viewer reads its document again only when what it read changes.
  const renderProse = useCallback((words: string) => <MarkdownBody text={words} task={null} onFollow={follow} />, [follow]);
  const header = <ReaderHeader ref={headerRef} task={task} mode={mode} onFollow={follow} inDeskTab={inDeskTab} />;
  // Why the user's turn came, answered here: Continue and Retry go to the coordinator; Stop reports directly.
  const turn = titleTurn(task);
  const setup = taskSetup(task);
  const notes = setup === "blocking" ? <div className="my-type-close text-sm"><TaskSetupNotice blocking /></div>
    : !setup && turn && <div className={cn("my-type-close text-sm", turn.reason === "failed" ? "text-error" : "text-turn")}>
      <TurnReason turn={turn} task={task} cause={failureCause(task, people)} />
    </div>;
  // Until the column can draw something of this task (its History, or the words said in its place), it goes on as the
  // column of the task before, reading place and all, for the wait every region shares.
  const column: ReadingColumnView = { task, people, detailRead, historyError: history.error, reports, offline, hidden,
    opening, waitFrom, first, initialPending, unavailable, ownsUrl: showUrlViewer, viewSettled };
  const view = detailRead.query;
  const written = detailRead.presentation.kind === 'written' && !detail;
  const drawable = written || unavailable && !reports && !view.isFetching || !initialPending && (!!reports || view.isError);
  const before = useKeptWhileWaiting(drawable ? column : null, opening, each => each.opening);
  const shownColumn = before.busy && before.kept || column;
  const [inlineHead, setInlineHead] = useState<HTMLElement | null>(null);
  // An inline view puts the task's reading line under its tab row.
  const reading = <TaskReadingLine key={task.id} taskId={task.id} pane="task" />;

  return <div ref={readArea} data-reading-header="shown" className="reader-reading relative flex min-h-0 flex-1 flex-col">
    <div ref={headerLayer} data-reader-header="shown" data-input-view={task.id} className="reader-heading relative flex-none bg-surface narrow:absolute narrow:inset-x-0 narrow:top-0 narrow:z-1">
      <StandingGrip />{header}
      {inline && <div ref={setInlineHead} className="relative" />}
      <ResponsibleSection task={task} /><MoveSection task={task} />
      {historyShown && history.positioned && !historyWindowRefused(history.error) && <div className="flex justify-end px-pane">
        <Button type="button" variant="quiet" onClick={() => useInboxStore.getState().moveHistoryTo(task.id, { kind: 'latest' })}>
          {t("reportFeed.jumpToLatest")}
        </Button>
      </div>}
    </div>
    {/* Under the head: the reports and whatever the URL opens above them in UrlViewer. */}
    <div className="relative flex min-h-0 flex-1 flex-col" style={openingRoom}>
      <div ref={scroller} data-sheet-scroll data-reader-content style={{ touchAction: swipeable ? "pan-y pinch-zoom" : undefined }}
        onPointerDownCapture={() => cancelWorkAfterSend()} onClickCapture={() => cancelWorkAfterSend()}
        className="min-h-0 flex-1 overflow-auto py-2 text-base scroll-gutter [overflow-wrap:anywhere] narrow:pt-[calc(var(--reader-header-h,0px)+--spacing(2))]">
        {/* The title scrolls with what the reader shows. */}
        {/* In a desk pane the title has more room under it. A failed read standing for the whole column brings its own room. */}
        <div data-head-title className={`relative -mt-2 mb-2 narrow:mt-0 border-b border-line pb-1 has-[+[data-reading-column]>[data-message-size=region]]:mb-0 in-data-inbox-center-pane:pb-3 ${COLUMN.title}`}>
          <ReaderTitle id={task.id} title={task.title} titleRef={titleRef} /><OriginLine task={task} detail={detail} />
          {inline?.render(task, inlinePlace && reading, inlineHead)}
          {!inlinePlace && notes}
          <span data-reader-divider aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-full" />{!inlinePlace && reading}
        </div>
        <TaskSetupQuestionContext value={setup === "aside" ? task.userQuestionId : undefined}>
          <PreservedSurface shown={!inlinePlace}>
            <ReadingColumn
              {...shownColumn}
              waitOver={before.waited}
              content={content}
              placing={placing}
              resetHeader={resetHeader}
              rebaseHeader={rebaseHeader}
              onStart={syncHeaderScrolled}
            />
          </PreservedSurface>
        </TaskSetupQuestionContext>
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

/** Everything of one task the reading column draws from: it changes task as a whole. */
type ReadingColumnView = {
  task: Task;
  people: ReturnType<typeof useReaderPeople>;
  detailRead: TaskDetailRead;
  historyError: unknown;
  reports: TaskDetail | undefined;
  offline: boolean;
  hidden: boolean;
  opening: string;
  waitFrom: number;
  first: boolean;
  initialPending: boolean;
  unavailable: boolean;
  ownsUrl: boolean;
  viewSettled: boolean;
};

/**
 * The reading column's body and its scroll/anchor ownership. Wrapped in `PreservedSurface` so hiding History behind
 * either a desktop tab or a phone inline details/item view preserves DOM and scroll position while suspending live
 * subscriptions, MutationObservers, and ResizeObservers through one Owner.
 */
function ReadingColumn({
  task, people, detailRead, historyError, reports, offline, hidden,
  opening, waitFrom, first, initialPending, unavailable, ownsUrl, viewSettled,
  waitOver, content, placing, resetHeader, rebaseHeader, onStart,
}: ReadingColumnView & {
  waitOver: boolean;
  content: RefObject<HTMLDivElement | null>;
  placing: RefObject<string | null>;
  resetHeader: () => void;
  rebaseHeader: () => void;
  onStart: (scrolled: boolean) => void;
}) {
  const { t } = useTranslation("reader");
  const follow = openTaskLink;
  useHistoryShowing(task.id);
  const ownsHistoryImage = useViewStore(state => ownsUrl && state.reader.pane === "task");
  const { detail, failure, query: view, presentation, retry: retryRead } = detailRead;
  const { retry: retryReading, noteScroll } = useReaderRestoration(content, true, task.id, "task", null, detail?.id, viewSettled, resetHeader, onStart, placing);
  useEffect(() => {
    const area = content.current;
    if (!area) return;
    return subscribeScroll(area, (_target, top) => noteScroll(top), "read");
  }, [content, noteScroll]);
  const column = useRef<HTMLDivElement>(null);
  // What was held of this Task is withheld until it is read again (useOpeningWait), so the placeholder takes its place
  // at once: fading in from nothing, it would leave the column empty.
  const withheld = useOpeningWait(state => state.stale && state.task === task.id);
  const standing = waitOver || withheld;
  // History holds a row pressed in it where it was pressed; the reports are its only rows held besides.
  // Pass our own `column` ref (attached before child layout effects run) so `useReaderReportPosition` finds
  // `[data-reader-content]` on the very first layout pass before paint.
  useReaderReportPosition(column, `${task.id}/task/`, placing, rebaseHeader);

  return <ReadRetryContext value={retryReading}>
    <div ref={column} data-reading-column="" data-held-hidden={hidden || undefined} inert={hidden} aria-hidden={hidden || undefined}
      className={cn(COLUMN.body, hidden && "invisible")}>
        {/* A History read back too far to read again whole keeps what it showed, and offers its newest events instead. */}
        {historyWindowRefused(historyError) && <Message data-read-failure tone="error" size="line" title={problemText(historyError)}
          action={{ label: t("reportFeed.jumpToLatest"), run: () => useInboxStore.getState().moveHistoryTo(task.id, { kind: 'latest' }) }} />}
        {presentation.kind === 'written' && !detail ? <>
          <WrittenContext fields={presentation.earlier?.values.fields ?? DEFAULT_SCHEMA} values={presentation.document.values as TaskValues} onFollow={follow} />
          {offline ? <ReadNote kind="absent" /> : view.isError ? <ReadFailure error={view.error} retry={retryRead} /> : <RegionSkeleton shape="reports" />}
        </> : unavailable && !reports && !view.isFetching ? <ReadNote kind="absent" />
        : <Loadable readKey={opening} initialPending={initialPending} waitOver={standing} query={{ ...view, ...(reports && { isPending: false, isError: false }), data: reports, refetch: retryRead }} skeleton={<RegionSkeleton shape="reports" waitFrom={waitFrom} standing={standing} />} empty={null}>{(ready) => <>
        <MeasureRead taskId={!hidden && detail?.id === task.id ? task.id : null} />
        {/* One rule for every pane drawn: what is shown stays (a held view, or History before its view), and above it the
            view's state is said in one place: offline with no view held, or its last read failed, with a way to read it again. */}
        {offline && !detail ? <ReadNote kind="absent" /> : failure ? <ReadFailure error={failure} retry={retryRead} /> : null}
        <LiveReaderPeople id={task.id}><ReportFeed key={task.id} task={ready} people={people} onFollow={follow} waitFrom={waitFrom} first={first} ownsUrl={ownsHistoryImage} /></LiveReaderPeople>
        </>}</Loadable>}
    </div>
  </ReadRetryContext>;
}

function MeasureRead({ taskId }: { taskId: string | null }) {
  useEffect(() => { if (taskId) endTime("task", taskId); }, [taskId]);
  return null;
}

/**
 * The reader's sitting, kept beside what it draws: which questions it goes on through and what it reads ahead follow
 * the home list and the list's rows, and none of those changes redraws the reader.
 */
function ReaderSitting({ card, taskId, byHand }: { card: ReaderCard | null; taskId: string | undefined; byHand: boolean }) {
  // A card opened on a row of Your turn or Hold goes on through that shelf's questions, as the home list sections them.
  const section = useHomeList().rows.find((row) => row.taskId === taskId)?.section;
  // What stopped stands among the waiting rows (listedSections).
  const shelf: Shelf | null = section === "error" ? "review" : section === "review" || section === "held" ? section : null;
  const order = useReaderShelf(card, shelf);
  useMoveOn(order.waiting);
  useReaderReads();
  useShowCard(card, shelf, byHand, order);
  useReadNext(card, order.waiting);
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
    className={readerBox(mode)}>
    <StandingGrip />
    <header {...sheet?.grip} className={`${readerHeadBox(mode)} border-line`}>
      <div data-reader-head-row className={`flex min-w-0 items-center justify-end text-xs text-muted ${READER_HEAD_PANE}`}>
        <FrameButtons />
      </div>
    </header>
    {/* A message standing for the whole column brings its own room above. */}
    <div ref={measureScrollGutter} data-sheet-scroll className="min-h-0 flex-1 overflow-auto py-2 scroll-gutter has-[>[data-reading-column]>[data-message-size=region]]:pt-0">
      <div data-reading-column className={COLUMN.body}>{!offline ? <AwaitedLookup address={address} reason={{ kind: "task_lookup_unavailable" }} skeleton={<RegionSkeleton shape="reports" />} />
        : <ReadNote kind="absent" />}</div>
      <SheetScrollRoom />
    </div>
  </aside>;
}

/** The phone's reader stands in the page's sheet. On a wider screen the window is the same element, with no sheet round it. */
function ReaderFrame({ sheet, shows, children }: { sheet: boolean; shows: string; children: ReactNode }) {
  const whole = useViewStore((state) => state.reader.whole === true);
  const setWhole = useViewStore((state) => state.setReaderWhole);
  const rising = useViewStore(readerOpenedByPress);
  return <TaskSheet on={sheet} whole={whole} onWhole={setWhole} onClose={closeReaderStep} shows={shows} returns={readerReturns} rising={rising}>{children}</TaskSheet>;
}

export function readerBox(mode: ReaderMode) {
  // The reader is the column read in: its head, title and History stand on its words' line (pane-read).
  return cn("group/reader pane-read", mode === "sheet"
    ? SHEET_SURFACE : "relative flex h-full w-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface");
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
