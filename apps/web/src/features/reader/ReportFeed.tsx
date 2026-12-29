import { openReaderFile } from "../inbox/state";
import { ReaderCardFrame } from "./ReaderCardFrame";
import { DayHead } from "./DayHead";
import { cn } from "@/lib/utils";
import { wholeLinesHeight } from "@/lib/use-line-clip";
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { orderRecordWords } from './StartOrder';
import { readQuery } from '@/data/read-model';
import { moveHistory } from '@/data/history-resource';
import { holdHistory, type HistoryReader, type HistoryWindow } from '@/data/history-window';
import { historyCursor } from '@alpacawork/contract';
import { deliverableReference } from '@alpacawork/contract/report-media';
import { taskStatement } from '@alpacawork/contract/coordinator';
import { answerBodyFiles } from "@/features/coordinator/MessageFiles";
import { markdownMedia, markdownMediumId, parseDeliverableMediumId } from "@/domain/markdown";
import { decideOf } from "@/domain/questions";
/* Hallmark · component: report feed · genre: modern-minimal · theme: existing app tokens
 */
import { createContext, memo, useCallback, useContext, useEffect, useId, useInsertionEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode, useDeferredValue } from "react";
import { TaskSetupNotice, TaskSetupQuestionContext } from "./TurnReason";
import { followAway, followReference, noteReaderRows, readerHistoryPosition } from "@/state/reader-position";
import { HandedLine, useHandOver } from "@/components/ui/hand-over";
import { useRestoringReading } from "./reading-restoration";
import { useStagedCount } from "./staged-count";
import { usePeopleFor, usePeopleStatusFor, useTaskHistory } from "@/data/queries";
import { sameItems } from "@/data/workspace-store";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { compareHistoryEvents, inGallery, reportEmbed, toldByWork, type TurnHead, type TurnWork as TurnWorkDTO } from "@alpacawork/contract";
import type { LivePlacementDTO, LiveRunActivityDTO, LiveRunDTO, HistoryCrewDTO, LiveWorkingTurnDTO, TaskHistoryDTO } from "@alpacawork/contract/control";
import { Button } from "@/components/ui/button";
import { PendingRegion } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { beforeWork } from "@/domain/before-work";
import { causeReason, limitName } from "@/domain/run-labels";
import { Bar, WaitFrom } from "@/components/ui/skeleton";
import { ON_RAIL, TimelineMark } from "@/components/ui/timeline-mark";
import { TONE } from "@/components/ui/tone";
import { Icon, type IconName } from "@/components/ui/icon";
import { CapCentred, TextMark } from "@/components/ui/text-mark";
import { CopyButton } from "@/components/ui/copy-button";
import { taskFileUrl } from "@/data/task-file-url";
import { useLiveTurnStart, useTaskNames, useWorkspaceInfo, useWriteDisabled, useReadState, useHistoryOnItsWay } from "@/data/queries";
import { resources } from "@/data/resources";
import { usePageSentinel } from "@/data/page-sentinel";
import type { TaskDetail } from "@/data/types";
import { sendingOnTask, useWriteIntentStore } from "@/data/write-intent";
import { isCurrentWait } from "@/domain/pending-report";
import { FINISH_MARK, firstReportMedia, isInstruction, reportEvent, reportTone, turnRecord, type ReportEvent } from "@/domain/report-events";
import { endAgents, type EndAgent, type EndAgentName } from "@/domain/end-agent";
import { firstReportLine, previewWords, recordHeading } from "@/domain/report-labels";
import { answerLine, closedSaysAll, historyRows, namesRecipient, namesUnmetRecipient, rowGround, rowTargets, sameRow, sameValue, type HistoryRow, type NameEnd, type RowOutcome, type RowGround } from "@/domain/history-rows";
import { crewOf, type PeopleIndex } from "@/domain/people";
import { atWork, isWorking, type AtWork, type ChildWork } from "@/domain/working";
import { isMedia } from "@/domain/task-files";
import { calendarDays, sameCalendarDay } from "@/domain/time";
import { useToday } from "@/state/clock";
import { agentModelName, modelLabel, peopleAgentNames, placementAgentLabel, runAgentLabel, samePeopleAgentNames, visibleAgentNames, type ModelName } from "@/domain/agent-label";
import { useActivityText, useDuration } from "@/features/people/labels";
import { StepList, WorkLine, stepCount, useRunSteps } from "@/features/people/RunSteps";
import { tookSteps } from "@alpacawork/contract/run";
import { AgentLabel } from "@/features/people/AgentLabel";
import { ContextMeter } from "@/features/people/ContextMeter";
import { sameForFeed } from "@/domain/people";
import { reportCopy, taskCopy, textClip } from "@/lib/clipboard";
import { finishedBy } from "@/domain/tasks";
import { eventKey, logKey, type HistoryEvent } from "@/domain/history";
import { duration, reducedMotion, useFadeIn, newsAbove, useListMotion } from "@/lib/motion";
import { pickVisibleCandidates } from "@/lib/visible-rows";
import { useHistoryEvent } from "@/state/history-event";
import { useDialogStore } from "@/state/dialog-store";
import { useViewStore } from "@/state/view-store";
import { MarkdownBody, type GalleryImage, type ReadGallery, type MarkdownTask } from "./MarkdownBody";
import { ensureDeliverableSlidesLoaded, resolveCachedDeliverableSlides, type ParsedDeliverableRef } from "./deliverable-data";
import {
  deliverableFrameKey,
  DeliverableOverrideStore,
  DeliverableOverrideStoreContext,
  questionChoiceKey,
  questionNoteKey,
  reportNoteKey,
} from "./markdown-gallery";
import { splitAutomationInputNote } from "@alpacawork/contract/automation";
import { RecordPassMarks, TaskPassMarks, UnrecordedPassMarks } from "@/features/automations/PassMarks";
import { HandedInput } from "@/features/automations/RunInput";
import { fenceLabel } from "./embeds";
import { drawNear, useNearRows } from "./near-rows";
import { UrlImageSlider } from "./ImageSlider";
import { ReportBody } from "./ReportBody";
import { ReplySlip, TaskSlip } from "@/features/coordinator/HandoffLines";
import { carriesAnswer, feedTurns, isWaitingReview, meetAbove, replyKey, sameRows, turnEnd, turnRail, waitingTurnForWork, type FeedTurn, type RailPlace as TurnPlace, type Told } from "@/domain/history-turns";
import type { Flow } from "@/domain/flow";
import { EVERYONE, HeldVerdicts, held, LastLiveTurn, TurnWork, useTakenAsIs, WORK_TRAY, WorkingSince, type TurnWorkProps } from "./turns/TurnWork";
import { useTurnWords } from "./turns/turn-words";
import { tokenText } from "@/domain/tokens";
import { CARD_HOVER, CARD_PRESS, CARD_ROW, LiveFlow, LiveOutcome, MoreRow, partAim, personKey, CardEnd, WorkingSection, useLiveTurn, type LiveTurn } from "./turns/LiveWork";
import { HasWorkingRows, TaskPeople, WorkingView } from "./working-context";
import { collectTurnHeads, turnHeadSpan, useTaskTurnIndex, useTurnChecks } from "./turns/turn-checks";
import { TaskChecklist } from "./turns/Checklist";
import { useFeedWordSet } from "./turns/task-facts";
import { HistoryTurnTrigger } from "./turns/HistoryTurnTrigger";
import { turnJumpTarget } from "./turns/turn-jump-target";
import { HeldCheckFold, PastTurnCheckFooter, QuestionTurnChecks, ReviewDoneTurnChecks, WorkingTurnChecks } from "./turns/TurnChecks";
import { ClosedQuestion, FeedTask, FeedWaitingActions } from './WaitingReportActions';
import { questionReports } from '@/domain/question-reports';
import { reviewReports } from '@/domain/review-reports';
import { AttachmentCards } from "./Attachments";
import { splitAttachments } from "@/domain/attachments";
import { TaskAbout, type ContextTask } from "./TaskAbout";
import { MediaThumb } from "./TaskMedia";
import { ReadFailure, ReadNote } from "@/components/ui/loadable";
import { useConnection } from "@/data/connection";
import { AgentNames, DayBase, FeedWords, historyRecordHeading, Today, useFeedClock, useFeedWords } from "./feed-context";
import { lightRow, scrollReport, startOf } from "./scroll-report";
import { openInboxCheck, shownHistoryMove, useInboxStore } from "@/features/inbox/state";
import { cancelWorkAfterSend, showWorkAfterSend } from "./work-after-send";
import { askArrival, heldReport, keepPressedRow, readFrom, restoreClampedScroll, takePut } from "./reading-position";
import { readerEventElement } from "./reader-event";
import { useSurfaceReveal } from "@/components/ui/preserved-surface";
import { DisclosureBody, DisclosureChevron, DisclosureRow, MORE_LINE, onArrival } from "@/components/ui/disclosure";
import { watchCut } from "@/lib/words-cut";
import { FeedChosenContext, FeedChosenStore, FeedTurnKey, groupReplySlips, isRowOpened, openSlips, slipRecords, useReplySlipsOpen, useRowChosen, useTurnLiveDisclosure, useTurnWorkChosen } from "./feed-chosen";
import { HISTORY_INSET } from "@/components/ui/reading";

/** A report: its row opens as the one card open, the newest standing open until one is pressed. A member's words are worked on, not reported. */
const isCard = (report: ReportEvent) => !!(report.mark || report.userQuestion) && report.author?.kind !== "member";
/** A quiet record that can stand open when no story is present. Shared with window protection. A dialogue stands with the Coordinator's reply. */
/** A row says more open than who it was between: its words, a note, a question, causes, its repeats. Only such a row stands open unpressed. */
const saysMore = (row: HistoryRow) => Boolean(row.report.description || row.report.note || row.report.question || row.report.causes?.length || row.sameTitle || row.older.length);
const canStand = (report: ReportEvent) => !report.mark && !report.changed && !!report.description
  && ((report.by !== undefined && (isInstruction(report) || report.kind === "answer")) || report.kind === "dialogue");

const questionInBody = (report: ReportEvent) => report.note?.description ? undefined : report.question;
const waitingCheckRecord = (turn: Pick<FeedTurn, "above">) =>
  turn.above.find(row => questionInBody(row.report) || isWaitingReview(row));

/** Reserve one text line. The preview can use the head's bottom padding without making short rows taller. */
const FEED_THUMB = "block h-6 self-start pl-2";

/** How far ahead of its end History is read. */
const AHEAD = 800;
/** The first paint includes a screen of rail places, even if one turn contains all of them. */
const FIRST_SCREEN_PLACES = 18;
/** Remaining off-screen rail places mount in frame-budget chunks so opening a long History never blocks one frame. */
const CHUNK_PLACES = 16;

type HistoryGalleryEntry =
  | { kind: "slide"; image: GalleryImage }
  | { kind: "deliverable"; rowKey: string; reportKey: string; occurrence: number; caption?: string; ref: ParsedDeliverableRef };

/**
 * Walks every Markdown body rendered in History (note, report body, and user-question choices/notes) in reading order.
 * Parses Markdown once into a reusable plan so deliverable query cache updates never re-parse History text.
 */
function buildHistoryGalleryPlan(
  reports: ReportEvent[],
  taskId: string,
  files: TaskDetail["files"],
  questions: TaskDetail["questions"],
  t: TFunction<"reader">,
): HistoryGalleryEntry[] {
  const galleryFiles = new Map<string, TaskDetail["files"][number]>();
  for (const file of files) if (isMedia(file.name) && !galleryFiles.has(file.name)) galleryFiles.set(file.name, file);
  const entries: HistoryGalleryEntry[] = [];

  const visitBody = (
    each: ReportEvent,
    key: string,
    description: string,
    { allowAttachments, allowAnswerFiles }: { allowAttachments: boolean; allowAnswerFiles: boolean },
  ) => {
    // Attachments follow the Markdown words in the open row and have their own occurrences after the embeds.
    const sent = allowAttachments && isInstruction(each) ? splitAttachments(description, taskFileUrl(each.taskId, "")) : null;
    const media = [...markdownMedia(sent?.words ?? description)];
    if (sent) {
      let occurrence = media.filter(item => item.kind === "file").length;
      for (const file of sent.files) if (file.media)
        media.push({ kind: "file", occurrence: occurrence++, path: file.path, alt: file.name });
    }
    // A coordinator answer's kept copies stand for the local files it links to, as its body draws them.
    const published = allowAnswerFiles && each.answerFiles
      ? answerBodyFiles({ id: each.answerFiles.requestId, answerFiles: each.answerFiles.files }) : undefined;
    for (const medium of media) {
      if ("source" in medium) {
        entries.push({
          kind: "slide",
          image: { id: markdownMediumId(key, medium), reportKey: key, rowKey: each.key, path: "", src: "", source: medium.source, alt: fenceLabel(t, medium) },
        });
        continue;
      }
      const { path, alt } = medium;
      if (medium.kind === "file") {
        const ref = deliverableReference(path);
        if (ref) {
          entries.push({ kind: "deliverable", rowKey: each.key, reportKey: key, occurrence: medium.occurrence, caption: alt, ref });
          continue;
        }
      }
      const id = markdownMediumId(key, medium);
      const copy = published?.find(file => file.path === path);
      if (copy) {
        if (copy.src && isMedia(copy.name)) entries.push({ kind: "slide", image: { id, reportKey: key, rowKey: each.key, path, alt, src: copy.src } });
        continue;
      }
      const embed = reportEmbed(path);
      if (!embed || !inGallery(embed.kind)) continue;
      const safe = embed.path;
      const sourceId = each.sourceTaskId ?? taskId;
      const file = sourceId === taskId ? galleryFiles.get(safe) : undefined;
      if (sourceId === taskId && !file) continue;
      entries.push({ kind: "slide", image: { id, reportKey: key, rowKey: each.key, path: safe, alt, src: taskFileUrl(sourceId, safe, file?.revision) } });
    }
  };

  for (const each of reports) {
    if (each.note?.description) visitBody(each, reportNoteKey(each.key), each.note.description, { allowAttachments: false, allowAnswerFiles: false });
    if (each.description) visitBody(each, each.key, each.description, { allowAttachments: true, allowAnswerFiles: true });
    if (!each.note?.description) {
      const asked = each.question
        ? questions.find(q => q.id === each.question && q.destination.kind === "user")
        : each.kind === "question" && each.askedTo === "user"
          ? questions.find(q => q.id === each.id && q.destination.kind === "user" && q.state !== "open")
          : undefined;
      if (asked) {
        for (const q of decideOf(asked.decide)) {
          for (const choice of q.choices) {
            if (choice.text) visitBody(each, questionChoiceKey(each.key, q.n, choice.answer), choice.text, { allowAttachments: false, allowAnswerFiles: false });
          }
          if (q.note) visitBody(each, questionNoteKey(each.key, q.n), q.note, { allowAttachments: false, allowAnswerFiles: false });
        }
      }
    }
  }
  return entries;
}

function materializeHistoryGallery(
  plan: readonly HistoryGalleryEntry[],
  root: string,
  queryClient: QueryClient,
  overrides: DeliverableOverrideStore,
  t: TFunction<"reader">,
): GalleryImage[] {
  const images: GalleryImage[] = [];
  for (const entry of plan) {
    if (entry.kind === "slide") {
      images.push(entry.image);
      continue;
    }
    const slides = resolveCachedDeliverableSlides(entry.ref, {
      key: entry.reportKey,
      occurrence: entry.occurrence,
      caption: entry.caption,
      root,
      queryClient,
      override: overrides.get(deliverableFrameKey(entry.reportKey, entry.occurrence)),
      t,
    });
    for (const slide of slides) images.push({ ...slide, reportKey: entry.reportKey, rowKey: entry.rowKey });
  }
  return images;
}

/** Re-renders the open URL slider when cached deliverable queries or inline mode overrides change. */
function useDeliverableGalleryRefresh(
  active: boolean,
  queryClient: QueryClient,
  overrides: DeliverableOverrideStore,
): void {
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!active) return;
    const stopCache = queryClient.getQueryCache().subscribe(event => {
      if (event.query.queryKey[0] === "deliverables") refresh();
    });
    const stopOverrides = overrides.subscribe(refresh);
    return () => {
      stopCache();
      stopOverrides();
    };
  }, [active, queryClient, overrides]);
}

/**
 * `waitFrom`: when the wait for this feed began (the task or pane opened), so its placeholders keep that wait's time.
 * `first`: nothing of it was held then, so what is drawn takes a placeholder's place.
 */
type FeedProps = { task: TaskDetail; people: PeopleIndex; onFollow: (id: string) => void; waitFrom?: number; first?: boolean; ownsUrl?: boolean };
export const ReportFeed = memo(function ReportFeed(props: FeedProps) {
  const root = useWorkspaceInfo(info => info.root);
  const taskId = props.task.id;
  const key = resources.history(root, taskId).queryKey;
  const history = useTaskHistory(root, taskId);
  const historyRead = useReadState(key);
  const onItsWay = useHistoryOnItsWay(root, taskId);
  const historyQuery = readQuery(useQueryClient(), key);
  const offline = useConnection(state => state.offline);
  const heldPages = historyRead.assessment.display ? history.data?.pages : undefined;
  const [mounted] = useState(() => performance.now());
  return <Feed {...props} waitFrom={props.waitFrom ?? mounted} history={history} historyRead={historyRead} historyQuery={historyQuery}
    heldPages={heldPages} offline={offline} waiting={onItsWay && !offline} />;
}, (a, b) => a.task === b.task && a.onFollow === b.onFollow && a.ownsUrl === b.ownsUrl && sameForFeed(a.people, b.people, a.task.id)
  && samePeopleAgentNames(a.people, b.people));

/** What History draws of the Task, read at different times and drawn as one. */
type FeedFacts = {
  task: TaskDetail; people: PeopleIndex;
  /** The people the rows ask who is at work (TaskPeople), the Tasks under this one with them. */
  status: PeopleIndex;
  turnStart: ReturnType<typeof useLiveTurnStart>;
  /** The work going on: this Task's people in the card (atWork) and the Tasks under it at work. */
  rows: AtWork[]; work: ChildWork[];
  pages: HistoryWindow[] | undefined;
  reveal: ReturnType<typeof useSurfaceReveal>; historyQuery: ReturnType<typeof readQuery>;
};
/**
 * The longest History stands as drawn (reads of a History that keeps changing may never catch up with it, and what has
 * arrived is shown then), and how long after the person's own write it still waits for nothing.
 */
const HISTORY_HOLD_MS = 3000;
const placementOf = (row: AtWork) => row.placementId;
const childOf = (work: ChildWork) => work.id;
/** The rows as drawn, each as it is now: none comes or goes, and its latest words and times go on. */
function drawnRows<T>(shown: T[], now: T[], key: (row: T) => string): T[] {
  const latest = new Map(now.map(row => [key(row), row]));
  const rows = shown.map(row => latest.get(key(row)) ?? row);
  return sameItems(rows, shown) ? shown : rows;
}
/**
 * The record, its Runs and History arrive one after another, and one event drawn as each arrives moves the column
 * several times. While the History the record asks for is on its way, what is drawn stays whole (but for drawnRows);
 * it is then let go in one. A feed just opened, shown again or with no History yet waits for nothing.
 * Nor does anything wait after the person's own write (`sending`): what they did is shown as it arrives, whichever of
 * the answer, the record and History comes first, for as long as anything is ever held.
 */
function useDrawnTogether(current: FeedFacts, waiting: boolean, sending: boolean): FeedFacts {
  const [overdue, setOverdue] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setOverdue(true), HISTORY_HOLD_MS);
    return () => { clearTimeout(timer); setOverdue(false); };
  }, [waiting]);
  const [shown, setShown] = useState(current);
  const [wrote, setWrote] = useState(sending);
  if (sending && !wrote) setWrote(true);
  useEffect(() => {
    if (sending || !wrote) return;
    const timer = setTimeout(() => setWrote(false), HISTORY_HOLD_MS);
    return () => clearTimeout(timer);
  }, [sending, wrote]);
  let next = current;
  if (waiting && !sending && !wrote && !overdue && shown.pages && shown.reveal === current.reveal && shown.historyQuery === current.historyQuery
    && shown.task.id === current.task.id) {
    const rows = drawnRows(shown.rows, current.rows, placementOf), work = drawnRows(shown.work, current.work, childOf);
    next = rows === shown.rows && work === shown.work ? shown : { ...shown, rows, work };
  }
  if (next !== shown) setShown(next);
  return next;
}
type FeedSourceProps = Omit<FeedBodyProps, "pages" | "liveTurnStart"> & { waiting: boolean };
/**
 * A long feed follows an update in a render a key can interrupt (https://react.dev/reference/react/useDeferredValue);
 * while it follows, a render of the feed alone draws no row again (RecordRow). Reached by props and not by a store, so
 * the update can be deferred. Activity redraws the card of the work going on alone (FeedBody's props stay).
 */
function Feed({ task, people, waiting, ...rest }: FeedSourceProps) {
  const { history, historyRead, historyQuery, heldPages, offline } = rest;
  const root = useWorkspaceInfo(info => info.root);
  const taskId = task.id;
  const reveal = useSurfaceReveal();
  const everyone = usePeopleFor(taskId, true), status = usePeopleStatusFor(taskId), turnStart = useLiveTurnStart(taskId);
  const current = useMemo((): FeedFacts => ({ task, people, status, turnStart, ...atWork(taskId, everyone),
    pages: heldPages, reveal, historyQuery }), [task, people, status, turnStart, taskId, everyone, heldPages, reveal, historyQuery]);
  const sending = useWriteIntentStore(state => sendingOnTask(state.entries, root, taskId));
  const together = useDrawnTogether(current, waiting, sending);
  const deferred = useDeferredValue(together);
  // Ordinary updates can draw later. Install live-work changes and reveal catch-up synchronously.
  const drawn = together.pages && deferred.pages && deferred.reveal === together.reveal && deferred.historyQuery === together.historyQuery
    && deferred.task.id === together.task.id && deferred.pages[0]?.at === together.pages[0]?.at
    && deferred.pages[0]?.live === together.pages[0]?.live ? deferred : together;
  const scope = JSON.stringify([root, taskId]);
  const lastLive = useLastLiveTurn(scope, drawn.pages?.[0]?.live);
  const [unfolded, setUnfolded] = useState(() => unfoldedBelow.has(scope));
  const [unfoldedFor, setUnfoldedFor] = useState(scope);
  if (unfoldedFor !== scope) { setUnfoldedFor(scope); setUnfolded(unfoldedBelow.has(scope)); }
  const unfold = useCallback((next: boolean) => {
    if (next) unfoldedBelow.add(scope); else unfoldedBelow.delete(scope);
    setUnfolded(next);
  }, [scope]);
  const view = useMemo(() => ({ rows: drawn.rows, work: drawn.work, unfolded, unfold }), [drawn.rows, drawn.work, unfolded, unfold]);
  return <LastLiveTurn.Provider value={lastLive}>
    <HasWorkingRows.Provider value={drawn.rows.length > 0 || drawn.work.length > 0}>
      <TaskPeople.Provider value={drawn.status}><WorkingView.Provider value={view}>
        <FeedBody {...rest} history={history} historyRead={historyRead} heldPages={heldPages} offline={offline}
          task={drawn.task} people={drawn.people} liveTurnStart={drawn.turnStart} pages={drawn.pages} />
      </WorkingView.Provider></TaskPeople.Provider>
    </HasWorkingRows.Provider>
  </LastLiveTurn.Provider>;
}
type FeedBodyProps = FeedProps & {
  history: ReturnType<typeof useTaskHistory>;
  historyRead: ReturnType<typeof useReadState>;
  historyQuery: ReturnType<typeof readQuery>;
  heldPages: HistoryWindow[] | undefined;
  pages: HistoryWindow[] | undefined;
  liveTurnStart: ReturnType<typeof useLiveTurnStart>;
  offline: boolean;
};
const FeedBody = memo(function FeedBody({ task, people, onFollow, waitFrom, first, ownsUrl = true, history, historyRead, historyQuery, heldPages, pages, liveTurnStart, offline }: FeedBodyProps) {
  const { t } = useTranslation("reader");
  const root = useWorkspaceInfo(info => info.root);
  const queryClient = useQueryClient();
  const words = useFeedWordSet();
  const historyMove = useInboxStore(shownHistoryMove(task.id));
  const turnJump = historyMove?.target.kind === 'turn' ? historyMove.target : null;
  const requestedMove = useRef(0);
  const landedMove = useRef(0);
  const picked = useHistoryEvent(state => state.picked?.taskId === task.id ? state.picked.key : null);
  const imageId = useViewStore(state => state.image);
  const [deliverableOverrides] = useState(() => new DeliverableOverrideStore());
  useDeliverableGalleryRefresh(!!imageId, queryClient, deliverableOverrides);
  // Every row opens and closes on its own, a report's card as any other: pressed or named rows, each until pressed again.
  // They are kept in the step with where the reader stands (reader-position's rows), so the step shown again
  // (Back, Forward, a reload) lays them out as they were read. Unpressed, the newest report stands open, or what stands
  // in its place until one comes.
  const [chosenStore] = useState(() => new FeedChosenStore(task.id));
  useEffect(() => {
    noteReaderRows(task.id, chosenStore.snapshot());
    return chosenStore.subscribe(() => noteReaderRows(task.id, chosenStore.snapshot()));
  }, [task.id, chosenStore]);
  const heldFolds = useRef<Set<readonly string[]>>(new Set());
  const holdFoldKeys = useCallback((keys: readonly string[]) => {
    heldFolds.current.add(keys);
    return () => { heldFolds.current.delete(keys); };
  }, []);
  const jumps = useRef(0);
  // The row a jump lands on lights as a row pointed at does, for the tint from when it is reached: each jump its
  // own, so a second press on the same link lights it again, and travel of any length leaves it lit as long.
  const [flash, setFlash] = useState<{ key: string; jump: number; landed: boolean } | null>(null);
  const event = useViewStore(state => state.event);
  const bottom = useRef<HTMLDivElement>(null);
  // A feed drawn afresh draws a screen of rows first and mounts the rest in chunks across frames once that is painted:
  // the rest are below the screen, and drawing every remaining row in one commit stalled the frame. One opened at a row
  // (a link, a time mark, a picture) draws them all at once, as it goes to that row, and so does one coming back to
  // where it was read below its top. Until the rest are down, History is still being read.
  const [openingAll] = useState(() => !!(picked ?? event ?? imageId) || (readerHistoryPosition(task.id)?.scroll ?? 0) > 0), held = !!pages;
  const restoring = useRestoringReading(task.id);
  // A failed page's row leaves with the rows that replace it, or a reader at the end is moved up as the column shrinks between them.
  const failure = useDeferredValue(history.isError ? history.error : null);
  // So does the shape of an older page: it stands until the rows read take its place.
  const readingOlder = useDeferredValue(history.isFetchingNextPage);
  // The server's History, one row per record and newest first (the task's own and what it sees of its children): this
  // only says how each looks. A page read again after a write brings a record once more; it is drawn once.
  const named = useMemo(() => {
    const named = new Map<string, NonNullable<TaskHistoryDTO["tasks"]>[string]>();
    pages?.forEach(page => {
      for (const [id, task] of Object.entries(page.tasks ?? {})) named.set(id, task);
    });
    return named;
  }, [pages]);
  const events = useMemo(() => {
    const events = new Map<string, HistoryEvent>();
    pages?.forEach(page => page.events.forEach(event => events.set(eventKey(event), event)));
    return events;
  }, [pages]);
  // The list is read for the Tasks this History names alone (their titles and parents): a change to any other row, or
  // a Run's activity, rebuilds no row here.
  const namedIds = useMemo(() => {
    const ids = new Set<string>([task.id, ...(task.parent ? [task.parent] : [])]);
    for (const event of events.values()) {
      ids.add(event.taskId);
      if (event.author?.kind === "parent") ids.add(event.author.taskId);
      if (event.kind === "question" && event.askedTo && event.askedTo !== "user") ids.add(event.askedTo);
      if (event.dependencies) for (const id of [...event.dependencies.after, ...event.dependencies.previous]) ids.add(id);
    }
    for (const [id, each] of named) { ids.add(id); if (each.parentId) ids.add(each.parentId); }
    return [...ids].sort();
  }, [events, named, task.id, task.parent]);
  const everyName = useTaskNames(namedIds, false), shownName = useTaskNames(namedIds, true);
  // A failed Run still waiting for a decision can be closed from its row: only which of this History's Runs those are.
  const reviewRuns = useMemo(() => [...events.values()].filter(event => event.kind === "error"
    && people.runs.get(event.id)?.state === "needs_review").map(event => event.id).join(" "), [events, people.runs]);
  // Who stood at each end, as the rows say it: only placements and Runs of the Tasks this History names.
  const crewPeople = useAgentFacts(people, namedIds);
  const { id, state, ball, rowFacts, userQuestions, userReviews } = task;
  const { position, kind } = rowFacts;
  const turn = turnRecord(task), finished = finishedBy(task)?.id;
  const reports = useMemo(() => {
    const waiting = new Set(reviewRuns.split(" "));
    const recordTask = { id, state, ball, rowFacts: { position, kind }, userQuestions, userReviews };
    const finish = finished && logKey(id, finished);
    const ordered = [...events.values()].sort(compareHistoryEvents);
    const ranks = new Map<string, number>();
    for (let at = 0; at < ordered.length; at++) ranks.set(eventKey(ordered[at]!), at);
    return reviewReports(questionReports(ordered.filter(event => !toldByWork(event)).map(event => {
      const said = reportEvent(event, taskId => taskId === id ? turn : null);
      const words = event.dependencies ? orderRecordWords(event.dependencies, id => everyName.get(id)?.title
        ?? named.get(id)?.title, t) : null;
      // The server's own continuation past a usage limit is said by that fact, in the reader's language, not by its body.
      const auto = event.autoResumed ? { text: t("ui:resume.autoResumed"), description: t("ui:resume.autoResumed") } : null;
      const report = words ? { ...said, ...words } : auto ? { ...said, ...auto } : said;
      // A failed Run that still waits for a decision on it can be closed from its row.
      return report.key === finish ? { ...report, finish: true }
        : report.kind === "error" && waiting.has(event.id) ? { ...report, runId: event.id } : report;
    }), recordTask), recordTask).map(report => isCurrentWait(recordTask, report) ? { ...report, currentWait: true } : report).sort((a, b) => b.at.localeCompare(a.at) || (ranks.get(a.key) ?? Infinity) - (ranks.get(b.key) ?? Infinity) || b.key.localeCompare(a.key));
  }, [events, id, state, ball, position, kind, userQuestions, userReviews, turn, finished, reviewRuns, everyName, named, t]);
  // Who each Task a row names is: the page says, finished Tasks too, and the live index is there for a page that does not.
  // Who stood at each end, when its record does not say: the placements and their Runs, the live ones and those each
  // page brings of the Tasks it names (end-agent).
  const agentAt = useMemo(() => {
    const crews: (readonly [string, HistoryCrewDTO])[] = [];
    for (const page of pages ?? []) {
      for (const [id, each] of Object.entries(page.tasks ?? {})) if (each.crew) crews.push([id, each.crew]);
    }
    return endAgents(crewPeople, crews);
  }, [pages, crewPeople]);
  const rows = useMemo(() => {
    const taskOf = (id: string) => {
      return named.get(id) ?? shownName.get(id);
    };
    // A Task right below its project has no parent Task: what it reports goes to you.
    return historyRows(reports, { id: task.id, parentId: task.parent }, taskOf, agentAt);
  }, [reports, named, shownName, task.id, task.parent, agentAt]);
  const targets = useMemo(() => rowTargets(rows), [rows]);
  const agentNames = useMemo(() => {
    const known: ModelName[] = [...peopleAgentNames(people)];
    for (const page of pages ?? []) for (const task of Object.values(page.tasks ?? {})) {
      if (!task.crew) continue;
      for (const run of task.crew.runs) known.push(agentModelName(run.modelId, run.effort, run.agent));
      for (const placement of task.crew.placements) known.push(agentModelName(null, null, placement.profileKey));
    }
    const names: string[] = [];
    const addFlow = (end: HistoryRow["flow"]["to"]) => {
      if (end?.profileKey && end.modelId !== undefined) known.push(agentModelName(end.modelId, end.effort, end.profileKey));
    };
    for (const row of rows) {
      if ("own" in row.name) {
        if (row.name.own.agent) names.push(row.name.own.agent);
      } else for (const end of row.name.ends) if (end.agent) names.push(end.agent);
      addFlow(row.flow.from);
      addFlow(row.flow.to);
    }
    return visibleAgentNames(names, known);
  }, [people, rows, pages, t]);
  const liveWorkingTurn = pages?.[0]?.live ?? null;
  const heads = useMemo(() => collectTurnHeads(pages), [pages]);
  const told = useMemo((): Told[] => [...events.values()].flatMap(event => toldByWork(event) ? [{ key: eventKey(event), at: event.at, turn: event.turn!.key, ...(event.kind === "request" ? { request: event.id } : { run: event.runId }) }] : []), [events]);
  const drawnTurns = useRef<FeedTurn[]>([]);
  const everyTurn = useMemo(() => feedTurns(rows, heads, told, drawnTurns.current), [rows, heads, told]);
  drawnTurns.current = everyTurn;
  /** The turn the work going on is for: the live projection's active turn when known, else the newest live work turn in History. */
  const liveTurn = liveWorkingTurn
    ? everyTurn.find(turn => turn.key === liveWorkingTurn.key) ?? null
    : everyTurn.find(turn => turn.head?.live && (turn.work.length > 0 || turn.told.length > 0 || turn.passed.size > 0 || turn.asks.some(row => row.report.kind !== "dialogue"))) ?? null;
  const hasWorkingRows = useContext(HasWorkingRows);
  // Its work is in the card: with nothing else of it read yet, it has no place among the turns.
  const placed = useMemo(() => liveTurn && !liveTurn.above.length && !liveTurn.asks.length && hasWorkingRows ? null : liveTurn, [liveTurn, hasWorkingRows]);
  const turns = useMemo(() => placed === liveTurn ? everyTurn : everyTurn.filter(turn => turn !== liveTurn), [everyTurn, placed, liveTurn]);
  const days = useMemo(() => feedDays(turns), [turns]);
  const selfFlow = useMemo((): Flow => { const owner = { party: "self", taskId: task.id, role: "owner" } as const; return { from: owner, to: owner }; }, [task.id]);
  const activePlaced = hasWorkingRows ? placed?.key : undefined;
  const layout = useMemo(() => buildFeedLayout(days, activePlaced, selfFlow), [days, activePlaced, selfFlow]);
  const totalPlaces = useMemo(() => countLayoutPlaces(layout), [layout]);
  // Until its turn is drawn the card stands at the top of History, but not over a question or review waiting on you that
  // the work going on asked: it stands under that one's turn, as turnRail places it once its turn is drawn.
  const askedNow = useMemo(() => {
    if (placed || !hasWorkingRows) return null;
    const from = liveWorkingTurn?.head.from ?? liveTurn?.head?.from ?? liveTurnStart?.from;
    return waitingTurnForWork(turns, rows, from);
  }, [placed, hasWorkingRows, liveWorkingTurn, liveTurn, liveTurnStart, turns, rows]);
  const arriving = useRef<HTMLDivElement>(null);
  // Whether the column is too narrow for a row to say two ends' agents (PartyTag) is said once, on the feed
  // (data-feed-tight), from its one width: a query of the column's width by each row made every scroll's style slower.
  // It is first drawn as the last feed measured: corrected after the first layout, every row's style is worked out twice.
  // Only the observer changes it from there, so the attribute keeps the value it was mounted with in React's eyes.
  const [tightAtMount] = useState(() => lastFeedTight);
  useLayoutEffect(() => {
    const feed = arriving.current;
    if (!feed) return;
    const resized = new ResizeObserver(([entry]) => {
      const { width } = entry!.contentRect;
      const tight = width < TIGHT_FEED;
      feed.toggleAttribute("data-feed-tight", tight);
      // A feed with no box (its reader hidden) says nothing of the width the next one opens at.
      if (width > 0) lastFeedTight = tight;
    });
    resized.observe(feed);
    return () => resized.disconnect();
  }, []);
  // What its first screen still waits for (a turn's work, the figures) is the rest of the same wait; what a scroll brings later is its own.
  const opening = useRef(first), waitOf = useCallback(() => opening.current ? waitFrom : undefined, [waitFrom]);
  useEffect(() => { opening.current = false; }, []);
  // Short feeds and older pages already fit without staging; longer first screens advance one chunk per committed frame.
  // Toggling an already-drawn row writes `event` too; only an unmounted target (or jump/image/restoration) flushes the rest at once.
  const { limit: placeLimit, partial } = useStagedCount({
    total: totalPlaces,
    initial: FIRST_SCREEN_PLACES,
    chunk: CHUNK_PLACES,
    active: held,
    all: openingAll || restoring || !!(picked ?? imageId) || !!historyMove || (pages?.length ?? 0) > 1,
    needsAll: current => !!event && !layoutHasEvent(sliceLayout(layout, current), event),
  });
  const catchingUp = pages !== heldPages || partial;
  const today = useToday();
  const shown = useMemo(() => rows.map(row => row.report), [rows]);
  // Parse History Markdown media once per report/file/question change; materialize cached deliverable slides on demand.
  const historyGalleryPlan = useMemo(
    () => buildHistoryGalleryPlan(reports, task.id, task.files, task.questions, t),
    [reports, task.id, task.files, task.questions, t],
  );
  const readGallery = useCallback(
    () => materializeHistoryGallery(historyGalleryPlan, root, queryClient, deliverableOverrides, t),
    [historyGalleryPlan, root, queryClient, deliverableOverrides, t],
  );
  const committedGallery = useRef(readGallery);
  useLayoutEffect(() => { committedGallery.current = readGallery; }, [readGallery]);
  const gallery = useCallback(() => committedGallery.current(), []);
  const activeGallery = imageId ? readGallery() : null;
  // What a row draws of its Task, held while those stay the same by value: the rest of it (its state, ball, usage,
  // hash, or freshly allocated empty arrays from refetches) changes without altering any row. Answering reads FeedTask.
  const rowTask = useStableRowTask(task);
  const acquiringHistory = catchingUp || history.isPending || history.isFetching;
  const historyReady = !!pages && !acquiringHistory;
  // Held rows can restore a reading position after a failed refresh. The failed read leaves the target lookup open.
  const historySearch = acquiringHistory ? "reading"
    : history.isError ? "failed" : history.hasNextPage ? "older" : "end";
  const activeImage = activeGallery?.find(item => item.id === imageId);
  // Ask at acquisition time: scrolling and disclosures supply facts without another render or Query write.
  const needed = useRef<HistoryReader>(() => undefined);
  needed.current = incoming => {
    const area = feedList.current?.closest<HTMLElement>('[data-reader-content]');
    // Read ahead of its end, a History no longer than that keeps what it read: cut, its end would ask for it again.
    if (area && (area.scrollTop > 0 || area.scrollHeight <= area.clientHeight + AHEAD)) return { kind: 'all' };
    const activeRowKey = activeImage?.rowKey ?? activeImage?.reportKey;
    const kept = new Set([picked, event, activeRowKey].filter((key): key is string => !!key));
    const feed = feedList.current;
    const viewport = area?.getBoundingClientRect();
    if (feed && viewport && viewport.height > 0) {
      const candidateRows = [...feed.querySelectorAll<HTMLElement>('li[data-report-key], li[data-reply-of]')];
      for (const row of pickVisibleCandidates(feed, candidateRows, viewport.top, viewport.bottom)) {
        kept.add(row.dataset.reportKey ?? row.dataset.replyOf!);
      }
    }
    collectChosenKept(layout, chosenStore.snapshot(), kept);
    for (const keys of heldFolds.current) for (const key of keys) kept.add(key);
    // A row is held through the oldest record it stands for.
    for (const row of rows) if (kept.has(row.key)) for (const each of row.older) kept.add(each.key);
    // Losing the default story must not unfold a quiet row that is currently visible in its place.
    if (firstReport && (standingCandidate && kept.has(standingCandidate.key)
      || incoming.some(each => canStand(reportEvent(each, id => id === task.id ? turnRecord(task) : null))))) kept.add(firstReport.key);
    let floor: string | undefined;
    for (const page of pages ?? []) for (const each of page.events) {
      if (!kept.has(eventKey(each))) continue;
      const cursor = historyCursor(each);
      if (floor === undefined || cursor < floor) floor = cursor;
    }
    return floor === undefined ? undefined : { kind: 'through', cursor: floor };
  };
  useLayoutEffect(() => historyQuery && holdHistory(historyQuery, incoming => needed.current(incoming)), [historyQuery]);

  useEffect(() => {
    // Only the surface the URL shows decides that an image it does not hold is gone.
    if (!ownsUrl || !imageId || activeImage) return;
    const parsed = parseDeliverableMediumId(imageId);
    if (parsed) {
      const match = historyGalleryPlan.find(
        (entry): entry is Extract<HistoryGalleryEntry, { kind: "deliverable" }> =>
          entry.kind === "deliverable" && entry.reportKey === parsed.key && entry.occurrence === parsed.occurrence,
      );
      if (match) {
        const waiting = ensureDeliverableSlidesLoaded(match.ref, {
          root,
          queryClient,
          override: deliverableOverrides.get(`${parsed.key}:${parsed.occurrence}`),
        });
        if (waiting) return;
      }
    }
    if (historySearch === "older") void history.fetchNextPage();
    else if (historySearch === "end") useViewStore.getState().setImage(null);
  }, [ownsUrl, imageId, activeImage, activeGallery, historyGalleryPlan, root, queryClient, deliverableOverrides, historySearch, history.fetchNextPage]);
  const passedOn = useMemo(() => new Set(everyTurn.flatMap(turn => [...turn.passed.values()].flat().map(row => row.key))), [everyTurn]);
  const firstReport = shown.find(isCard);
  // Until a report comes, the newest thing you or the Coordinator wrote stands open in its place: an instruction or an
  // answer with a body, or a dialogue with the Coordinator. It waits for History, which holds the instructions,
  // so an older one does not open first and fold again. The task's own text is Context, under the title.
  const historyUnavailable = !!historyRead.error && !historyRead.assessment.display;
  const standingCandidate = shown.find(report => canStand(report) && !passedOn.has(report.key));
  // A dialogue's reply stands open on its own row, over your words (turnRail).
  const standing = firstReport || !history.data && !historyUnavailable || !standingCandidate ? null
    : standingCandidate.kind === "dialogue" && standingCandidate.description ? replyKey(standingCandidate.key) : standingCandidate.key;
  const eventRow = event ? targets.get(event) : undefined;
  useEffect(() => {
    if (eventRow) chosenStore.openRow(eventRow);
  }, [event, eventRow, chosenStore]);
  // A record of the work between, named by the URL or a jump, stands open in its turn's work.
  const address = picked ?? event;
  const addressedRow = picked ? targets.get(picked) : eventRow;
  const addressedTurn = useMemo(() => address ? everyTurn.find(turn => turn.told.includes(address)
    || turn.work.some(row => row.key === (addressedRow?.key ?? address))) : undefined, [address, addressedRow, everyTurn]);
  const namedWork = useMemo(
    () => addressedTurn && address ? { turnKey: addressedTurn.key, target: addressedRow?.key ?? address } : null,
    [addressedTurn, addressedRow, address],
  );
  // Once for each address: closed again, it stays closed whatever comes after.
  const addressed = useRef<string | null>(null);
  useEffect(() => {
    if (addressed.current === address) return;
    if (addressedTurn || !address) addressed.current = address;
    if (!addressedTurn) return;
    chosenStore.ensureWorkOpen(addressedTurn.key);
  }, [address, addressedTurn, chosenStore]);
  const toggle = useCallback((row: HistoryRow, wasOpen: boolean) => {
    chosenStore.toggleRow(row.key, wasOpen);
    // Each row is its own address; a dialogue's reply is the dialogue's, whose address opens your words.
    const address = row.key, reply = address !== row.report.key;
    if (!reply && !wasOpen) useViewStore.getState().setEvent(address);
    else if (!reply && useViewStore.getState().event === address) useViewStore.getState().setEvent(null);
    // The row pressed stays where it was pressed, whatever else opens or closes with it (reading-position). The rows
    // are not drawn again yet; a restoration of where the reader was read has just stood aside for the new address.
    const pressed = feedList.current?.querySelector<HTMLElement>(reply ? `li[data-reply-of="${CSS.escape(row.report.key)}"]` : `li[data-report-key="${CSS.escape(row.key)}"]`);
    if (pressed) keepPressedRow(pressed);
  }, [chosenStore]);
  /**
   * A reply's slip opens as a row does, by the first record it tells, which becomes the address; closed, every record
   * it tells closes, and the address leaves it if it named one of them.
   */
  const toggleSlip = useCallback((records: readonly string[], wasOpen: boolean) => {
    chosenStore.toggleSlip(records, wasOpen);
    const view = useViewStore.getState();
    if (!wasOpen) view.setEvent(records[0]!);
    else if (view.event && records.includes(view.event)) view.setEvent(null);
  }, [chosenStore]);
  // A jump (a time mark, a link): name the row, flash it and bring it into view, reading older History pages until it is
  // there. It is used up once it lands, or once History has no page left, so a later redraw does not jump again.
  useEffect(() => {
    // The URL's row must be acquired even when Back/reload restores a saved scroll instead of jumping to it.
    const address = picked ?? event;
    if (!address) return;
    const found = reports.find(report => report.key === address);
    // userQuestions can already draw an old question before History reaches its position. Acquire all records
    // above that position first, so a page arriving during the jump cannot insert rows above the destination.
    const oldest = pages?.at(-1)?.events.at(-1);
    const questionJump = picked && found?.kind === "question";
    const acquired = found && (!questionJump || history.data && (!history.hasNextPage || oldest && compareHistoryEvents(oldest,
      { at: found.at, taskId: found.taskId, id: found.id, kind: found.kind }) >= 0));
    // A deferred update still on its way can move the rows after the jump has landed; `historySearch` runs this again when it is down.
    if (picked && catchingUp) return;
    const place = told.find(each => each.key === address);
    if (place || found && acquired) {
      if (!picked) return;
      useViewStore.getState().setEvent(picked);
      if (addressedRow) chosenStore.openRow(addressedRow);
      const jump = ++jumps.current, lit = addressedRow?.key ?? picked;
      setFlash({ key: lit, jump, landed: false });
      const landed = () => setFlash(now => now?.jump === jump ? { ...now, landed: true } : now);
      let scrollTimer: number | undefined;
      const frame = requestAnimationFrame(() => {
        // The row named opens as it is reached. Find the destination after its disclosure settles, so its heading stays in view.
        scrollTimer = window.setTimeout(() => {
          const area = feedList.current?.closest("[data-reader-content]") ?? document;
          const box = addressedTurn && area.querySelector<HTMLElement>(`[data-turn-work="${CSS.escape(addressedTurn.key)}"]`);
          if (box) {
            // Its row is there once the turn's work is read and open; until then, and where it is none of its rows, the work itself.
            const inside = () => box.querySelector<HTMLElement>(place ? place.request ? `[data-turn-job="${CSS.escape(place.request)}"]` : `[data-turn-run="${CSS.escape(place.run ?? "")}"]` : `[data-turn-record="${CSS.escape(lit)}"]`);
            const arrive = (at: HTMLElement | null) => { scrollReport(at ?? box, "start", () => { if (at) lightRow(at); landed(); }); useHistoryEvent.getState().pick(task.id, null); };
            const began = performance.now();
            const look = () => {
              const at = inside();
              if (at) scrollTimer = window.setTimeout(() => arrive(inside()), reducedMotion() ? 0 : duration("base"));
              else if (performance.now() - began > 4000) arrive(null);
              else scrollTimer = window.setTimeout(look, 60);
            };
            look();
            return;
          }
          const record = readerEventElement(area, picked, lit);
          const destination = record?.matches("li[data-report-key]")
            ? record.querySelector<HTMLElement>("button[aria-expanded]") ?? record : record;
          // A reply's slip has no row of its own to light: it lights itself.
          const slip = record?.closest<HTMLElement>("[data-slip-records]");
          // Its words are read from their start: the slip's head, or the record's own words within it.
          if (destination) scrollReport(destination, questionJump || slip ? "start" : "center", slip ? () => { lightRow(slip); landed(); } : landed);
          else landed();
          useHistoryEvent.getState().pick(task.id, null);
        }, reducedMotion() ? 0 : duration("base"));
      });
      return () => { cancelAnimationFrame(frame); clearTimeout(scrollTimer); };
    }
    // A failed read waits for the column's retry button; the jump stays, so a retry that succeeds still lands it.
    if (historySearch === "older") void history.fetchNextPage();
    else if (historySearch === "end" && picked) useHistoryEvent.getState().pick(task.id, null);
  }, [picked, event, addressedRow, addressedTurn, chosenStore, reports, told, task.id, historySearch, history.hasNextPage, history.data, history.fetchNextPage]);
  useEffect(() => {
    if (!flash?.landed) return;
    const timer = setTimeout(() => setFlash(now => now === flash ? null : now), duration("tint"));
    return () => clearTimeout(timer);
  }, [flash]);
  // Older records are read a screen ahead, so a scroll at reading pace meets no wait.
  const column = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => { column.current = bottom.current?.closest<HTMLElement>("[data-reader-content]") ?? null; }, []);
  usePageSentinel(bottom, {
    hasNextPage: !!history.hasNextPage,
    isFetchingNextPage: history.isFetchingNextPage,
    isFetchNextPageError: history.isFetchNextPageError,
    // The rows of the page just read are not down yet: the end still in view is not a request for another.
    isFetching: catchingUp || history.isFetching,
    fetchNextPage: () => history.fetchNextPage(),
  }, column, AHEAD);
  // Whatever changes the rows' places glides them there: a report arriving at the top, the working row appearing above
  // the reports, growing or going, a report's words growing with new facts (useListMotion).
  // An arriving row fades in where it lands when it is news (newsAbove). While reading below, the Reader keeps a row
  // where it stands on the screen (heldReport): the rows move from where they were seen around it, so what arrives in
  // sight comes in as it does at the top, and a row under it glides down rather than jumping.
  const feedList = useRef<HTMLOListElement>(null);
  // Resolve turns to their report positions before asking the same window that serves ordinary History reads.
  // A History hidden or covered has no move to make (shownHistoryMove).
  const heldJumpHead = turnJump && (heldPages?.[0]?.turns?.[turnJump.turnKey]
    ?? heads.get(turnJump.turnKey)
    ?? (liveTurn?.key === turnJump.turnKey ? liveTurn.head : null));
  const turnIndex = useTaskTurnIndex(task.kind === "task" ? task.id : "", !!turnJump && !heldJumpHead, turnJump?.turnKey);
  const jumpHead = heldJumpHead ?? (turnJump
    ? turnIndex.data?.pages.find(page => Object.hasOwn(page.turns, turnJump.turnKey))?.turns[turnJump.turnKey] : undefined);
  useEffect(() => {
    if (!historyMove || !heldPages || turnJump && !jumpHead) return;
    const { nonce } = historyMove;
    const result = jumpHead?.waiting ?? jumpHead?.result;
    // The turn it landed on ended with no result to move on to.
    if (landedMove.current === nonce && !result && !jumpHead?.live) { useInboxStore.getState().finishHistoryMove(nonce); return; }
    const address = result ?? jumpHead?.start;
    const destination = turnJump && turnJumpTarget(feedList.current, turnJump.turnKey, address?.key);
    const target = turnJump ? (result ? destination?.record : destination?.working ?? destination?.record)
      : feedList.current?.querySelector<HTMLElement>(`li[data-report-key="${CSS.escape(firstReport?.key ?? '')}"]`) ?? feedList.current;
    if (requestedMove.current !== nonce) {
      requestedMove.current = nonce;
      if (!turnJump) { moveHistory(queryClient, root, task.id, { kind: 'latest' }); return; }
      if (address && (result || !target)) {
        moveHistory(queryClient, root, task.id, { kind: 'at', cursor: address.cursor });
        if (historyQuery?.state.fetchStatus !== 'idle') return;
      }
    }
    if (!historyReady || !target || (!turnJump && (heldPages[0]?.at || history.isError))) return;
    const firstLanding = landedMove.current !== nonce;
    if (!firstLanding && !result) return;
    const frame = requestAnimationFrame(() => {
      if (!target.isConnected || useInboxStore.getState().historyMove?.nonce !== nonce) return;
      landedMove.current = nonce;
      const turn = turnJump && everyTurn.find(each => each.key === turnJump.turnKey);
      const waiting = turn && waitingCheckRecord(turn);
      if (waiting && waiting.key === result?.key) chosenStore.openRow(waiting);
      scrollReport(target, "start", () => lightRow(target));
      // A turn still at work keeps the request, so History moves on to its result when that arrives.
      if (result || !jumpHead?.live) useInboxStore.getState().finishHistoryMove(nonce);
    });
    return () => cancelAnimationFrame(frame);
  }, [historyMove, turnJump, jumpHead, historyReady, history.isError, historyQuery, heldPages, everyTurn, firstReport, chosenStore, queryClient, root, task.id]);
  // The rows in sight or a screen of it are drawn (reader.css), so what shows in them lays out at its real height on
  // the first paint and before list motion measures them.
  useNearRows(feedList);
  // A new turn of the person's on this Task (a report or a question its ball now waits on) is read from its start, and is
  // seen coming by one motion. Where its place is in view (at the column's top, or a little below it), the column is first
  // put at the new record's start if that is above the view, holding none of its rows, and they move as at the top. Read
  // further below, the reading position holds the row in view and the record comes in above the screen: the column then
  // travels to its start, and that travel is the one thing seen moving: what opens or closes with the change stands as it
  // ends, and no row glides until the column lands. The turn the feed was first drawn with is not new: opening the Task
  // places the column by its own rules. A turn is answered as soon as its row is drawn, whatever else is still to be read
  // or drawn: the column asks before it moves for anything else (askArrival), since the disclosures a change draws lay out
  // before this component's effects run.
  const turnKey = rows.find(row => row.report.currentWait)?.key ?? null;
  const currentTurn = useRef(turnKey);
  // In place before any layout effect of this change.
  useInsertionEffect(() => { currentTurn.current = turnKey; }, [turnKey]);
  const drawnTurn = useRef<string | null | undefined>(undefined);
  // Decided once a turn, from where the column stands before it moves, for the column, the list's motion and the travel alike.
  const arrival = useRef<{ turn: string; travel: HTMLElement | null } | null>(null);
  const arrive = useCallback(() => {
    const turn = currentTurn.current;
    if (drawnTurn.current === undefined || turn === null || turn === drawnTurn.current) return null;
    if (arrival.current?.turn === turn) return arrival.current;
    const row = feedList.current?.querySelector<HTMLElement>(`li[data-report-key="${CSS.escape(turn)}"]`);
    const area = row?.closest<HTMLElement>("[data-reader-content]");
    if (!row || !area) return null;
    // It may be asked before the list's rows are marked near (useNearRows).
    drawNear(row);
    if (area.scrollTop <= 0) return arrival.current = { turn, travel: null };
    const view = area.getBoundingClientRect(), place = row.getBoundingClientRect();
    if (place.bottom <= view.top || place.top >= view.bottom) return arrival.current = { turn, travel: row };
    readFrom(area, Math.min(area.scrollTop, startOf(area, row)));
    return arrival.current = { turn, travel: null };
  }, []);
  useLayoutEffect(() => {
    const area = feedList.current?.closest<HTMLElement>("[data-reader-content]");
    if (area) return askArrival(area, arrive);
  }, [arrive]);
  const travelling = useRef(false);
  const motionKeys = useMemo(() => shown.map(report => report.key).join(" "), [shown]);
  useListMotion(feedList, [motionKeys, today],
    newsAbove,
    list => { const area = list.closest<HTMLElement>("[data-reader-content]"); arrive(); return area && (takePut(area) ?? heldReport(area)); },
    // The rows read and draw their own facts (the working row, a report's words), past what `deps` say.
    {
      watchesDrawing: true,
      travels: () => travelling.current || !!arrive()?.travel,
      onContentRestored: (list, restored) => {
        const area = list.closest<HTMLElement>("[data-reader-content]");
        if (area) restoreClampedScroll(area, restored);
      },
    });
  // One spacing rule with MarkdownBody's FLOW steps (4 attach · 8 block · 16 section): the rail owns a 16px gutter and
  // time, child link, body and nested groups all start at the time's left edge. A row's head keeps 10px above its
  // words; an open body starts 12px under them and ends with its last block 8px further down.
  // A nested group (earlier reports, waiting actions) opens 16px below the body as a line plus 12px, like a quote.
  // The list starts on the column's words' line. Its rail runs down the middle of the mark column there (--lead, --rail),
  // rows start past that column (--gutter) and their words stand a row's inset further in (--history-inset): what stands
  // on the rail is centred on it, from a row's edge or from inside its words (RailTime).
  // Placement needs the permitted pages already drawn, even if their refresh failed. A missing target is
  // exhausted only by a successful read; retained pages cannot complete that lookup on their own.
  // Before the paint, and after list motion and every disclosure has set out on the change.
  useLayoutEffect(() => {
    if (!pages) return;
    const changed = drawnTurn.current !== undefined && turnKey !== null && turnKey !== drawnTurn.current, answer = arrive();
    // Its row still to be drawn: answered once it is.
    if (changed && !answer && partial) return;
    drawnTurn.current = turnKey;
    arrival.current = null;
    if (!changed) return;
    cancelWorkAfterSend();
    const row = answer?.travel;
    if (!row) return;
    for (const animation of feedList.current!.getAnimations?.({ subtree: true }) ?? [])
      if (animation.effect?.getComputedTiming().endTime !== Infinity) animation.finish();
    scrollReport(row, "start", () => { travelling.current = false; });
    travelling.current = true;
  }, [turnKey, !!pages, placeLimit]);
  const rowsDrawn = !!pages && !catchingUp;
  const newest = pages?.[0]?.events, ownRuns = people.runsByTask.get(task.id);
  useEffect(() => {
    if (rowsDrawn) showWorkAfterSend(task.id, newest, ownRuns, feedList.current);
  }, [task.id, newest, ownRuns, rowsDrawn]);
  // Read whole and holding no row; a refresh of it in flight does not take that back (the note would blink with each one).
  const historyEmpty = !!pages && !catchingUp && history.isSuccess && !history.hasNextPage && !everyTurn.length;
  const liveCard = useMemo((): FeedLiveCard | null => placed ? { task, liveWorkingTurn } : null,
    [placed, task, liveWorkingTurn]);
  const unplacedNamed = namedWork && liveTurn && liveTurn.key === namedWork.turnKey ? namedWork.target : null;
  const askedLive = useMemo((): AskedLiveCard | null => !placed && askedNow
    ? { task, liveTurn, liveWorkingTurn, named: unplacedNamed } : null,
    [placed, askedNow, task, liveTurn, liveWorkingTurn, unplacedNamed]);
  // The turns held start with the oldest; a History read to its end is held whole.
  const heldFrom = !pages ? undefined : !history.hasNextPage ? null
    : everyTurn.reduce<string | undefined>((oldest, { head }) => head && (oldest === undefined || head.from < oldest) ? head.from : oldest, undefined);
  const feed = <TaskPassMarks task={task.id} from={heldFrom}><WaitFrom.Provider value={waitOf}><div ref={arriving} data-report-feed data-feed-tight={tightAtMount ? "" : undefined} data-history-ready={historyReady} data-history-exhausted={historyReady && historySearch === "end"} aria-busy={history.isPending || history.isFetchingNextPage} className="group/feed pb-6">
      <FeedWords.Provider value={words}><Today.Provider value={today}><TaskChecklist taskId={task.id} last={pages?.[0]?.checklist} emptyReady={task.kind === "task" && (heads.size > 0 || !!liveTurn)}>
      {task.userQuestions === null && <ReadFailure what={t('reportFeed.questionsUnavailable')} />}
      {task.userReviews === null && <ReadFailure what={t('reportFeed.reviewsUnavailable')} />}
      {activeGallery && <UrlImageSlider images={activeGallery} />}
      <FeedAgentNames historyNames={agentNames}><FeedTask.Provider value={task}><DeliverableOverrideStoreContext.Provider value={deliverableOverrides}><FeedChosenContext.Provider value={chosenStore}><FeedHoldKeys.Provider value={holdFoldKeys}>
      <UnrecordedPassMarks className="ml-(--lead) px-card pt-3" />
      <ol ref={feedList} className="relative m-0 flex list-none flex-col p-0 pt-4 empty:pt-0 before:absolute before:inset-y-0 before:left-(--rail) before:w-px before:-translate-x-1/2 before:bg-line empty:before:hidden [--gutter:var(--lead)] [--rail:calc(var(--lead)/2)] [--ground-room:--spacing(2)] narrow:[--ground-room:--spacing(3)]">
      {/* The work going on stands in its turn once that turn is drawn (FeedTurnSection); until then, at the top, or under the
          turn of a question or review waiting on you that it asked (askedNow). */}
      {!placed && !askedNow && <WorkingRow task={task} liveTurn={liveTurn} liveWorkingTurn={liveWorkingTurn} named={unplacedNamed} rowTask={rowTask} onFollow={onFollow} />}
      <AssignedRow task={task} />
      {layout.length > 0 && <FeedDays plan={layout} self={selfFlow} limit={placeLimit}
        rowTask={rowTask} agentAt={agentAt}
        flashKey={flash?.key ?? null} firstReportKey={firstReport?.key ?? null} standing={standing}
        namedWork={namedWork} askedNow={askedNow} askedLive={askedLive} liveCard={liveCard} liveWorkingTurn={liveWorkingTurn}
        gallery={gallery} onFollow={onFollow} onToggle={toggle} onSlip={toggleSlip} />}
</ol>
      {historyEmpty && <EmptyHistoryNote task={task} owned={!!crewOf(task.id, people).responsible} />}
</FeedHoldKeys.Provider></FeedChosenContext.Provider></DeliverableOverrideStoreContext.Provider></FeedTask.Provider></FeedAgentNames>
      </TaskChecklist></Today.Provider></FeedWords.Provider>
    <PendingRegion pending={history.isPending || history.isFetchingNextPage || readingOlder}
      shape={history.isPending && !everyTurn.length ? "reports" : "reportLines"}
      waitFrom={history.isPending ? waitFrom : undefined} />
    {/* Out of reach, reports this device does not hold say so (they are read once serve is back); what is held says its
        time in the bar's one offline mark. */}
    {failure && (historyRead.assessment.state === 'refused' ? <ReadFailure error={failure} retry={historyRead.retry} /> : offline ? (!history.data || history.isFetchNextPageError) && <ReadNote kind="absent" />
      : <ReadFailure error={failure} retry={historyRead.retry} />)}
    <div ref={bottom} />
  </div></WaitFrom.Provider></TaskPassMarks>;
  return feed;
});

const NO_ROWS: readonly HistoryRow[] = [];
/** Registers record keys held open by a nested RowFold so History window protection reads them without scanning the DOM. */
const FeedHoldKeys = createContext<((keys: readonly string[]) => () => void) | null>(null);
/** Collects record keys kept by explicitly opened rows and reply slips without scanning the DOM. */
function collectChosenKept(plan: FeedLayout, chosen: ReadonlyMap<string, boolean>, kept: Set<string>): void {
  if (!chosen.size) return;
  for (const day of plan) {
    for (const { places } of day.turns) {
      for (const place of places) {
        if (place.part === "work") continue;
        if (isRowOpened(chosen, place.row.key)) kept.add(place.row.report.key);
        if (place.part === "reply" && place.handed.length) {
          for (const [, slipRows] of openSlips(place.handed, chosen)) {
            for (const each of slipRows) for (const key of slipRecords(each)) kept.add(key);
          }
        }
      }
    }
  }
}

/**
 * Each party's colour on the rail: you (an automation, which speaks your words, with you) and the Coordinator their
 * own, as their tags and marks have it, so a row's line says whose it is as its mark does; the open Task's owner, its members and other Tasks one grey (--muted), which is as
 * light as those two colours in either theme, so the three read as one family and none is heavier than the others (the
 * ink was near black on a light ground); the record that finished the Task its check's green.
 */
const TINT = { you: "[--party:var(--party-you)]", coordinator: "[--party:var(--party-coordinator)]", automation: "[--party:var(--party-you)]", self: "[--party:var(--muted)]", member: "[--party:var(--muted)]",
  child: "[--party:var(--muted)]", parent: "[--party:var(--muted)]", other: "[--party:var(--muted)]", done: "[--party:var(--done)]", live: "[--party:var(--working)]" } as const;
type Tint = keyof typeof TINT;
const tintOf = (row: HistoryRow): Tint => row.report.finish ? "done" : row.flow.from.role === "member" ? "member" : row.flow.from.party;
/**
 * The colour of a row's line, set once on the row: its party's (`--party`) a little faint over the ground, mixed opaque.
 * It stays so when the row is pointed at: what a pointer changes is the row's ground and words.
 */
const RAIL_INK = "[--rail-ink:color-mix(in_srgb,var(--party)_55%,var(--surface))]";
const RAIL_STROKE = `${ON_RAIL} w-0.5`;
/**
 * A row's line on the rail: from its top to its foot, the room after it included, so the rows of a turn make one line
 * and the colour changes where one row ends and the next begins. Its mark stands on it. `state`: a text colour it takes
 * in place of its party's (a row whose mark says a state, such as what waits on you).
 */
function RailLine({ state }: { state?: string }) {
  return <span aria-hidden data-rail-line className={`${RAIL_STROKE} inset-y-0 ${state ? `bg-current ${state}` : "bg-(--rail-ink)"}`} />;
}
/**
 * The room after every row. With the room every row keeps above and under its words (RECORD_HEAD: 8px, a phone 12),
 * rows stand 24px apart, words to words.
 */
const ROW_ROOM = "pb-2 narrow:pb-0";
/**
 * Where a turn ends, under the row that asked for it (its foot), with another turn of the day after it. Your words (an
 * automation's too) stand on a ground of their own, which shows where a turn begins and keeps the room any ground
 * keeps outside it (GROUND_ROOM), so it stands evenly between the rows above and below. A turn asked by anyone else (a parent's request,
 * the Coordinator's) has no ground to show it: its foot keeps 12px more after it than any row, inside its row, so where
 * the turn begins shows by that room and the rail's line still runs through it.
 */
const TURN_ROOM = "[&>ol>li:last-child:not(:has(>article>[data-yours]))]:pb-5 narrow:[&>ol>li:last-child:not(:has(>article>[data-yours]))]:pb-3";
/**
 * What stands on a ground of its own in a row (your words, a turn's box of work, the card of the work going on, a slip)
 * keeps the same room outside its ground that a row's words keep inside the row, so its edge stands as far from the
 * rows beside it as words do: every row is 24px from the next, grounded or not. The room is --ground-room,
 * set once on History's list, so what stands by it (the working card's mark) follows it.
 */
const GROUND_ROOM = "my-(--ground-room)";

type FeedDay = { key: string; at: number; rows: readonly FeedTurn[] };
/** One turn as History draws it: its places newest first (turnRail), and whether the card of the work going on is its work (`carded`). */
type TurnPlan = { turn: FeedTurn; carded: boolean; places: readonly TurnPlace[] };
type FeedLayout = { key: string; at: number; turns: TurnPlan[] }[];
type FeedLiveCard = { task: TaskDetail; liveWorkingTurn: LiveWorkingTurnDTO | null };
type AskedLiveCard = { task: TaskDetail; liveTurn: FeedTurn | null; liveWorkingTurn: LiveWorkingTurnDTO | null; named: string | null };
type NamedWork = { turnKey: string; target: string };

/**
 * Single owner of the rendered feed layout: build every day's and turn's rail places once (turnRail + meetAbove)
 * so staging limits, rendered-event checks, and DOM rendering always agree on exact place order.
 */
function buildFeedLayout(days: readonly FeedDay[], active: string | undefined, self: Flow): FeedLayout {
  return days.map(({ key, at, rows }) => {
    const rails = rows.map(turn => { const carded = turn.key === active; return { turn, carded, places: turnRail(turn, self, carded || !!turn.head?.seats, carded) }; });
    return { key, at, turns: rails.map(({ turn, carded, places }, turnAt): TurnPlan => ({ turn, carded, places: meetAbove(places, rails[turnAt - 1]?.places.at(-1)) })) };
  });
}

function countLayoutPlaces(plan: FeedLayout): number {
  let total = 0;
  for (const day of plan) for (const turn of day.turns) total += turn.places.length;
  return total;
}

const matchesHistoryRow = (row: HistoryRow, target: string) =>
  row.key === target || row.report.key === target || row.older.some(each => each.key === target);

/** Whether `target` (an event key) is already covered by the sliced `plan`. */
function layoutHasEvent(plan: FeedLayout, target: string): boolean {
  for (const day of plan) {
    for (const { turn, places } of day.turns) {
      for (const place of places) {
        if (place.part === "work") {
          if (turn.told.includes(target) || turn.work.some(each => matchesHistoryRow(each, target))) return true;
        } else if (place.part === "reply") {
          if (matchesHistoryRow(place.row, target) || place.handed.some(each => matchesHistoryRow(each, target))) return true;
        } else if (matchesHistoryRow(place.row, target) || (place.work && (turn.told.includes(target) || turn.work.some(each => matchesHistoryRow(each, target))))) {
          return true;
        }
      }
    }
  }
  return false;
}

/** Trim `plan` to the first `limit` places while keeping untouched days and turns as the exact same references. */
function sliceLayout(plan: FeedLayout, limit: number): FeedLayout {
  if (!Number.isFinite(limit)) return plan;
  let remaining = limit;
  const first: FeedLayout = [];
  for (const day of plan) {
    if (remaining <= 0) break;
    let wholeDay = true;
    const turns: TurnPlan[] = [];
    for (const turn of day.turns) {
      if (remaining <= 0) { wholeDay = false; break; }
      if (turn.places.length <= remaining) {
        turns.push(turn);
        remaining -= turn.places.length;
      } else {
        wholeDay = false;
        turns.push({ ...turn, places: turn.places.slice(0, remaining) });
        remaining = 0;
        break;
      }
    }
    first.push(wholeDay ? day : { ...day, turns });
  }
  return first;
}

type FeedDaysProps = {
  plan: FeedLayout;
  self: Flow;
  limit: number;
  rowTask: RowTask;
  agentAt: EndAgent;
  flashKey: string | null;
  firstReportKey: string | null;
  standing: string | null;
  namedWork: NamedWork | null;
  askedNow: string | null;
  askedLive: AskedLiveCard | null;
  liveCard: FeedLiveCard | null;
  liveWorkingTurn: LiveWorkingTurnDTO | null;
  gallery: ReadGallery;
  onFollow: (id: string) => void;
  onToggle: (row: HistoryRow, wasOpen: boolean) => void;
  onSlip: (records: readonly string[], wasOpen: boolean) => void;
};

/**
 * Slice the memoized feed layout to `limit` places. Opening a row or advancing staged chunks reuses
 * untouched day and turn references so already-mounted rows do not re-render.
 */
const FeedDays = memo(function FeedDays({ plan, self, limit, liveWorkingTurn, ...shared }: FeedDaysProps) {
  const shown = useMemo(() => sliceLayout(plan, limit), [plan, limit]);
  return <>{shown.map(day => {
    const dayLive = liveWorkingTurn && day.turns.some(entry => entry.turn.key === liveWorkingTurn.key) ? liveWorkingTurn : null;
    return <FeedDaySection key={day.key} day={day} self={self} liveWorkingTurn={dayLive} {...shared} />;
  })}</>;
});

type FeedDaySectionProps = Omit<FeedDaysProps, "plan" | "limit"> & { day: FeedLayout[number] };

/**
 * A day's turns. Every row keeps the same room after it (ROW_ROOM) and its own line runs the whole of it, so the rail
 * reads as one line in its speakers' colours, from one turn to the next as well. Where one turn ends and the next
 * begins shows at the older turn's foot, what asked for it (TURN_ROOM).
 */
const FeedDaySection = memo(function FeedDaySection({ day, self, rowTask, agentAt, flashKey, firstReportKey, standing, namedWork, askedNow, askedLive, liveCard, liveWorkingTurn, gallery, onFollow, onToggle, onSlip }: FeedDaySectionProps) {
  return <li data-day={day.key} className="relative">
    <HistoryDayHead at={day.at} motionKey={`day:${day.key}`} />
    <ol className="isolate m-0 flex list-none flex-col p-0"><DayBase.Provider value={day.at}>{day.turns.map((plan, at) => {
      const { turn, carded } = plan;
      const named = namedWork?.turnKey === turn.key ? namedWork.target : null;
      return <FeedTurnSection key={turn.key} plan={plan} hasNextTurn={at < day.turns.length - 1} self={self}
        rowTask={rowTask}
        agentAt={agentAt} flashKey={flashKey} firstReportKey={firstReportKey} standing={standing}
        named={named} askedLive={turn.key === askedNow ? askedLive : null}
        liveCard={carded ? liveCard : null}
        liveWork={!carded && liveWorkingTurn?.key === turn.key ? liveWorkingTurn.work : undefined}
        gallery={gallery} onFollow={onFollow} onToggle={onToggle} onSlip={onSlip} />;
    })}</DayBase.Provider></ol>
  </li>;
});

type FeedTurnSectionProps = {
  plan: TurnPlan;
  hasNextTurn: boolean;
  self: Flow;
  rowTask: RowTask;
  agentAt: EndAgent;
  flashKey: string | null;
  firstReportKey: string | null;
  standing: string | null;
  named: string | null;
  askedLive: AskedLiveCard | null;
  liveCard: FeedLiveCard | null;
  liveWork?: TurnWorkDTO;
  gallery: ReadGallery;
  onFollow: (id: string) => void;
  onToggle: (row: HistoryRow, wasOpen: boolean) => void;
  onSlip: (records: readonly string[], wasOpen: boolean) => void;
};

/**
 * A turn's records, replies and work in their places on the rail (FeedDays' plan). While the card of the work going on
 * holds a turn's work (`carded`), that card is its work: the owner's row going on now, at the top of the turn or under
 * a question or review of it waiting on you (turnRail).
 */
const FeedTurnSection = memo(function FeedTurnSection({ plan, hasNextTurn, self, rowTask, agentAt, flashKey, firstReportKey, standing, named, askedLive, liveCard, liveWork, gallery, onFollow, onToggle, onSlip }: FeedTurnSectionProps) {
  const { turn, places, carded } = plan;
  const endRow = turnEnd(turn);
  const waitingRow = waitingCheckRecord(turn);
  const resultKey = turn.head?.result?.key;
  const checkResult = resultKey ? turn.above.find(row => row.key === resultKey) : endRow;
  const hasWorkRow = !(carded && liveCard) && places.some(place => place.part === "work");
  // Single owner of which slot renders this turn's checks so a turn never duplicates or drops its check band.
  // A waiting question/review row can only render checks once its turn has a head; until then, an attached live
  // WorkingCard owns the band. Resultless and child-waiting turns with a WorkRow keep checks inside WorkRow's
  // tray above TurnWork; only turns with neither WorkRow nor result row fall back to a dedicated rail item.
  const checkOwner: "waiting-row" | "working-card" | "work-row" | "past-row" | "turn-rail" | null =
    waitingRow && turn.head ? "waiting-row"
    : (carded && liveCard) || askedLive ? "working-card"
    : !turn.head ? null
    : checkResult && !turn.head.live ? "past-row"
    : hasWorkRow ? "work-row"
    : checkResult ? "past-row"
    : turn.head.result && !turn.head.live ? null
    : "turn-rail";
  return <FeedTurnKey.Provider value={turn.key}><li data-turn={turn.key} className={`relative [&_article]:border-b-0 ${hasNextTurn ? TURN_ROOM : ""}`}>
    <ol className="m-0 flex list-none flex-col p-0">
      {checkOwner === "turn-rail" && turn.head?.live && <TurnChecksRailRow taskId={rowTask.id} turnKey={turn.key} head={turn.head} />}
      {places.map(place => {
        if (place.part === "work") {
          if (carded && liveCard) {
            return <WorkingCard key={`work:${turn.key}`} task={liveCard.task} liveTurn={turn}
              liveWorkingTurn={liveCard.liveWorkingTurn} named={named} rowTask={rowTask} onFollow={onFollow}
              inTurn ownTurn showChecks={checkOwner === "working-card"} />;
          }
          return <WorkRow key={`work:${turn.key}`} at={place.at} agent={agentAt(self.from, place.at, "from")}
            turnKey={turn.key} result={turn.above[0]?.key} head={turn.head!} liveWork={liveWork} records={turn.work}
            named={named} task={rowTask} onFollow={onFollow} showChecks={checkOwner === "work-row"} />;
        }
        if (place.part === "reply") {
          const { row } = place;
          return <HistoryItem key={row.key} row={row} hands={place.hands} reply passed={false} answers={false}
            handed={place.handed} verdicts={null} endAbove={false} figures={null} turnWork={null}
            task={rowTask} gallery={gallery} onFollow={onFollow} onToggle={onToggle} flash={flashKey === row.key}
            onSlip={onSlip} defaultOpen={(row.key === firstReportKey || standing === row.key) && saysMore(row)} />;
        }
        const { row } = place;
        const verdicts: RowVerdicts | null = place.verdicts && turn.head ? { turn: turn.key, head: turn.head, result: turn.above[0]?.key } : null;
        const figures: TurnSpan | null = turn.head && !turn.head.live && row.key === endRow?.key
          ? { from: turn.head.from, tokens: turn.head.tokens } : null;
        const rowOwnsChecks = (checkOwner === "waiting-row" && row.key === waitingRow?.key)
          || (checkOwner === "past-row" && row.key === checkResult?.key);
        const turnWork: EmbeddedTurnWork | null = place.work && turn.head
          ? { turnKey: turn.key, result: turn.above[0]?.key, head: turn.head, liveWork, records: turn.work, named } : null;
        return <HistoryItem key={row.key} row={row} hands={place.hands} reply={false} passed={place.passed} answers={place.answers}
          handed={NO_ROWS} verdicts={verdicts} endAbove={place.endAbove} figures={figures}
          turnHead={rowOwnsChecks ? turn.head : null}
          turnNumber={rowOwnsChecks || row.report.turn?.part === "result" ? turn.head?.number : undefined}
          turnWork={turnWork} task={rowTask} gallery={gallery} onFollow={onFollow}
          onToggle={onToggle} flash={flashKey === row.key} onSlip={onSlip}
          defaultOpen={(row.key === firstReportKey || standing === row.key) && saysMore(row)} />;
      })}
      {askedLive && <WorkingRow {...askedLive} rowTask={rowTask} onFollow={onFollow} inTurn showChecks={checkOwner === "working-card"} />}
      {checkOwner === "turn-rail" && turn.head && !turn.head.live && <TurnChecksRailRow taskId={rowTask.id} turnKey={turn.key} head={turn.head} />}
    </ol>
  </li></FeedTurnKey.Provider>;
});

/** Live, past, or loading turn checks rendered inside a WorkRow or rail-only tray. */
function TurnBandChecks({ taskId, turnKey, head }: { taskId: string; turnKey: string; head: TurnHead }) {
  const { checks, checksHeld } = useTurnChecks(turnHeadSpan(head));
  if (!checks) return checksHeld ? <HeldCheckFold inTray /> : null;
  const onSelect = (id: string, seq?: number) => openInboxCheck(taskId, id, seq);
  return head.live
    ? <WorkingTurnChecks turnKey={turnKey} turnNumber={head.number} from={head.from} to={head.to} onSelectItem={onSelect} inTray />
    : <PastTurnCheckFooter checks={checks} turnNumber={head.number} onSelectItem={onSelect} inTray />;
}

/** A turn with neither a WorkRow nor a result row renders its checks as a rail item inside `<ol>`. */
function TurnChecksRailRow({ taskId, turnKey, head }: { taskId: string; turnKey: string; head: TurnHead }) {
  const { checks, checksHeld } = useTurnChecks(turnHeadSpan(head));
  if (!checks && !checksHeld) return null;
  return <li data-turn-checks-row={turnKey} className={`history-row relative ${ROW_ROOM} pl-(--gutter) ${head.live ? TINT.live : TINT.self} ${RAIL_INK}`}>
    <div data-turn-footer-tray="work" data-fold-surface="" className={`${WORK_TRAY} mb-(--ground-room)`}>
      <TurnBandChecks taskId={taskId} turnKey={turnKey} head={head} />
    </div>
    <RailLine />
  </li>;
}

const sameEndAgent = (a: EndAgentName | undefined, b: EndAgentName | undefined) =>
  a === b || !!a && !!b && a.label === b.label && a.agent === b.agent;

type WorkRowProps = {
  at: string;
  /** The owner's agent when the work started. */
  agent?: EndAgentName;
  turnKey: string;
  result?: string;
  head: TurnHead;
  liveWork?: TurnWorkDTO;
  records: readonly HistoryRow[];
  named: string | null;
  task: RowTask;
  onFollow: (id: string) => void;
  showChecks?: boolean;
};

/**
 * A resultless or child-waiting turn's work as the owner's row on the rail, above the record it is of: its head as
 * every row's (when it started, what it is, whose), and under it the turn's checks (when owned by this row) and work
 * details sharing one framed tray on `--well`. Hovering or clicking the head opens the work details without lighting
 * or toggling the check band.
 */
const WorkRow = memo(function WorkRow({ at, agent, turnKey, result, head, liveWork, records, named, task, onFollow, showChecks = false }: WorkRowProps) {
  const { reader: t } = useFeedWords();
  const label = useFeedClock(true);
  const { open, explicitClosed, rowStates, openWork: setOpen, setFlowRowOpen } = useTurnWorkChosen(turnKey);
  // Its head names the owner's model open as well as folded, as every row's head does.
  const shown = open !== null;
  const openWork = shown || (!explicitClosed && [...rowStates.values()].some(Boolean));
  const turn: TurnWorkProps = {
    turnKey, result, head, liveWork, records, open, explicitClosed, rowStates,
    onRowOpenChange: setFlowRowOpen, named, setOpen, task, onFollow,
  };
  return <li data-work-row={turn.turnKey} data-open-work={openWork ? "" : undefined} data-motion-key={`work:${turn.turnKey}`} className={`history-row relative ${ROW_ROOM} pl-(--gutter) ${TINT.self} ${RAIL_INK}`}>
    <article data-record data-opens={!shown || undefined} className="group/row group/work relative mb-(--ground-room) rounded-control">
      <div data-work-row-head
        onClick={shown ? undefined : event => { if (!(event.target as Element).closest("button, a")) turn.setOpen(turn.turnKey, EVERYONE); }}
        className={`grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-2 pt-2 narrow:gap-x-1.5 narrow:pt-3 group-data-opens/work:cursor-pointer ${HISTORY_INSET} ${GUTTER}`}>
        <RailTime tinted mark={{ kind: "said", tone: "quiet" }}><time dateTime={at}>{label(at)}</time></RailTime>
        <RowName name={{ own: agent ? { party: "self", agent: agent.label, by: agent.agent } : { party: "self" } }}
          kindWord={t("reportFeed.row.kind.work")} after={turn.head.live && <WorkingSince from={turn.head.from} />} />
      </div>
      {showChecks ? (
        <>
          <HeldVerdicts task={task.id} turn={turnKey} head={head} result={result} all />
          <div data-turn-footer-tray="work" data-fold-surface="" className={`${WORK_TRAY} mt-2`}>
            <TurnBandChecks taskId={task.id} turnKey={turnKey} head={head} />
            <TurnWork {...turn} inTray />
          </div>
        </>
      ) : <TurnWork {...turn} />}
    </article>
    <RailLine />
  </li>;
}, (a, b) => a.at === b.at && sameEndAgent(a.agent, b.agent) && a.turnKey === b.turnKey
  && a.result === b.result && a.head === b.head && a.liveWork === b.liveWork && a.records === b.records && a.named === b.named
  && a.task === b.task && a.onFollow === b.onFollow && a.showChecks === b.showChecks);

/**
 * How long a turn took from its request to the record it ended with, and the tokens its Runs used in all (its head says
 * them, so they stand with the History and do not wait for the turn's work to be read), said under that record's
 * words once the turn's work is over (until then the card of the work going on says it is at work, and the tokens are
 * still growing). The time says it is from the request; what each figure is in whole (request to question, in all) is
 * said to a screen reader. What is not known is not said.
 */
type TurnSpan = { from: string; tokens: number | null };
const sameSpan = (a: TurnSpan | null, b: TurnSpan | null) => a === b || !!a && !!b && a.from === b.from && a.tokens === b.tokens;
const TurnFigures = memo(function TurnFigures({ span: { from, tokens }, end, compact = false }: { span: TurnSpan; end: { kind: string; at: string }; compact?: boolean }) {
  const { t, length } = useTurnWords();
  const took = length(Date.parse(end.at) - Date.parse(from));
  return <span data-turn-figures className={`flex min-w-0 flex-wrap items-baseline justify-end text-soft tabular-nums ${compact ? "gap-x-1.5 gap-y-0.5" : "flex-none gap-x-2"}`}>
    <span data-turn-took className="whitespace-nowrap"><span className="sr-only select-none">{t(end.kind === "question" ? "turns.head.toQuestion" : "turns.head.toReport", { time: took })}</span><span aria-hidden>{t("turns.head.since", { time: took })}</span></span>
    {compact && tokens !== null && <span aria-hidden className="select-none opacity-60">·</span>}
    {tokens !== null && <span data-turn-tokens className="whitespace-nowrap"><span className="sr-only select-none">{t("turns.total", { tokens: tokenText(tokens) })}</span><span aria-hidden>{t("turns.stats.tokens", { tokens: tokenText(tokens) })}</span></span>}
  </span>;
}, (a, b) => sameSpan(a.span, b.span) && a.end.kind === b.end.kind && a.end.at === b.end.at && a.compact === b.compact);
/** Minimal turn work inputs embedded inside the turn's result card, compared by value rather than by turn reference. */
type EmbeddedTurnWork = {
  turnKey: string;
  result?: string;
  head: TurnHead;
  liveWork?: TurnWorkDTO;
  records: readonly HistoryRow[];
  named: string | null;
};
const sameEmbeddedWork = (a: EmbeddedTurnWork | null | undefined, b: EmbeddedTurnWork | null | undefined) =>
  a === b || !!a && !!b && a.turnKey === b.turnKey && a.result === b.result && a.head === b.head
  && a.liveWork === b.liveWork && a.records === b.records && a.named === b.named;

/** Each record handles hover in CSS and reads only its own disclosure from FeedChosenStore. */
type HistoryItemProps = Omit<RowProps, "open" | "slipsOpen" | "embeddedWork"> & RowPlace & { defaultOpen: boolean; flash: boolean; turnHead?: TurnHead | null; turnNumber?: number; turnWork: EmbeddedTurnWork | null };
const HistoryItem = memo(function HistoryItem({ row, hands, defaultOpen, flash, turnWork, ...props }: HistoryItemProps) {
  const chosen = useRowChosen(row.key);
  const slipsOpen = useReplySlipsOpen(props.handed);
  const workChosen = useTurnWorkChosen(turnWork?.turnKey ?? null);
  const open = chosen ?? defaultOpen;
  const openWork = !!turnWork && (workChosen.open !== null || (!workChosen.explicitClosed && [...workChosen.rowStates.values()].some(Boolean)));
  const embeddedWork: TurnWorkProps | null = turnWork ? {
    ...turnWork, embedded: true, open: workChosen.open, explicitClosed: workChosen.explicitClosed,
    rowStates: workChosen.rowStates,
    onRowOpenChange: workChosen.setFlowRowOpen, setOpen: workChosen.openWork, task: props.task, onFollow: props.onFollow,
  } : null;
  const report = row.report;
  // The current wait, and the row a jump lands on, say it on their own line and head, not on a line laid over them: in the
  // colour their mark has, full. A mark that says a state keeps that state's colour (RailTime); a plain one has its
  // party's, which a row jumped to takes full as a row pointed at does.
  const tone = reportTone(report);
  const state = (report.currentWait || flash) && !report.finish && tone !== "quiet" ? TONE[tone] : undefined;
  // A dialogue's reply is a row of the dialogue's record: its address is the dialogue's, and your words' row holds it.
  const own = props.reply ? { "data-reply-of": report.key } : { "data-report-key": row.key, "data-motion-row": "" };
  // It is the row of every record it holds: the repeats folded under it, and a reply's slips (the rows that stood for what
  // was passed on before the reply came), so a row taking them in moves where they stood rather than arriving over them.
  return <li {...own} data-open-work={openWork ? "" : undefined} data-motion-key={[...slipRecords(row), ...props.handed.flatMap(slipRecords)].join(" ")}
    className={`history-row relative ${ROW_ROOM} pl-(--gutter) ${TINT[tintOf(row)]} ${RAIL_INK}`}>
    {/* What it handed over the row right above took up, or nobody's row did: then its head says who it went to (`unmet`). */}
    <RecordRow row={row} flash={flash} unmet={!hands} open={open} slipsOpen={slipsOpen} embeddedWork={embeddedWork} {...props} />
    <RailLine state={state} />
  </li>;
}, (a, b) => sameRow(a.row, b.row) && a.hands === b.hands && a.reply === b.reply && a.passed === b.passed && a.answers === b.answers && sameRows(a.handed, b.handed) && a.onSlip === b.onSlip
  && sameVerdicts(a.verdicts, b.verdicts) && a.endAbove === b.endAbove && sameSpan(a.figures, b.figures) && sameEmbeddedWork(a.turnWork, b.turnWork) && a.defaultOpen === b.defaultOpen && a.flash === b.flash && a.task === b.task
  && a.turnHead === b.turnHead && a.turnNumber === b.turnNumber
  && a.gallery === b.gallery && a.onFollow === b.onFollow && a.onToggle === b.onToggle);

type RowTask = MarkdownTask & Pick<TaskDetail, "questions">;
/** The minimal turn fields a row needs for its verdicts mark and line, compared by value rather than by turn reference. */
type RowVerdicts = { turn: string; head: TurnHead; result?: string };
const sameVerdicts = (a: RowVerdicts | null, b: RowVerdicts | null) =>
  a === b || !!a && !!b && a.turn === b.turn && a.result === b.result
  && a.head.version === b.head.version && a.head.seats === b.head.seats && a.head.live === b.head.live;
/**
 * Where a row stands in its turn. `hands`: whether it handed what it says to the row right above it. `reply`: the Coordinator's reply of a dialogue, on its own row over your words. `passed`: an instruction the Coordinator passed
 * on of your words, on a row of its own where no reply tells it; `handed`: on a reply, what was passed on of the words it
 * answers, each opened from its slip as in the conversation. `verdicts`: the turn whose verdicts stand under it.
 * `endAbove`: what ended it (your confirmation, or your answer to it) stands right above it, so it does not say it
 * again. `figures`: the turn it ended (when it was asked and the tokens its Runs used), whose time and tokens it
 * says under its words (TurnFigures).
 */
type RowPlace = { hands: boolean; reply: boolean; passed: boolean; answers: boolean; handed: readonly HistoryRow[]; verdicts: RowVerdicts | null; endAbove: boolean; figures: TurnSpan | null };
type RowProps = { row: HistoryRow; open: boolean; /** The target task ids of the `handed` slips that stand open, kept as a row's open state is. */ slipsOpen: string; onSlip: (records: readonly string[], wasOpen: boolean) => void;
  onToggle: (row: HistoryRow, wasOpen: boolean) => void; task: RowTask; gallery: ReadGallery; onFollow: (id: string) => void; embeddedWork: TurnWorkProps | null } & Omit<RowPlace, "hands">;
type RecordProps = RowProps & { /** A jump landed on it (LIT). */ flash: boolean; /** What it handed over the row right above it did not take up: nobody's row stands at its line's end. */ unmet: boolean };
/**
 * The one row of History: every record, whatever its kind or state, is this. Its time on the rail with its dot,
 * then who it came from or went to, what it says, and how it ended when it waits on someone. What is written keeps its
 * ink whatever points at it: colour and weight say only what is yours to do, or what closed and needs no reading.
 */
function RecordRow({ row, flash, unmet, open: wanted, slipsOpen, onSlip, onToggle, task, gallery, onFollow, reply, passed, answers, handed, verdicts, endAbove, figures, turnHead, turnNumber, embeddedWork }: RecordProps & { turnHead?: TurnHead | null; turnNumber?: number }) {
  const setupQuestion = useContext(TaskSetupQuestionContext);
  const { reader: t, ui } = useFeedWords();
  // The request a jump names among those the reply tells, if any: only that reply is drawn again when the jump moves.
  const label = useFeedClock(true);
  const { report, sameTitle: same, outcome } = row;
  const home = report.taskId;
  const request = isInstruction(report);
  // One word for one act, whoever does it (the sender stands next to it): what you tell the Coordinator and what it
  // passes on to the Task are both a request, as its work calls it; either is an answer when it
  // answers a question.
  const kindWord = t(`reportFeed.row.kind.${reply ? "reply" : passed || report.kind === "dialogue" ? answers ? "answer" : "request"
    : report.kind === "report" && report.set === "done" ? "done" : report.kind}`);
  const names = useContext(AgentNames);
  // An instruction says what the Coordinator asked in its own words; the quote of yours it opens with is read open.
  // One that is your words alone says them, without the quote's marks.
  const asked = passed && request && report.description ? previewWords(splitAttachments(report.description, "").words || report.description) : null;
  const words = same ? t("reportFeed.row.sameTitle")
    : reply ? firstReportLine(report.description ?? "")
    : asked ? taskStatement(asked, home)
    : report.carriedOn ? carriedOnWords(report, names, t, ui)
    : historyRecordHeading({
      changed: report.changed, body: report.note?.description ?? report.description, kind: kindWord,
      title: () => {
        if (report.cause) return causeReason(report.cause, ui);
        if (report.kind === "error" || report.kind === "run_end") return t(`history.reasons.${report.text}`, { defaultValue: t("history.reasons.unknown") });
        if (report.kind === "answer") return answerLine(taskStatement(report.quote ?? report.answerText ?? report.description ?? report.text, home)) || kindWord;
        return recordHeading(report);
      },
    }, t, ui);
  const received = report.consumedBy?.length ? t("reportFeed.received") : null;
  const context = { task, gallery, onFollow };
  // The other Task the row names: where an instruction passed on went, or the Task at either end of any other row.
  const ends = rowEnds(row), away = ("own" in ends ? [ends.own] : ends.ends).filter(end => end.taskId && end.party !== "self");
  const elsewhere = passed && home !== task.id ? [{ id: home, title: away.find(end => end.taskId === home)?.title }]
    : away.flatMap((end, at) => away.findIndex(each => each.taskId === end.taskId) === at ? [{ id: end.taskId!, title: end.title }] : []);
  // A row whose closed words are all its open state would show does not open (closedSaysAll, the one rule). Its words
  // are drawn up to two lines, so the rule holds only while they are not cut there: that is measured on the words
  // themselves, closed, and only on such a row (watchCut: one observer, no reads on scroll). Until the first measure
  // comes (before the first paint) the row waits closed, so one asked open (standing, pressed before, named by an
  // address) never shows a body that says nothing more; a row named by a jump then only lights.
  const asks = questionInBody(report);
  // The checks of this turn share the exact same server `[from, to)` span (`turnHeadSpan`) as the Overview turn index,
  // working strip, and resultless footer so History and Overview never disagree on checks added after a report or question.
  const awaitingDone = isWaitingReview(row);
  const pastResult = !!turnHead && !awaitingDone && !asks;
  const checkSpan = (awaitingDone || asks || pastResult) && turnHead ? turnHeadSpan(turnHead) : null;
  const { checks, checksHeld } = useTurnChecks(checkSpan);
  // A question asked of you that closed keeps what it asked in its projection (the text and choices fixed when it was
  // asked), so opening it can read the record even after the wait is gone. A question's body is more than its closed
  // words show even where the record itself says nothing else, so such a row always opens.
  const frozen = !report.note?.description && !report.question && report.kind === "question" && report.askedTo === "user"
    ? task.questions.find(each => each.id === report.id && each.destination.kind === "user" && each.state !== "open")
    : undefined;
  const all = closedSaysAll(row, words, !!(received || elsewhere.length), !!frozen);
  // A Run's end and a failure say their reason whole, on as many lines as it takes: never cut, never measured.
  const uncut = report.kind === "run_end" || report.kind === "error";
  // An instruction's attached files: its first picture beside the closed row; all of them as cards when open.
  const sent = request && report.description ? splitAttachments(report.description, taskFileUrl(home, "")) : null;
  const held = (name: string) => home === task.id ? task.files.find(file => file.name === name) : undefined;
  const sentPicture = sent?.files.find(file => file.media);
  const media = request ? sentPicture?.path && held(sentPicture.path)?.name : firstReportMedia(report.description ?? "") ?? undefined;
  const shownMedia = media && (home !== task.id || isMedia(media) && held(media)) ? media : null;
  // Empty words make no line: nothing to measure, and nothing to hand over when a row gains its words open (a reply
  // arriving).
  const hasLine = !!words || !!shownMedia || !!sent?.files.length;
  const [fits, setFits] = useState<boolean | null>(null);
  const waits = all && !uncut && hasLine && fits === null, opens = !(all && (uncut || !hasLine || fits === true));
  const open = wanted && opens && !waits;
  // Latch before committing: closed rows skip building body elements until first opened, matching DisclosureBody's `seen`.
  const [everOpened, setEverOpened] = useState(open);
  if (open && !everOpened) setEverOpened(true);
  // Opening a waiting question folds its foot away with the body, rather than dropping it at once: the answer place
  // stays first on a phone, and the head moves by the same motion as the body. Every other row keeps the foot open.
  const footFolded = open && !!report.question;
  const takesFoot = report.kind === "report" || report.kind === "review" || report.kind === "question";
  const openCheck = (itemId: string, seq?: number) => openInboxCheck(task.id, itemId, seq);
  const ground = rowGround(row);
  const framed = ground === "turn-past" || ground === "turn-waiting";
  // Single card-footer slot for turn checks across waiting reviews, waiting questions, and past results.
  const footerChecks = awaitingDone
    ? (checks && turnHead ? <ReviewDoneTurnChecks checks={checks} onSelectItem={openCheck} inTray={framed} /> : checksHeld ? <HeldCheckFold inTray={framed} /> : null)
    : asks
      ? (checks && turnHead ? <QuestionTurnChecks checks={checks} onSelectItem={openCheck} inTray={framed} /> : checksHeld ? <HeldCheckFold inTray={framed} /> : null)
      : pastResult
        ? (checks && turnHead ? <PastTurnCheckFooter checks={checks} onSelectItem={openCheck} embedded inTray={framed} /> : checksHeld ? <HeldCheckFold inTray={framed} /> : null)
        : null;
  // Move turn duration and tokens onto the embedded work row when present so header metadata stays clean and unrepeated.
  const headFigures = !embeddedWork ? figures : null;
  const workFigures = embeddedWork && figures ? <TurnFigures span={figures} end={report} compact /> : null;
  // Watched from the words' own ref: the head is a button or not by this answer, so the words are drawn anew when it
  // changes, and the watch moves to them with it. A row that fits is measured on, and opens again once it is cut (a
  // narrower column); one that is cut is measured on while closed, and stops opening once it fits.
  const measured = all && !uncut && !open;
  const titleBox = useRef<HTMLSpanElement>(null);
  const wordsBox = useCallback((box: HTMLSpanElement | null) => {
    titleBox.current = box;
    if (measured && box) return watchCut(box, cut => setFits(!cut));
  }, [measured, words]);
  // The commit the first measure comes in is no move of the row: what it opens then is drawn open at once.
  const settled = useRef(false), still = !settled.current;
  useLayoutEffect(() => { settled.current = !waits; }, [waits]);
  // An instruction's, an answer's or a dialogue's words (yours, or its reply on its own row) are its body's first line;
  // a heading stays in place. Only a preview that gives way to the body needs a hand-over.
  const dialogue = report.kind === "dialogue", firstLine = request || report.kind === "answer" || dialogue;
  const bodySaysIt = !report.note && (!!report.description || dialogue) && firstLine;
  const hand = useHandOver(open && bodySaysIt, still);
  const yours = !!report.userQuestion || outcome?.kind === "waiting" && outcome.on === "you", mine = ground === "yours";
  // How it ended, unless what ended it stands right above it and says so.
  const ended = outcome && !endAbove ? outcome : null;
  // Emphasis belongs to the record, independent of whether its body is open.
  const strong = yours || report.kind === "urgent";
  const faint = same || report.released;
  const copy = opens && (report.note?.description
    ? () => reportCopy(report.note!.title, report.note!.description)
    : recordCopy(report));
  const triggerId = useId();
  const wordsId = useId();
  const expanded = open && !bodySaysIt;
  const labelled = hasLine && !hand.handed ? wordsId : null;
  // The fold measures two lines on close but keeps clipping the full text as its edge moves.
  // Apply the ellipsis only when that edge has arrived.
  const clamped = useFolded(expanded, titleBox);
  const lineLimit = uncut || expanded ? "block" : clamped ? "line-clamp-2" : "block max-h-[2lh]";
  const text = <span id={wordsId} ref={wordsBox} data-row-words dir="auto" title={same ? report.text : undefined}
    className={`min-w-0 text-base ${lineLimit} ${strong ? "font-semibold" : "font-normal"} ${
      faint ? FAINT_WORDS : mine || strong ? LEADING_WORDS : ROW_WORDS}`}>{words}</span>;
  const column = cn("mt-0.5 min-w-0", !shownMedia && "col-span-full");
  // Headings keep the full width. Only lines handed to the body carry their preview beside the text.
  const fileCount = sent && sent.files.length > (shownMedia ? 1 : 0) ? sent.files.length : 0;
  const hasAttachments = !!shownMedia || fileCount > 0;
  const belowTitle = !bodySaysIt && hasAttachments;
  const footOpen = !footFolded && !!(ended || headFigures || (belowTitle && !open));
  // Where the status stays, the faded preview keeps its room, so the status stands still as the row turns.
  const attachments = hasAttachments && <span data-row-attachments
    aria-hidden={expanded || undefined}
    className={cn("pointer-events-none", belowTitle ? [
      "flex-none transition-opacity duration-(--motion-base) motion-reduce:transition-none", expanded && "opacity-0",
    ] : ["col-start-2 row-start-1 justify-self-end", shownMedia && FEED_THUMB])}>
    <span className={cn("flex items-center gap-1.5", shownMedia && "h-8")}>
      {shownMedia && <MediaThumb name={shownMedia} src={taskFileUrl(home, shownMedia, held(shownMedia)?.revision)}
        badge="beside" className="h-full w-12 flex-none rounded-control border border-line" />}
      {fileCount > 0 && <span data-attachment-count className="flex items-center gap-0.5 text-xs text-muted">
        <Icon name="file" className="size-3.5" />{fileCount}</span>}
    </span>
  </span>;
  // Size the preview independently of the turn label and chevron above it.
  const lineGrid = "grid grid-cols-[minmax(0,1fr)_auto] items-baseline";
  const lineSpan = "col-span-4 col-start-1 min-w-0";
  const line = hasLine && (bodySaysIt
    ? <HandedLine hand={hand} className={lineSpan}>
      <span ref={hand.line} className={lineGrid}>
        <span data-row-said-lines className={`${column} block overflow-y-clip`}>{text}</span>
        {attachments}
      </span>
    </HandedLine>
    : opens && !uncut
      ? <DisclosureBody open swap={open ? "open" : "closed"} swapStep="unfold" className={`${lineSpan} mt-0.5`}>{text}</DisclosureBody>
      : <span className={`${lineSpan} mt-0.5`}>{text}</span>);
  // A reply's slips can precede its words. Unfold the line when the reply arrives.
  const [wordless] = useState(!hasLine);
  const leadProps = { row, kindWord, unmet, timeLabel: label(report.at) };
  const metaLine = <>
    {verdicts && verdicts.head.seats > 0
      ? <TakenRecordRowLead {...leadProps} taskId={task.id} verdicts={verdicts} />
      : <RecordRowLead {...leadProps} taken={false} />}
    <span data-row-chevron className={`col-start-4 row-start-1 flex items-baseline justify-self-end ${turnNumber === undefined ? "ml-2 narrow:ml-1.5" : "ml-3"} ${opens ? "" : "invisible"}`}>
      <TextMark><DisclosureChevron open={open} /></TextMark>
    </span>
  </>;
  const setup = setupQuestion !== undefined && setupQuestion === report.id ? <TaskSetupNotice /> : null;
  const work = embeddedWork
    ? <TurnWork {...embeddedWork} inTray={framed} figures={workFigures} notice={setup} />
    : setup && <div className="px-card pb-3"><RowFold label={t("turns.work")}>{setup}</RowFold></div>;
  const hasFooter = !!(footerChecks || work);
  return <><article data-report-card-open={open ? "" : undefined} data-released={report.released} className="relative border-b border-line">
    {/* Each band (record head, footer tray rows) lights and is ringed by itself, edge to edge.
        data-lit also sits on the head's group/row so the row-on variant (variants.css) highlights its chevron on jumps. */}
    <ReaderCardFrame data-record data-lit={flash || undefined} data-yours={mine || undefined} className={GROUND[ground]}>
    <div data-record-head data-ring-band data-fold-surface="" data-lit={flash || undefined} className={RECORD_HEAD_FRAME}>
      <div data-fold-ground="" aria-hidden="true" />
      {opens ? <button id={triggerId} type="button" data-record-toggle data-ring-parent aria-expanded={open} aria-labelledby={labelled ? `${triggerId} ${labelled}` : undefined} onClick={() => onToggle(row, open)} className={RECORD_PRESS}>{metaLine}</button>
        : <div data-row-whole className={RECORD_PRESS_BASE}>{metaLine}</div>}
      {turnNumber !== undefined && <HistoryTurnTrigger taskId={task.id} number={turnNumber} />}
      {report.runId && <CloseRun runId={report.runId} taskId={task.id} />}
      {/* What the Coordinator passed on says first where it went, with the conversation's own slip, on a line of its
          own: the words under it keep their two lines, and it stands the same closed and open. */}
      {passed && <span data-row-slip className="col-span-4 col-start-1 mt-1 flex min-w-0"><TaskSlip task={home} answer={answers} own={home === task.id} bare /></span>}
      {wordless ? <DisclosureBody open={hasLine} className="col-span-4 col-start-1">{line}</DisclosureBody> : line}
      {/* The place to answer, open below, says it waits: the words would push the first choice off a phone's screen. How
          it ended comes first and is never cut for the figures: where both do not fit, the figures go to a line of their own.
          Opening a waiting question folds this line with the record (footFolded); elsewhere the foot stays visible. */}
      {/* A report or a question stands ready to take that line while it is shown (a review begins to wait once its Run
          has ended): the line unfolds, so what stands under it slides down rather than jumping. */}
      {(ended || headFigures || takesFoot || belowTitle) && <DisclosureBody open={footOpen} swap={opens ? (open ? "open" : "closed") : undefined} className="col-span-4 col-start-1">
        <span data-row-foot className="mt-0.5 flex min-w-0 items-center gap-x-2 text-xs">
          <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
            {ended && <RowEnd outcome={ended} />}{headFigures && <TurnFigures span={headFigures} end={report} />}</span>
          {belowTitle && attachments}
        </span>
      </DisclosureBody>}
    </div>
    <DisclosureBody key={waits ? "waits" : "measured"} open={open} takes={bodySaysIt ? hand : undefined}>{everOpened && <div className={`min-w-0 px-card pt-1 narrow:pt-0 ${copy ? "pb-1" : "pb-3"} font-normal ${LEADING_WORDS}`}>
      {same && <p className="mb-2 text-base font-medium">{report.text}</p>}
      {row.asks && <p data-row-asks className="mb-2 text-xs text-muted">{t("reportFeed.row.answerTo", { question: row.asks })}</p>}
      {report.quote && report.kind === "answer" && <p className="mb-2">{report.quote}</p>}
      {report.note?.description
        ? <><MarkdownBody text={report.note.description} task={task} onFollow={onFollow} gallery={gallery} galleryReportKey={reportNoteKey(report.key)} inHistory />
          <RowFold label={t("reportFeed.sentBody")}><RecordBody report={report} {...context} copy /></RowFold></>
        : <RecordBody report={report} {...context}>
          {asks && <FeedWaitingActions question={asks} framed={framed} gallery={gallery} galleryReportKey={report.key} onFollow={onFollow} />}
          {frozen && <ClosedQuestion task={task} asked={frozen} answer={row.answer} framed={framed} gallery={gallery} galleryReportKey={report.key} onFollow={onFollow} />}
        </RecordBody>}
      {/* Where it leads (another Task it names) or that it was taken in: a line of its own under what it says. */}
      {(received || elsewhere.length > 0) && <div data-row-ways className="mt-2">{received && <p data-row-received className="m-0 text-xs text-muted">{received}</p>}
        {elsewhere.length > 0 && <RowWays elsewhere={elsewhere} onFollow={onFollow} />}</div>}
      {row.older.length > 0 && <RowFold label={t("reportFeed.row.older", { n: row.older.length })} holds={row.older.map(each => each.key)}>
        <ol className="m-0 list-none p-0">{row.older.map(each => {
          const copied = recordCopy(each);
          return <li key={each.key} data-folded-report={each.key} className="border-t border-line py-2">
            {/* Match the timestamp and copy control of the folded record. */}
            <p className="mb-1 flex items-center justify-between gap-2 text-xs tabular-nums text-muted"><time dateTime={each.at}>{label(each.at)}</time>
              {copied && <CopyButton clip={() => textClip(copied())} label={t("reportFeed.copy")} className="-my-1.5 size-7 min-h-7" />}</p>
            <RecordBody report={each} {...context} /></li>;
        })}</ol></RowFold>}
      {report.causes?.length ? <ul className="mt-2 m-0 list-none p-0 text-xs text-muted">{report.causes.map(cause => <li key={cause.id}>
        <button type="button" onClick={() => onFollow(cause.taskId)} className="min-h-7 text-left underline hover:text-ink narrow:min-h-11">
          {t("reportFeed.row.cause", { at: label(cause.at), title: cause.title || t("reportFeed.row.kind.report") })}</button></li>)}</ul> : null}
      {/* Copy lives inside the disclosure so the first line keeps its width in both states. */}
      {copy && <BodyCopy text={copy} />}
    </div>}</DisclosureBody>
    {!reply && <RecordPassMarks record={report.id} className="px-card pb-3" />}
    {hasFooter && (framed ? (
      <div data-turn-footer-tray data-row-cut="" data-fold-surface="" className="stack-group overflow-clip rounded-b-(--corner-inner) border-t border-line bg-history-tray-ground">
        {footerChecks}
        {work}
      </div>
    ) : (
      <>
        {footerChecks}
        {work}
      </>
    ))}
    {/* Under the reply, closed or open, what was passed on of your words, one slip for each Task as the conversation
        has: each opens what the Task was told under itself. A jump to one of those records lands on its slip
        (readerEventElement), which History opens as it does a row. */}
    {handed.length > 0 && <ReplySlips handed={handed} open={slipsOpen} onToggle={onSlip} task={task} context={context} />}</ReaderCardFrame>
  </article>
    {/* How the turn's result was taken stands under the record it was taken on, its words on the record's own left
        edge (HISTORY_INSET): outside the record, so pointing at it does not point at the record, and a ground's room below it
        (--ground-room), so the record's ground, pointed at or lit, never sits on its words. A result taken as it is
        has no line here: its record says so (useTakenAsIs). */}
    {verdicts && <div className="[--gutter:var(--history-inset)] has-[[data-turn-verdicts]]:pt-(--ground-room)"><HeldVerdicts task={task.id} turn={verdicts.turn} head={verdicts.head} result={verdicts.result} /></div>}
  </>;
}

type RecordRowLeadProps = { row: HistoryRow; kindWord: string; unmet: boolean; timeLabel: string; taken: boolean };
/** The row's rail time and party line; separated so only verdict rows with work subscribe to `useTakenAsIs`. */
function RecordRowLead({ row, kindWord, unmet, timeLabel, taken }: RecordRowLeadProps) {
  const { report } = row;
  const name = rowEnds(row), pair = "ends" in name && namesRecipient(row);
  const toward = unmet && !pair && "ends" in name && namesUnmetRecipient(row) ? name.ends[1] : null;
  return <>
    <RailTime tinted mark={report.finish || taken ? FINISH_MARK : { kind: "said", tone: reportTone(report) }}><time dateTime={report.at}>{timeLabel}</time></RailTime>
    <RowName name={name} kindWord={kindWord} pair={pair} toward={toward} times={row.older.length + 1} urgent={report.kind === "urgent"} taken={taken} className="ml-2 narrow:ml-1.5" />
  </>;
}
/** Result rows of turns with work read whether every verdict adopted the result as-is (TakenWord and finish check). */
function TakenRecordRowLead({ taskId, verdicts, ...rest }: Omit<RecordRowLeadProps, "taken"> & { taskId: string; verdicts: RowVerdicts }) {
  const taken = useTakenAsIs(taskId, verdicts.turn, verdicts.head);
  return <RecordRowLead {...rest} taken={taken} />;
}

/**
 * A reply's slips: the records passed on to each Task (a repeat folded under one with it), newest first, on one slip, so
 * a request and the answer it carried read as the one thing handed over, as the conversation's slip says it. The slip
 * is where each of its records lands (`data-slip-records`); open, it is the place of its newest record, and each other
 * record's words the place of their own (`data-folded-report`). They are the last thing in the reply's row, so the room
 * under them is the row's own (padding, inside its ground), as deep as under a row's last line of words: a margin there
 * left the row, and its ground, pointed at, ended on the slip's edge. They are an item of the list too: words that come in
 * above them move them down, rather than leave them jumping under the row's new foot.
 */
function ReplySlips({ handed, open, onToggle, task, context }: { handed: readonly HistoryRow[]; open: string; onToggle: (records: readonly string[], wasOpen: boolean) => void; task: RowTask; context: { task: RowTask; gallery: ReadGallery; onFollow: (id: string) => void } }) {
  const shown = open ? new Set(open.split(" ")) : null;
  const slips = groupReplySlips(handed);
  return <div data-row-slips className="flex flex-col items-start gap-1.5 px-card pb-3 narrow:gap-3">{[...slips].map(([to, rows]) => {
    const records = rows.flatMap(each => [each.report, ...each.older]), told = records.filter(each => each.description);
    const isOpen = !!shown?.has(to), head = records[0]!.key;
    // Closed, it is no place of its own, so Back leaves it closed. Its way to the Task is the conversation's: no Task
    // reference of the row (those are counted to mark the one followed on Back), so it shifts none of them, and Back
    // from it marks none (followAway).
    return <div key={to} data-folded-report={isOpen ? head : undefined} data-slip-records={records.map(each => each.key).join(" ")} className="w-full">
      <ReplySlip task={to} answer={rows.some(carriesAnswer)} open={isOpen} onToggle={() => onToggle(records.map(each => each.key), isOpen)}
        {...to === task.id ? { own: true } as const : { own: false, onOpen: () => followAway(() => context.onFollow(to)) } as const}>
        {told.length > 0 && told.map((each, at) => <div key={each.key} data-folded-report={each.key === head ? undefined : each.key} className={at ? "mt-3 border-t border-line pt-3" : undefined}>
          <RecordBody report={each} {...context} copy /></div>)}</ReplySlip></div>;
  })}</div>;
}

/** A failed Run that still waits for a decision can be closed from its row. */
function CloseRun({ runId, taskId }: { runId: string; taskId: string }) {
  const { t } = useTranslation("reader");
  const disabled = useWriteDisabled(taskId);
  return <Button variant="outline" size="small" className="relative z-1 col-start-5 row-start-1 ml-2" disabled={disabled}
    onClick={() => useDialogStore.getState().openRun({ runId })}>{t("people:records.close")}</Button>;
}

/**
 * What a record copies, with its Markdown as written: a report its title and body; an instruction, an answer or a
 * dialogue's reply its body alone (their words are its first line); words with no body, those words. Nothing to copy, null.
 */
function recordCopy(report: ReportEvent): (() => string) | null {
  if (report.description) { const description = report.description, whole = isInstruction(report) || report.kind === "answer" || report.kind === "dialogue";
    return () => reportCopy(whole ? "" : report.text, description); }
  return report.kind === "dialogue" && report.text ? () => report.text : null;
}

/**
 * What a record says, as its row opens it: its words, then what it asks (`children`). A folded record can include
 * its own copy action with its words.
 */
function RecordBody({ report, task, gallery, onFollow, copy, children }: { report: ReportEvent; task: MarkdownTask; gallery: ReadGallery; onFollow: (id: string) => void; copy?: boolean; children?: ReactNode }) {
  // A dialogue's body is your words whole, then the reply.
  const yours = report.kind === "dialogue" && report.text ? <p data-row-said-words dir="auto" className="mb-2 whitespace-pre-wrap last:mb-0">{taskStatement(report.text, report.taskId)}</p> : null;
  const copied = copy ? recordCopy(report) : null;
  if (!report.description) return <>{yours}{children}{copied && <BodyCopy text={copied} />}</>;
  const home = report.taskId, request = isInstruction(report), galleryKey = report.key;
  const held = (name: string) => home === task.id ? task.files.find(file => file.name === name) : undefined;
  // A request carrying reference data (from an automation or the external SDK) ends with where the AI reads what
  // was handed over: the person reads it as one line in their words (HandedInput). Match both this task and this
  // request's own ID so the same words quoted in another request stay as written.
  const found = request ? splitAutomationInputNote(report.description) : null;
  const handed = found?.task && found.task === home && found.request === report.id ? found : null;
  const sent = request ? splitAttachments(handed?.words ?? report.description, taskFileUrl(home, "")) : null;
  const openAttachment = (path: string) => {
    const image = gallery().find(item => item.reportKey === galleryKey && item.path === path);
    if (image) useViewStore.getState().setImage(image.id);
    else openReaderFile(home, path);
  };
  return <>
    {yours}
    {sent ? <>{sent.words && <MarkdownBody text={taskStatement(sent.words, home)} task={task} onFollow={onFollow} gallery={gallery} galleryReportKey={galleryKey} inHistory />}
        <AttachmentCards className={sent.words ? "mt-2" : undefined} cards={sent.files.map(file => {
          const saved = held(file.path);
          return { id: file.path, name: file.name, size: saved?.size,
            src: file.media && saved ? taskFileUrl(home, saved.name, saved.revision) : null, open: () => openAttachment(file.path) };
        })} />{handed?.task && <HandedInput task={handed.task} request={handed.request} />}</>
      : report.kind === "answer" ? <MarkdownBody text={report.description} task={task} onFollow={onFollow} gallery={gallery} galleryReportKey={galleryKey} inHistory />
      : <ReportBody text={report.description} sourceTaskId={home} parentTask={task} gallery={gallery} galleryReportKey={galleryKey} inHistory onFollow={onFollow}
        files={report.kind === "dialogue" && report.answerFiles ? answerBodyFiles({ id: report.answerFiles.requestId, answerFiles: report.answerFiles.files }) : undefined} />}
    {children}
    {copied && <BodyCopy text={copied} />}
  </>;
}

/** What a row holds under its own words and stays closed until asked for: the words sent under a note, the earlier repeats. */
function RowFold({ label, holds, children }: { label: string; holds?: string[]; children: ReactNode }) {
  const named = useViewStore(state => !!state.event && !!holds?.includes(state.event));
  const [open, setOpen] = useState(named);
  useEffect(() => { if (named) setOpen(true); }, [named]);
  const holdsKey = open && holds?.length ? holds.join(" ") : "";
  const holdKeys = useContext(FeedHoldKeys);
  useLayoutEffect(() => {
    if (!holdsKey || !holdKeys) return;
    return holdKeys(holdsKey.split(" "));
  }, [holdsKey, holdKeys]);
  return <div className="mt-4 border-l border-line pl-3 text-sm">
    <DisclosureRow open={open} onClick={() => setOpen(!open)} className={MORE_LINE}>{label}</DisclosureRow>
    <DisclosureBody open={open}>{children}</DisclosureBody>
  </div>;
}

/**
 * Open, a row leads on to each other Task it names (the one it came from, the one it went to). That Task is followed as any task reference in the row is (followReference: Back reopens this row
 * and marks the way taken).
 */
function RowWays({ elsewhere, onFollow }: { /** Each other Task it names, with its title, said in the way's label. */ elsewhere: readonly { id: string; title?: string }[]; onFollow: (id: string) => void }) {
  const { reader: t } = useFeedWords();
  const openWords = (way: { id: string; title?: string }) => way.title ? t("reportFeed.row.openTask", { task: `${way.id} ${way.title}` }) : undefined;
  return <div className="flex flex-wrap gap-x-4 text-xs">
    {elsewhere.map(way => <button key={way.id} type="button" data-row-open data-task-reference={way.id} title={openWords(way)} aria-label={openWords(way)} onClick={event => followReference(event.currentTarget, way.id, () => onFollow(way.id))} className={WAY}>
      {t("reportFeed.row.openTask", { task: way.id })}<Icon name="right" className="size-3" /></button>)}</div>;
}

/**
 * A History row's words take one of three colours, by what they are, whatever the row's kind (the work's own rows,
 * TurnJob, keep the same rule): the words read first, in ink (LEADING_WORDS: the body of an open row, your own words and what
 * waits on you); other headings and previews (ROW_WORDS below); and a row that no longer stands or only repeats the one above it, a step lighter
 * (FAINT_WORDS). Who and when, and the figures, are said apart from the words, in soft.
 */
const LEADING_WORDS = "text-ink";
const FAINT_WORDS = "text-soft";
/** A way on from an open instruction. */
const WAY = "inline-flex min-h-7 items-center gap-1 text-ink underline-offset-2 hover:underline narrow:min-h-11";
/** Record headings and previews share their ink with the words of the work going on now. */
const ROW_WORDS = "text-row-words";
/** Where a row's rail mark stands from its words' edge (RailTime), the same in every grounded row. */
const GUTTER = "[--gutter:calc(var(--lead)+var(--history-inset))]";
/**
/**
 * A record's box, and its ground. Its words keep their ink whatever points at it or lights it: each band (the record
 * head, the footer tray's rows) lights under the pointer, is pressed and is ringed by itself, edge to edge, so the
 * card's ground stays calm and pointing at a footer row never lights the head above it. Open or closed, the record
 * keeps the ground rowGround gives it and the room outside it never changes, so opening moves nothing but what it
 * shows. Jumped to (data-lit), the card takes its stepped ground and an inset ring (LIT). Every band pads by one
 * inset (px-card), so words align across framed cards, plain rows and the working card; the rail mark still stands
 * outside on the rail (--gutter, RailTime).
 */
const RECORD_BOX = `relative ${GUTTER}`;
/**
 * A row a jump landed on (data-lit) is ringed as well as grounded, the ring a reply's move lands on (reader.css
 * [data-reply-flash]) drawn inside its edge: a ground as light as the one pointed at is not enough to find where a jump
 * landed, and a ring finds it without changing anything inside the row. It is the jump's alone, so it stands whether
 * or not the pointer is on the row it landed on.
 */
const LIT = "data-lit:outline-2 data-lit:-outline-offset-2 data-lit:outline-muted";
const RECORD = `${RECORD_BOX} frame-control-0 stack data-lit:bg-hover ${LIT}`;
/** Framed History records absorb their 1px border inside --history-inset so rail marks, text, and chevrons align with unframed rows. */
const FRAMED_RECORD_BOX = `${RECORD_BOX} ${GROUND_ROOM} frame-control-0 frame-lined stack [--card-px:calc(var(--history-inset)-1px)] transition-colors`;
/**
 * Your own rows, an automation's requests among them, stand in the turn cards' frame, on a ground of your colour, so
 * going back through it finds what was asked in your words at a glance; lit, the ground goes a step deeper and stays
 * yours. A question put to you stands in a cool slate frame beside these once it was answered (TURN_PAST_RECORD), and
 * takes a crisper frame while waiting on your answer (TURN_WAITING_RECORD).
 */
const YOUR_RECORD = `${FRAMED_RECORD_BOX} border-you-line bg-you-ground data-lit:bg-you-hover ${LIT}`;
/**
 * Past turn outcomes (owner reports/reviews and answered user questions) stand on a quiet cool slate card with a
 * hairline border, open and closed alike. Lit from elsewhere, the ground goes a step deeper.
 */
const TURN_PAST_RECORD = `${FRAMED_RECORD_BOX} border-history-turn-line bg-history-turn-ground [--card-ground:var(--history-turn-ground)] data-lit:bg-history-turn-hover ${LIT}`;
/** Turn outcomes still waiting on you (waiting review or open user question) take a deeper cool slate tint and crisper border. */
const TURN_WAITING_RECORD = `${FRAMED_RECORD_BOX} border-history-turn-wait-line bg-history-turn-wait [--card-ground:var(--history-turn-wait)] data-lit:bg-history-turn-wait-hover ${LIT}`;
/** The one place a row's ground is chosen, so each kind's ground is set once and no row builds one of its own. */
const GROUND: Record<RowGround, string> = { plain: RECORD, yours: YOUR_RECORD, "turn-past": TURN_PAST_RECORD,
  "turn-waiting": TURN_WAITING_RECORD };
/** A record's head grid. A band of its frame's stack, padded like every band below it. Its rows keep their own heights
 * from the top (content-start), and its first line with its padding makes the 44px a phone's press needs: a floor on
 * the band would leave room under that line once an open row's words have gone to its body, and it would shrink by less than they took.
 * Pointed at or pressed (through its press), the band takes the ground, clear of its card's edges and lines (reader.css). */
const RECORD_HEAD_FRAME = "group/row band-ground after:content-none grid grid-cols-[auto_minmax(0,1fr)_auto_auto_auto] content-start items-baseline px-card py-2 narrow:py-3";
/** Only row 1's phrasing content sits inside the trigger button; its ::after stretches across [data-record-head] so sibling
 * controls (HistoryTurnTrigger, CloseRun) and the title, preview and foot never nest inside a <button>.
 * The head band takes its hover and press (reader.css) and the press's ring (`data-ring-parent` on the press, `data-ring-band` on the band, base.css). */
const RECORD_PRESS_BASE = "col-start-1 col-end-5 row-start-1 grid min-w-0 grid-cols-subgrid items-baseline text-left narrow:min-h-5";
const RECORD_PRESS = `${RECORD_PRESS_BASE} after:absolute after:inset-0 after:content-['']`;
/** The compact heading used outside a full record card. */
const RECORD_HEAD = "grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] content-start gap-x-2 py-2 text-left narrow:min-h-11 narrow:gap-x-1.5 narrow:py-3";

/**
 * What a History row is, then who it was between (history-rows' rowName): the one it came from on the left, the one it
 * went to on the right, as short tags and the arrow. Shared by every History row head (records and WorkRow alike).
 * What it is comes first, right after the time, so rows can be read down by kind. A screen reader hears it as words.
 * The head is one line: where that is too short for the kind and the parties, only the agents' words are ellipsized
 * (PartyTag). What still does not fit once they have nothing left to give is cut where the line ends, never laid over
 * what stands beside it; only its sides are cut, so marks and letters keep their height. Trailing status (`after`, such
 * as WorkRow's WorkingSince) goes to the line below only where it does not fit beside them whole.
 */
function RowName({ name, kindWord, pair = false, toward = null, times = 1, urgent = false, taken = false, className = "", after }: {
  name: HistoryRow["name"];
  kindWord: string;
  /** Two ends are named with an arrow between them (namesRecipient). */
  pair?: boolean;
  /** Unmet recipient tag shown quietly after who said it (namesUnmetRecipient). */
  toward?: NameEnd | null;
  /** Combined record count when repeated rows are folded (shown when > 1). */
  times?: number;
  urgent?: boolean;
  /** Its result was taken as it is (useTakenAsIs). */
  taken?: boolean;
  className?: string;
  /** Trailing inline status (such as WorkRow's live WorkingSince), on the line below where it does not fit. */
  after?: ReactNode;
}) {
  const { reader: t } = useFeedWords(), names = useContext(AgentNames);
  const words = (end: NameEnd) => [t(`reportFeed.row.party.${end.party}`), end.automationId ?? end.taskId, end.agent && modelLabel(end.agent, names).full, end.title].filter(Boolean).join(" ");
  const said = "own" in name ? t("reportFeed.row.own", { who: words(name.own) })
    : t("reportFeed.row.between", { from: words(name.ends[0]), to: words(name.ends[1]) });
  // The line itself keeps the 1px its tags stand out above and below its words (their py-px). A phone's tags
  // stand on the line with none.
  return <span data-row-name className={`col-start-2 row-start-1 flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 py-px narrow:gap-x-2 narrow:py-0 text-xs text-soft ${className}`}>
    <span data-row-said className="sr-only">{said}</span>
    <span className="flex min-w-0 max-w-full items-baseline gap-x-1 overflow-x-clip whitespace-nowrap narrow:gap-x-0.5">
      <span data-row-kind className={`flex-none ${urgent ? "font-semibold text-turn" : ""}`}>{kindWord}</span>
      {times > 1 && <span data-row-times className="flex-none tabular-nums">{t("reportFeed.row.times", { n: times })}</span>}
      {/* Taken as it is, it says so in the verdict's own word and colour, beside what it is: one word, not who pressed it,
          set apart by a dot so it is not read with the count before it ("2 times adopted"). */}
      {taken && <><span aria-hidden className="flex-none">·</span><span data-row-taken className="flex-none font-semibold text-done">{t("turns.end.adopted")}</span></>}
      <span data-row-ends className="-my-px flex min-w-0 items-baseline gap-x-1 narrow:my-0 narrow:gap-x-0.5">
        <PartyTag end={"own" in name ? name.own : name.ends[0]} pair={pair} />
        {pair && "ends" in name && <><TextMark className="narrow:mx-px"><Icon name="arrowRight" data-row-arrow className="size-3.5 narrow:size-3 text-muted" /></TextMark>
          <PartyTag end={name.ends[1]} pair /></>}
        {toward && <TowardTag end={toward} />}
      </span>
    </span>
    {after}
  </span>;
}

/** The feed's width (px) under which a row that names two ends says neither's agent: both at their longest need this much. */
const TIGHT_FEED = 640;
/** Whether the feed measured last was tight: what the next one is first drawn as, before it has a width of its own. */
let lastFeedTight = true;
/** Each kind of party's one look (styles/reader.css gives its colour): people round, a member a ring, Tasks square, each with its own mark. */
const PARTY_MARK = { you: "human", coordinator: "chat", automation: "automation", member: "member", self: "thisTask", parent: "parentTask", child: "childTask", other: "otherTask" } as const satisfies Record<NameEnd["party"], IconName>;
const PERSON = new Set<NameEnd["party"]>(["you", "coordinator", "automation", "member"]);

/** A party's mark before its words, centred on their capitals (TextMark): every tag of who, and a working child's line. */
function PartyMark({ party }: { party: NameEnd["party"] }) {
  return <TextMark><Icon name={PARTY_MARK[party]} className="party-mark size-3.5" /></TextMark>;
}

/**
 * One end of a row as a tag, the same on a closed row and an open one: its kind's mark, who it is, then the agent its
 * Run ran (opus(high)) wherever its record or its Task's people say one (you have none). The parent is its one word
 * (there is one), an automation its word and ID, a child or any other Task its ID (a Task has many children, and rows from several stand together), a
 * person their word, and the Coordinator and the open Task their role, as the work details name them. Where the line
 * is too short for all of it, only the agent's words give way, its name and effort cut together at their end
 * (AgentLabel). Who it is is cut at the line's end only where the agent has nothing left to give (RowName). In a tight
 * feed, a row with two parties keeps their agent names in its accessible label. Task titles are available on the tag;
 * RowWays links to the task below the record.
 */
function PartyTag({ end, pair }: { end: NameEnd; /** It is one of the two ends a row names. */ pair?: boolean }) {
  const { reader: t } = useFeedWords();
  const agentNames = useContext(AgentNames);
  const agent = end.agent && modelLabel(end.agent, agentNames);
  const kin = end.party === "parent";
  const task = !PERSON.has(end.party) && end.party !== "self";
  const id = task && !kin ? end.taskId : end.automationId;
  // The Coordinator and the owner are their role; a member with an agent is that agent (its mark says it is a member).
  const role = end.party === "coordinator" || end.party === "self";
  const word = kin ? t(`reportFeed.row.party.${end.party}`) : role || (!end.agent && PERSON.has(end.party)) ? t(`reportFeed.row.tag.${end.party}`) : null;
  const title = end.party === "coordinator" ? t("ui:role.coordinatorDescription") : kin ? [end.taskId, end.title].filter(Boolean).join(" ") : end.title;
  // A party's mark is a glyph with room of its own in its box; an agent's mark fills its box, so after words it takes
  // that room as a margin and stands as far from them as the other marks do.
  // It narrows only as far as its agent's words are ellipsized: narrowed further, what follows it lies over its words.
  return <span aria-hidden data-row-end={end.party} title={title} className="party-tag inline-flex min-w-min items-baseline gap-1 whitespace-nowrap py-px narrow:gap-0.5 narrow:py-0">
    <PartyMark party={end.party} />
    {word && <span data-row-party className={`flex-none ${end.party === "self" ? "" : "font-semibold"}`}>{word}</span>}
    {id && <span data-row-task className="flex-none font-semibold tabular-nums">{id}</span>}
    {agent && <AgentLabel data-row-agent joined label={agent} agent={end.by} className={`[&_[data-agent-effort]]:ms-0.5 ${word || id ? "ms-1" : ""} ${pair ? "group-data-feed-tight/feed:hidden" : ""}`} />}
  </span>;
}

/**
 * Who a row went to, where its line leads to no row: an arrow and that party's mark, in its colour, and its word where
 * the feed is not tight. It is lighter than a tag (no weight, no agent) and never narrows: the sender's agent before it
 * is cut first. A phone leaves it out altogether; the row's words for a screen reader still name it.
 */
function TowardTag({ end }: { end: NameEnd }) {
  const { reader: t } = useFeedWords();
  const word = t(`reportFeed.row.tag.${end.party}`);
  return <span aria-hidden data-row-toward={end.party} title={word} className="party-tag inline-flex flex-none items-baseline gap-1 whitespace-nowrap text-muted narrow:hidden">
    <TextMark><Icon name="arrowRight" className="size-3.5" /></TextMark>
    <PartyMark party={end.party} />
    <span className="group-data-feed-tight/feed:hidden">{word}</span>
  </span>;
}

/** How a question or a review ended, or who it waits on, said under its words in one way. */
function RowEnd({ outcome }: { outcome: RowOutcome }) {
  const { reader: t } = useFeedWords();
  // The time follows a "·" in "answered · Yesterday 16:51", so it is said as a label.
  const clock = useFeedClock(true);
  const party = (who: NameEnd["party"]) => t(`reportFeed.row.party.${who}`);
  const words = outcome.kind === "answered" || outcome.kind === "confirmed" ? t(`reportFeed.row.end.${outcome.kind}`, { who: party(outcome.who), at: clock(outcome.at) })
    // Waiting on you says "your review"; the others name their party.
    : outcome.kind === "waiting" ? t(`reportFeed.row.end.${outcome.review ? "waitingReview" : "waiting"}${outcome.on === "you" ? "You" : ""}`, { who: party(outcome.on) })
    : outcome.kind === "closed" ? t(`reportFeed.row.end.closed.${outcome.why}`)
    : t(`reportFeed.row.end.${outcome.kind as "again" | "replaced" | "resumed"}.${(outcome as { question: boolean }).question ? "question" : "review"}`);
  const yours = outcome.kind === "waiting" && outcome.on === "you";
  return <span data-row-end-words className={`min-w-0 break-words ${yours ? "font-medium text-turn" : "text-soft"}`}>{words}</span>;
}

const useTaskPeople = () => useContext(TaskPeople);
/**
 * Who a row is between, as its head and its open body both say it: a stop the AI stack carried on goes from the AI that
 * stopped to the one that took over, not back to its requester.
 */
function rowEnds(row: HistoryRow): HistoryRow["name"] {
  const { carriedOn, recipient } = row.report;
  return carriedOn && recipient && "ends" in row.name
    ? { ends: [row.name.ends[0], { ...row.name.ends[0], agent: carriedOnAgent(recipient), by: recipient.profileKey }] } : row.name;
}
const carriedOnAgent = (agent: NonNullable<ReportEvent["recipient"]>) =>
  runAgentLabel({ agent: agent.profileKey, modelId: agent.modelId ?? null, effort: agent.effort ?? null });
const carriedOnReason = (cause: ReportEvent["cause"], t: TFunction<"reader">, ui: TFunction<"ui">) =>
  cause ? limitName(cause, ui) : t("reportFeed.row.carriedOn.error");
function carriedOnWords(report: ReportEvent, names: readonly ModelName[], t: TFunction<"reader">, ui: TFunction<"ui">): string {
  const reason = carriedOnReason(report.cause, t, ui);
  const next = report.recipient;
  return next ? t("reportFeed.row.carriedOn.to", { reason, next: `${next.profileKey} ${modelLabel(carriedOnAgent(next), names).short}` })
    : t("reportFeed.row.carriedOn.next", { reason });
}

/** The most recently finished turn can still need its first detail read when its live snapshot leaves History. */
function useLastLiveTurn(scope: string, live: LiveWorkingTurnDTO | null | undefined) {
  const [shown, setShown] = useState(() => ({ scope, live, finished: null as LiveWorkingTurnDTO | null }));
  if (shown.scope === scope && shown.live === live) return shown.finished;
  // undefined means no qualified History window. null is a qualified window with no running turn.
  const sameHistory = shown.scope === scope && live !== undefined;
  const finished = !sameHistory ? null : shown.live && shown.live.key !== live?.key ? shown.live : shown.finished;
  setShown({ scope, live, finished });
  return finished;
}

/** Parents whose work below was unfolded, so coming Back from a child finds the row as it was left. */
const unfoldedBelow = new Set<string>();

/** The agent and model a person in the card stands for: their Run's, or before it is made those of their last one. */
function rowAgent({ placementId, run }: AtWork, people: PeopleIndex | null) {
  if (run) return { agent: run.agent, label: runAgentLabel(run) };
  const placement = people?.placements.get(placementId);
  const agent = placement?.profileKey ?? "";
  return { agent, label: placement && people ? placementAgentLabel(placement, people) : agent };
}

function FeedAgentNames({ historyNames, children }: { historyNames: readonly ModelName[]; children: ReactNode }) {
  const { rows, work, unfolded } = useContext(WorkingView)!;
  const shownWork = unfolded ? work : work.slice(0, 1);
  const names = [...historyNames, ...[...rows, ...shownWork.flatMap(item => item.person ?? [])]
    .flatMap(({ run }) => run ? [agentModelName(run.modelId, run.effort, run.agent)] : [])];
  // Runtime activity updates do not change the set, so memoized History tags only redraw when their names change.
  const namesKey = JSON.stringify(names);
  const agentNames = useMemo(() => names, [namesKey]);
  return <AgentNames.Provider value={agentNames}>{children}</AgentNames.Provider>;
}
/**
 * The card of the work going on, here or below, and the turn it is for: one place for the same work. It stands at the top
 * of the column until its turn is drawn, then at the top of that turn (WorkingCard's `place`); either way under a question
 * or review waiting on you that the work asked (askedNow, turnRail). Every person in it is a row
 * of one shape (WorkingLead): state and time worked, who, model; what they were asked; their latest words; their latest
 * step (RunSteps). The responsible person (whom the input sends to; otherwise the first member) leads. A row is pressable
 * only where it has more to open (words cut short, steps); each child whose work goes on is a line that leads to it
 * (atWork); and at its foot the way to the turn's exchanges and finished reports (LiveFlow). Each working line ends with how full its agent's conversation is (ContextMeter).
 * It reads only each Run's latest activity, never the agent's output log, and
 * FeedWorkingRows reads the subtree and shares exactly the rows drawn here with the name scope.
 */
type WorkingCardProps = {
  task: TaskDetail;
  liveTurn: FeedTurn | null;
  liveWorkingTurn: LiveWorkingTurnDTO | null;
  named: string | null;
  rowTask: RowTask;
  onFollow: (id: string) => void;
  inTurn?: boolean;
  /** True when the enclosing FeedTurnSection already carries `data-turn` for this same turn key. */
  ownTurn?: boolean;
  /** False when a waiting question/review record in the same turn already renders this turn's checks. */
  showChecks?: boolean;
};

const WorkingRow = memo(function WorkingRow(props: WorkingCardProps) {
  return useContext(HasWorkingRows) ? <WorkingCard {...props} /> : null;
});

const firstTurnAsk = (asks: readonly HistoryRow[]) =>
  [...asks].reverse().find(row => row.flow.from.party === "you") ?? asks.at(-1);

/**
 * In its turn (`place`), the card is the owner's row of the turn's work, going on now: on the owner's line, joined to what
 * handed it on, at the top of the turn or under what waits on you in it; the way to the whole work is then its details.
 * At the top of History, before its turn is drawn, it says which words it is for.
 */
const WorkingCard = memo(function WorkingCard({ task, liveTurn, liveWorkingTurn, named, rowTask, onFollow, inTurn = false, ownTurn = false, showChecks = true }: WorkingCardProps) {
  const { t } = useTranslation("reader");
  const { rows, work, unfolded, unfold } = useContext(WorkingView)!;
  const key = liveWorkingTurn?.key ?? liveTurn?.key ?? null;
  const head = liveWorkingTurn?.head ?? liveTurn?.head ?? null;
  const workChosen = useTurnWorkChosen(key);
  const disclosure = useTurnLiveDisclosure(key);
  const turn = useMemo((): TurnWorkProps | null => {
    if (!key || !head) return null;
    const matched = liveTurn && liveTurn.key === key ? liveTurn : null;
    return {
      turnKey: key, result: matched?.above[0]?.key, head, records: matched?.work ?? NO_ROWS,
      open: workChosen.open, rowStates: workChosen.rowStates,
      onRowOpenChange: workChosen.setFlowRowOpen, named, setOpen: workChosen.openWork, task: rowTask, onFollow,
    };
  }, [key, head, liveTurn, workChosen.open, workChosen.rowStates, workChosen.setFlowRowOpen, workChosen.openWork, named, rowTask, onFollow]);
  const liveWork = liveWorkingTurn && (!liveTurn || liveWorkingTurn.key === liveTurn.key) ? liveWorkingTurn.work : null;
  const asks = liveTurn?.asks ?? NO_ROWS;
  const runs = useMemo(() => rows.flatMap(row => row.run ?? []), [rows]);
  const live = useLiveTurn(turn, liveWork, runs, disclosure);
  const hidden = unfolded ? 0 : work.length - 1;
  const [first, ...more] = work, lead = rows[0];
  // The card also lists who waits for a turn: it is in the working colour only while one of them is at work.
  const going = [...rows, ...work].some(each => each.run && isWorking(each.run));
  // The turn's first words of yours, or else whatever asked for it.
  const said = firstTurnAsk(asks);
  const ask = said ? { at: said.report.at, words: recordHeading(said.report) || said.report.text } : null;
  // The Tasks past the first unfold under it as every History disclosure does (DisclosureBody), not at once.
  // The card stands between the edges the boxes of work below do, with their room inside. First in the column, it hides the rail over its mark.
  // In its turn it keeps a row's room after it. Its mark is
  // the dot every row has (LIVE_DOT), in the colour of its line: it stands on the row itself, its
  // ground's room (GROUND_ROOM) and 23px down (the middle of the lead's head line, --dot), so nothing that opens
  // inside the card moves it off the rail's line.
  return <li data-working-row data-turn={!ownTurn && key ? key : undefined} data-motion-key={turn ? `working work:${turn.turnKey}` : "working"} className={`relative pl-(--gutter) [--dot:calc(var(--ground-room)+23px)] ${inTurn ? `${ROW_ROOM} ${going ? TINT.live : TINT.self} ${RAIL_INK}` : "pb-2 narrow:pb-0 first:before:absolute first:before:-top-4 first:before:left-(--rail) first:before:-translate-x-1/2 first:before:h-[calc(var(--ground-room)+38px)] first:before:w-px first:before:bg-surface"}`}>
    {/* Clipped to its corners, so a row lit at its top or foot keeps them: its mark stands outside it, on the li.
        Its frame is an outline, drawn over its rows and taking no room, so the mark keeps its line. */}
    <div ref={live.box} data-turn-work={turn?.turnKey} data-motion-ground data-fold-surface="" onClickCapture={held} className={`relative overflow-clip rounded-control bg-history-turn-wait [--card-ground:var(--history-turn-wait)] outline-1 -outline-offset-1 outline-work-line [--line-over:1px] ${GROUND_ROOM} ${GUTTER}`}>
    {/* The people and the Tasks below are one section: work passing from a row of one to a row of the other changes its
        height by what the two differ, once, not by one growing while the other is still folding. */}
    <WorkingSection rows={[...rows.map(placementOf), ...work.map(item => item.id), more.length > 0 ? "more" : ""].join()}>
      {rows.map((row, at) => <WorkingLead key={row.placementId} {...row} part={row.run ? live.now.get(row.run.id) : undefined} open={live.people.has(personKey(row.placementId))}
        waiting={live.waiting} toggle={live.toggle} task={task} onFollow={onFollow} mark={at === 0} />)}
      {first && <ul data-working-below={work.length} className={`m-0 list-none p-0 ${lead ? "border-t border-line" : ""}`}>
        <li key={first.id} data-moving-row={first.id}><ChildWorkLine item={first} onFollow={onFollow} /></li>
        {more.length > 0 && <li><DisclosureBody open={unfolded}><ul className="m-0 list-none p-0">
          {more.map(item => <li key={item.id} data-moving-row={item.id} className="border-t border-line"><ChildWorkLine item={item} onFollow={onFollow} /></li>)}
        </ul></DisclosureBody></li>}
        {more.length > 0 && <li data-moving-row="more" className="border-t border-line"><MoreRow data-working-more open={unfolded} onToggle={() => unfold(!unfolded)}>
          {unfolded ? t("reportFeed.childWorking.fold") : t("reportFeed.childWorking.others", { count: hidden })}</MoreRow></li>}
      </ul>}
    </WorkingSection>
    <WorkingSection rows={showChecks ? "checks" : ""}>{showChecks && <WorkingTurnChecks turnKey={key} turnNumber={head?.number ?? null} from={head?.from ?? null} to={head?.to ?? null} onSelectItem={(id, seq) => openInboxCheck(task.id, id, seq)} />}</WorkingSection>
    <LiveFlow live={live} ask={ask} inTurn={inTurn} />
    </div>
    {inTurn ? <><RailLine />{LIVE_DOT}</> : going ? WORK_DOT : WAIT_DOT}
  </li>;
});

const PersonTime = memo(function PersonTime({ since }: { since: string | null }) { return useDuration()(since); });

/** The Run it took the request over from and the reason it stopped. */
function TookOver({ run }: { run: LiveRunDTO }) {
  const { t } = useTranslation("reader"), { t: ui } = useTranslation("ui");
  const people = useTaskPeople(), names = useContext(AgentNames);
  const before = people ? [...people.runsByTask.get(run.taskId) ?? []].find(each => each.supersededBy === run.id) : undefined;
  // A Run handed over for an error without a recognized cause has no availability.
  return before ? <span data-working-took-over className="mt-1 block text-xs text-soft">{t("reportFeed.working.tookOver", { agent: `${before.agent} ${modelLabel(runAgentLabel(before), names).short}`,
    reason: carriedOnReason(before.availability?.cause, t, ui) })}</span> : null;
}

const WORK_LINE_ROOM = "mt-1 min-h-5 text-xs";

/**
 * A person's work line (the moving mark and the latest step, or what it is at before any), and under it, pressed, every
 * step: the line then counts them. They are read then and not before, and come at once: they change every few seconds,
 * so they do not ride a disclosure's move. There is a list once the Run has taken more than the one step its work line
 * already shows (stepsListed); it is brought up to date whenever any of its steps starts or ends.
 */
function PersonSteps({ run, open }: { run: LiveRunDTO; /** The row it stands in is open: its steps are listed under its work line. */ open: boolean }) {
  const { t: say } = useTranslation("people");
  const worked = tookSteps(run.activity), listed = stepsListed(run.activity);
  const reading = open && listed;
  const full = useRunSteps(run.id, reading, run.activity?.stepEvents ?? 0);
  const count = stepCount(full), latest = run.activity?.latestStep ?? undefined;
  // Before it has run anything, the line says so in the words a Run's last sign of life has.
  const idle = latest ? undefined : <IdleWorkWords activity={run.activity} />;
  return <>
    <WorkLine data-working-steps={worked || undefined} step={latest} idle={idle} label={reading && count !== undefined ? say("now.step.count", { count }) : undefined} className={WORK_LINE_ROOM} />
    {listed && <StepList steps={full} open={reading} className="mt-1" />}</>;
}

/** A Run's steps make a list worth opening once there are more than the one its work line shows. */
const stepsListed = (activity: LiveRunActivityDTO | null | undefined) => (activity?.stepsStarted ?? 0) > 1;

function IdleWorkWords({ activity }: { activity: LiveRunActivityDTO | null }) {
  const { t } = useTranslation("ui");
  const words = useActivityText()(activity);
  return words || t("coordinatorCard.thinking");
}

/**
 * One person at work, in the shape every row of the card has: how long they have worked, who and on which model, what
 * they were asked, their latest words and their latest step. As a History row, its head is the press, there only where
 * the row hides something (words or what they were asked cut short, steps taken); the rest of the row opens it too at
 * a pointer's press, never at the keys', so the links in the words stay their own. What went to and from them is in
 * the turn's exchanges at the card's foot (LiveFlow).
 */
const WorkingLead = memo(function WorkingLead({ placementId, run, part, open, waiting, toggle: press, task, onFollow, mark }: AtWork & {
  /** What the person was asked and sent back in this turn, whether their row stands open, and how it is pressed. */
  part: ReturnType<LiveTurn["now"]["get"]>; open: boolean; waiting: boolean; toggle: LiveTurn["toggle"];
  task: TaskDetail; onFollow: (id: string) => void; /** The first person in the card: the lead the page finds it by. */ mark: boolean }) {
  const { t } = useTranslation("reader");
  const key = personKey(placementId);
  const people = useTaskPeople();
  const names = useContext(AgentNames);
  const placement = people?.placements.get(placementId);
  const { agent, label } = rowAgent({ placementId, run }, people);
  const model = modelLabel(label, names);
  const started = run && isWorking(run) ? run : null;
  const words = run?.activity?.note?.text ?? "";
  const member = placement?.responsible === false;
  const aim = partAim(part), asked = useRef<HTMLDivElement>(null);
  useFadeIn(asked, waiting);
  // What the row hides folded, each measured where it is drawn: the words (LeadNote) and what they were asked (watchCut).
  const [wordsCut, setWordsCut] = useState(false), [aimCut, setAimCut] = useState(false);
  const aimBox = useCallback((box: HTMLSpanElement | null) => {
    if (!open && box) return watchCut(box, setAimCut);
  }, [open, aim?.words]); // eslint-disable-line react-hooks/exhaustive-deps -- measured anew for new words
  const hides = !!words && wordsCut || !!aim && aimCut || stepsListed(run?.activity) || !!part?.outcome?.back;
  const opens = hides || open;
  const toggle = (from: Element) => press(key, from.closest<HTMLElement>("[data-live-person]")!);
  const who = <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5 narrow:gap-y-1">
    <WorkTime since={started?.startedAt ?? null} />
    <span className="inline-flex min-w-0 max-w-full flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-xs text-soft narrow:gap-y-1">
      <span className="shrink-0 font-medium text-muted">{t(`reportFeed.row.party.${member ? "member" : "self"}`)}</span>
      <AgentLabel data-working-model label={model} agent={agent} />
    </span>
  </div>;
  return <div data-live-person data-moving-row={placementId} data-turn-seat={key} data-working-here={mark || undefined} data-working-person={placementId} data-working-run={run?.id}
    onClick={opens ? event => {
      // A pointer's press anywhere on the row opens it, but not on a press or link of its own, nor when it ends a selection.
      if (!(event.target as Element).closest("button, a") && window.getSelection()?.isCollapsed !== false) toggle(event.currentTarget);
    } : undefined}
    className={`${CARD_ROW} border-t border-line first:border-t-0 ${opens ? CARD_HOVER : ""}`}>
    <div className="flex min-w-0 items-baseline gap-2 narrow:gap-1.5">
      {opens ? <button type="button" data-working-head aria-expanded={open} onClick={event => toggle(event.currentTarget)}
        className="flex min-w-0 flex-1 items-baseline rounded-control text-left">{who}</button> : who}
      <CapCentred className="text-xs"><ContextMeter context={run?.activity?.context ?? null} press conversations={task.conversations ?? undefined} /></CapCentred>
      <CardEnd open={opens ? open : undefined} />
    </div>
    {run && <TookOver run={run} />}
    <div ref={asked}>{aim ? <span ref={aimBox} data-turn-aim className={`mt-1 text-xs text-soft ${open ? "block" : "line-clamp-1"}`}>
      {/* Named, so what they were asked does not read as what they said under it. */}
      <span className="font-medium text-muted">{t(aim.again ? "turns.live.askedAgain" : "turns.live.asked")}</span>{" "}{aim.words}</span>
      : !part && member && waiting && <span aria-hidden className="mt-1 flex h-lh items-center text-xs"><Bar className="h-3 w-2/5" /></span>}</div>
    {part && <LiveOutcome part={part} open={open} />}
    <LeadNote open={open} words={words} task={task} onFollow={onFollow} cut={setWordsCut} />
    {/* A person still waiting keeps the work line's room, so their row does not grow as they start. */}
    {started ? <PersonSteps run={started} open={open} /> : <div className={WORK_LINE_ROOM} />}
  </div>;
});

const NOTE = "min-w-0 text-sm text-ink [overflow-wrap:anywhere] [&>div]:text-inherit";

/** A preview can clamp its text once the closing fold has reached the last visible line. */
function useFolded(open: boolean, clip: { current: HTMLElement | null }) {
  const [shut, setShut] = useState(!open);
  if (open && shut) setShut(false);
  useEffect(() => {
    if (open || shut) return;
    return onArrival(clip.current?.closest("[data-disclosure-body]"), () => setShut(true));
  }, [open, shut, clip]);
  return shut;
}

/**
 * The lead's words, one copy open or folded: folded, its DisclosureBody keeps their first whole lines shown (up to
 * two), and opening unfolds the rest under them on the same curve as every History
 * disclosure, so no line is drawn twice on the way. The "…" goes as it opens and comes back once it has folded.
 */
function LeadNote({ open, words, task, onFollow, cut }: { open: boolean; words: string; task: TaskDetail; onFollow: (id: string) => void; /** Told whether the words are more than the lines shown folded. */ cut: (more: boolean) => void }) {
  const clip = useRef<HTMLDivElement>(null);
  const shut = useFolded(open, clip);
  // What stays shown folded: the words' first whole lines as they are drawn now, open or not, so a fold always ends
  // on the words it holds then.
  const [least, setLeast] = useState<number>();
  const measurePreview = useCallback(() => clip.current ? wholeLinesHeight(clip.current) : 0, []);
  useLayoutEffect(() => {
    const box = clip.current, content = box?.firstElementChild;
    if (!box || !content) return;
    const measure = () => {
      const lines = measurePreview();
      // Folded, what the clamp hides still overflows the box; open, the words are taller than the lines shown folded.
      const more = box.scrollHeight > box.clientHeight + 1 || content.getBoundingClientRect().height > lines + 1;
      setLeast(lines);
      cut(more);
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(content);
    return () => observer?.disconnect();
  }, [words, cut, measurePreview]);
  // Resize where the words sit, so the latest step immediately below them also moves without being covered.
  return <DisclosureBody open={!!words} swap={`${least}:${words}`} release>
    <DisclosureBody open={open} least={least ?? measurePreview} className="mt-1">
      {/* Folded, clipped rather than hidden: a link the keys reach under the fold does not scroll the words inside it. */}
      <div ref={clip} data-working-note dir="auto" style={shut ? { maxHeight: least || undefined, overflow: "clip" } : undefined} className={`${NOTE} ${shut ? "line-clamp-2" : "block"}`}>
        <MarkdownBody text={words} task={task} onFollow={onFollow} report variant="note" /></div>
    </DisclosureBody>
  </DisclosureBody>;
}

/**
 * How long one has been at work, or that they wait for their turn, first on a working row's head. Its time is boxed to
 * its capitals: the strut keeps its line whole where the rest wraps under it. A waiting one takes on a phone the width
 * its time takes as it starts, so what wraps under it then wraps already and the row does not grow.
 */
function WorkTime({ since }: { since: string | null }) {
  const { t: ui } = useTranslation("ui"), { t: tree } = useTranslation("tree"), { t: people } = useTranslation("people");
  return <span className="inline-flex items-baseline text-sm before:content-['\200b']"><RailTime>
    <span className="text-sm font-semibold text-ink">{since ? <>{ui("state.doing")} · <PersonTime since={since} /></>
      : <span className="inline-grid"><span className="col-start-1 row-start-1">{tree("status.queued")}</span>
        <span aria-hidden className="invisible col-start-1 row-start-1 hidden narrow:block">{ui("state.doing")} · {people("duration.underMinute")}</span></span>}</span></RailTime></span>;
}

/**
 * One child whose work goes on, in it or below it, in the shape every row of the card has: how long (or that it waits),
 * then which child and the model its own person works on (none when only the work below it goes on: who that is is the
 * child's to show), then what it is. A Task has nothing to open in the card: the whole row leads to it, its one press. What went to and from it is in
 * the turn's exchanges. Compared by value: the card reads its children anew with every move of its work, and a line
 * that says what it said is left as drawn.
 */
const ChildWorkLine = memo(function ChildWorkLine({ item, onFollow }: { item: ChildWork; onFollow: (id: string) => void }) {
  const { t } = useTranslation("reader");
  const { run, person, others } = item, names = useContext(AgentNames), people = useTaskPeople();
  const own = person && rowAgent(person, people);
  return <div data-live-person data-child-work={item.id}><button type="button" data-open-task={item.id} data-task-reference={item.id}
    onClick={event => followReference(event.currentTarget, item.id, () => onFollow(item.id))} className={`${CARD_ROW} ${CARD_PRESS}`}>
    <span className="flex min-w-0 items-baseline gap-2 narrow:gap-1.5">
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5 narrow:gap-y-1">
        <WorkTime since={run && isWorking(run) ? run.startedAt : null} />
        <span className="inline-flex min-w-0 max-w-full flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-xs text-soft narrow:gap-y-1">
          <span data-row-end="child" className="inline-flex items-baseline gap-1 font-medium text-muted">
            <span>{t("reportFeed.row.party.child")}</span><span className="tabular-nums">{item.id}</span></span>
          {own && <AgentLabel data-child-work-model label={modelLabel(own.label, names)} agent={own.agent} />}
          {others > 0 && <span data-child-work-others className="whitespace-nowrap">·&nbsp;{t("reportFeed.working.others", { count: others })}</span>}
        </span>
      </span>
      <CapCentred className="text-xs"><ContextMeter context={run?.activity?.context ?? null} press={false} /></CapCentred>
      <CardEnd task={item.id} />
    </span>
    <span data-child-work-title className={`mt-1 line-clamp-2 min-w-0 text-sm ${ROW_WORDS} [overflow-wrap:anywhere] group-hover/row:text-ink`}>{item.title}</span>
  </button></div>;
}, sameValue);

/**
 * Context, the task's own page: its context as its launches carry it, with a copy of that
 * same text. The Context tab opens it; it has no time.
 */
export function ContextPage({ task, onFollow }: { task: ContextTask; onFollow: (id: string) => void }) {
  return <div className="text-ink"><TaskAbout task={task} onFollow={onFollow} />
    <BodyCopy text={() => reportCopy(taskCopy(task), task.values.context)} /></div>;
}

/**
 * A copy that closes what it copies at the right, on a line of its own: Context's, and the words sent under a note.
 * Its icon ends on the column's right edge (press-end); the disclosure clips only vertically so the overhang stays whole.
 */
function BodyCopy({ text }: { text: () => string }) {
  const { t } = useTranslation("reader");
  return <div className="flex justify-end">
    <CopyButton clip={() => textClip(text())} label={t("reportFeed.copy")} className="press-end min-h-7 w-(--edge-press) narrow:w-(--edge-press) narrow:min-h-7 [--edge-press:--spacing(7)] [--edge-icon:--spacing(3.5)]" /></div>;
}

/** The working row's mark, pulsing (RailTime's `live`): in the working colour while a Run is going, quiet while one only waits. */
const WORKING_MARK = { kind: "start", tone: "working" } as const satisfies NonNullable<ReportEvent["mark"]>;
const WAITING_MARK = { kind: "start", tone: "quiet" } as const satisfies NonNullable<ReportEvent["mark"]>;
/** Off the rail's turns, that mark at the card's first line (--dot), standing where a row's time puts its own. */
const WORK_DOT = <TimelineMark {...WORKING_MARK} live className={`${ON_RAIL} top-(--dot) z-1 -translate-y-1/2`} />;
const WAIT_DOT = <TimelineMark {...WAITING_MARK} live className={`${ON_RAIL} top-(--dot) z-1 -translate-y-1/2`} />;
/** The same on the rail, where the card stands in its turn: the dot every row has, in the colour of its line, pulsing, on the row's own line (--dot). */
const LIVE_DOT = <TimelineMark kind="said" tone="working" live className={`${ON_RAIL} top-(--dot) z-1 -translate-y-1/2 bg-transparent text-(--party)`} />;

/**
 * Every row's time and the mark it puts on the column's rail, so each mark stands the same way beside its time.
 * A record centres the time on its single-line head; a working row aligns it with its first line. The time's box is
 * trimmed to its capitals over its baseline, so the mark centres on the figures as drawn, whatever size the text is
 * set to, as the list's marks centre on a row's id. A browser without text-box centres it on the time's
 * whole line, a pixel or so lower. The mark stands beside the time, not in it, so the time holds only its own text.
 * `live`: the row is work going on now (the working row), and its mark pulses (TimelineMark). `tinted`: its plain dot takes the colour of who
 * said it (its row's `--party`), as its line does, and stands on that line with nothing cut out around it; a mark that says a state keeps that state's colour. The time is said in the
 * row's one quiet colour, as what it is and who it was between, under its words.
 */
function RailTime({ mark, live, tinted, children }: { mark?: ReportEvent["mark"]; live?: boolean; tinted?: boolean; children: ReactNode }) {
  return <span data-rail-time className="relative min-w-[4.6ch] flex-none text-xs whitespace-nowrap tabular-nums text-soft cap-box">
    {mark && <TimelineMark kind={mark.kind} tone={mark.tone} live={live} className={`${ON_RAIL} z-1 -ml-(--gutter) top-1/2 -translate-y-1/2 ${tinted && mark.kind === "said" ? "bg-transparent" : ""} ${tinted && mark.kind === "said" && mark.tone === "quiet" ? "text-(--party)" : ""}`} />}
    {children}</span>;
}

/**
 * A History with no record yet, of a task no AI owns, says it has not started and what starts it (before-work), in place
 * of a blank column.
 */
function EmptyHistoryNote({ task, owned }: { task: TaskDetail; owned: boolean }) {
  const { t } = useTranslation("reader");
  const hasWork = useContext(HasWorkingRows);
  if (beforeWork(task, owned) !== "unassigned" || hasWork) return null;
  return <Message data-empty-history="unassigned" tone="empty" icon="history" live
    title={t("reportFeed.empty.unassigned.title")} description={t("reportFeed.empty.unassigned.next")} />;
}

/**
 * A task not started whose AI owner is placed shows that owner at work, as the working row shows a Run at work, from
 * the time it was placed: until its Run starts (no request yet, or one waiting for its turn) and the working row takes over.
 * Its mark is quiet: nobody is at work on it yet.
 * Work going on below is the working row's to say; a task waiting for others to finish first says so in its own row.
 */
function AssignedRow({ task }: { task: TaskDetail }) {
  return useContext(HasWorkingRows) ? null : <AssignedOwner task={task} />;
}

function AssignedOwner({ task }: { task: TaskDetail }) {
  const { t } = useTranslation("reader");
  const people = useTaskPeople();
  const names = useContext(AgentNames);
  const owner = people ? crewOf(task.id, people).responsible : null;
  if (!people || !owner || beforeWork(task, true) !== "assigned") return null;
  // Before its first Run the owner has no effort yet: it is named alone, not "not started" beside "at work".
  const model = modelLabel(people.runsByPlacement.get(owner.id)?.length ? placementAgentLabel(owner, people) : owner.profileKey, names);
  return <li data-assigned-row data-motion-key="working" className="relative pl-(--gutter)"><div className="border-b border-line">
    <div className={`${RECORD_HEAD} items-baseline ${HISTORY_INSET} ${GUTTER}`}>
      <RailTime mark={WAITING_MARK} live><PersonTime since={owner.startedAt} /></RailTime>
      <span className="col-start-2 row-start-1 flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-xs text-soft narrow:gap-y-1">
        <span className="font-medium">{t("reportFeed.row.party.self")}</span>
        <AgentLabel label={model} agent={owner.profileKey} /><span>{t("reportFeed.row.working")}</span></span>
    </div>
  </div></li>;
}

/** The turns by the reader's calendar day, newest first: a turn stands under the day it started, however long it goes on. */
const feedDays = (turns: FeedTurn[]) => calendarDays(turns, turn => turn.at);

/**
 * A day's divider: it heads the day's rows and stays at the top while they pass under it, until the next day's pushes it
 * out (it is sticky inside its own day). Stuck, it only changes how it is drawn (styles.css, by scroll-state), so
 * scrolling moves no layout and runs no script. The list's motion places it by its day (`data-motion-sticky`).
 * Today's rows open the timeline with no divider: one is drawn only where a day has turned, over yesterday's and older.
 */
const HistoryDayHead = memo(function HistoryDayHead({ at, motionKey }: { at: number; motionKey: string }) {
  const today = useContext(Today);
  if (sameCalendarDay(at, today)) return null;
  return <DayHead at={at} today={today} motionKey={motionKey} rail={<span aria-hidden className={`${RAIL_STROKE} day-rail`} />} />;
});

/** Keep the same `RowTask` reference while id, title, files and questions remain value-equal across refetches. */
function useStableRowTask(task: TaskDetail): RowTask {
  const held = useRef<RowTask | null>(null);
  const prev = held.current;
  if (!prev || prev.id !== task.id || prev.title !== task.title
    || !sameValue(prev.files, task.files) || !sameValue(prev.questions, task.questions)) {
    held.current = { id: task.id, title: task.title, files: task.files, questions: task.questions };
  }
  return held.current!;
}

/**
 * The people as History's rows name them (end-agent): only placements and Runs of the Tasks this History names.
 * The same object while those say the same, so unrelated Tasks' Runs or activity updates do not rebuild rows.
 */
function useAgentFacts(people: PeopleIndex, taskIds: readonly string[]): Pick<PeopleIndex, "placements" | "runsByPlacement"> {
  const held = useRef<{ key: string; facts: Pick<PeopleIndex, "placements" | "runsByPlacement"> } | null>(null);
  const scoped = useMemo(() => {
    const wanted = new Set(taskIds);
    const placements = new Map<string, LivePlacementDTO>();
    const runsByPlacement = new Map<string, LiveRunDTO[]>();
    const parts: string[] = [];
    for (const placement of people.placements.values()) {
      if (!wanted.has(placement.taskId)) continue;
      placements.set(placement.id, placement);
      parts.push(`${placement.id} ${placement.taskId} ${placement.profileKey} ${placement.responsible} ${placement.startedAt} ${placement.endedAt}`);
      const runs = people.runsByPlacement.get(placement.id);
      if (!runs?.length) continue;
      runsByPlacement.set(placement.id, runs);
      for (const run of runs)
        parts.push(`${run.id} ${run.placementId} ${run.agent} ${run.modelId ?? ""} ${run.effort ?? ""} ${run.createdAt} ${run.startedAt}`);
    }
    return { key: parts.join("\n"), facts: { placements, runsByPlacement } };
  }, [people.placements, people.runsByPlacement, taskIds]);
  if (held.current?.key !== scoped.key) held.current = scoped;
  return held.current.facts;
}
