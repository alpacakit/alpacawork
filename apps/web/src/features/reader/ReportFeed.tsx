import { useLineClip, wholeLinesHeight } from "@/lib/use-line-clip";
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { orderRecordWords } from './StartOrder';
import { readQuery } from '@/data/read-model';
import { holdHistory, type HistoryReader } from '@/data/history-window';
import { historyCursor } from '@alpacawork/contract';
import { taskStatement } from '@alpacawork/contract/coordinator';
import { answerBodyFiles } from "@/features/coordinator/MessageFiles";
import { markdownMedia, markdownMediumId } from "@/domain/markdown";
import { errorText } from "@/data/client";
/* Hallmark · component: report feed · genre: modern-minimal · theme: existing app tokens
 */
import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject, useDeferredValue } from "react";
import { followReference, noteReaderRows, readerHistoryPosition } from "@/state/reader-position";
import { usePeopleFor, useTaskHistory } from "@/data/queries";
import { Trans, useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { compareHistoryEvents, inGallery, reportEmbed, toldByWork, type TurnHead } from "@alpacawork/contract";
import type { ControlRunDTO, HistoryCrewDTO, TaskHistoryDTO } from "@alpacawork/contract/control";
import { Button } from "@/components/ui/button";
import { PendingRegion } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { beforeWork } from "@/domain/before-work";
import { causeReason, limitName } from "@/domain/run-labels";
import { Bar, RegionSkeleton, WaitFrom } from "@/components/ui/skeleton";
import { ON_RAIL, TimelineMark } from "@/components/ui/timeline-mark";
import { TONE, stateWord } from "@/components/ui/tone";
import { Icon, type IconName } from "@/components/ui/icon";
import { CapCentred, TextMark } from "@/components/ui/text-mark";
import { CopyButton } from "@/components/ui/copy-button";
import { taskFileUrl } from "@/data/task-file-url";
import { useTaskNames, useWorkspaceInfo, useWriteDisabled, useReadState } from "@/data/queries";
import { resources } from "@/data/resources";
import { usePageSentinel } from "@/data/page-sentinel";
import type { Task, TaskDetail, TaskState } from "@/data/types";
import { isCurrentWait } from "@/domain/pending-report";
import { FINISH_MARK, firstReportMedia, isInstruction, reportEvent, reportTone, turnRecord, type ReportEvent } from "@/domain/report-events";
import { endAgents } from "@/domain/end-agent";
import { firstReportLine, previewWords } from "@/domain/report-labels";
import { answerLine, closedSaysAll, historyRows, namesRecipient, namesUnmetRecipient, rowTargets, sameRow, type HistoryRow, type NameEnd, type RowOutcome } from "@/domain/history-rows";
import { crewOf, type PeopleIndex } from "@/domain/people";
import { childWork, working, type ChildWork } from "@/domain/working";
import { isMedia } from "@/domain/task-files";
import { calendarDays, sameCalendarDay } from "@/domain/time";
import { dayClock, dayClockLabel, dayHeading } from "@/domain/day-clock";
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
import { countsEnded } from "@/domain/usage";
import { eventKey, logKey, type HistoryEvent } from "@/domain/history";
import { duration, easing, fadeIn, reducedMotion, useFadeIn, useListMotion } from "@/lib/motion";
import { useTimeView } from "@/state/time-view";
import { useDialogStore } from "@/state/dialog-store";
import { useViewStore } from "@/state/view-store";
import { MarkdownBody, type GalleryImage, type MarkdownTask } from "./MarkdownBody";
import { fenceLabel } from "./embeds";
import { UrlImageSlider } from "./ImageSlider";
import { ReportBody } from "./ReportBody";
import { TaskSlip } from "@/features/coordinator/HandoffLines";
import { answerMoves, crossesUp, dialogueRows, feedTurns, replyKey, turnEnd, turnRail, type FeedTurn, type Frame, type RailPlace as TurnPlace, type Told } from "@/domain/history-turns";
import type { Flow } from "@/domain/flow";
import { EVERYONE, HeldVerdicts, held, TurnWork, useHeldTurnWork, type TurnWorkProps, type WorkOpen } from "./turns/TurnWork";
import { useTurnWords } from "./turns/turn-words";
import { tokenText } from "@/domain/tokens";
import { useNow } from "@/state/clock";
import { LiveFlow, LiveOutcome, LivePerson, LiveRest, OpenTask, partAim, personKey, useLiveTurn, type LiveTurn } from "./turns/LiveWork";
import { TaskPeople, WorkingView } from "./working-context";
import { RunStats } from "./turns/RunStats";
import { ChecklistLine } from "./turns/ChecklistLine";
import { FeedTask, FeedWaitingActions } from './WaitingReportActions';
import { questionReports } from '@/domain/question-reports';
import { reviewReports } from '@/domain/review-reports';
import { AttachmentCards } from "./Attachments";
import { splitAttachments } from "@/domain/attachments";
import { TaskAbout } from "./TaskAbout";
import { MediaThumb } from "./TaskMedia";
import { ReadFailure, ReadNote } from "@/components/ui/loadable";
import { useConnection } from "@/data/connection";
import { DayBase, FeedWords, Today, useFeedClock, useFeedWords } from "./feed-context";
import { lightRow, scrollReport } from "./scroll-report";
import { keepPressedRow } from "./reading-position";
import { DisclosureBody, DisclosureChevron, onArrival } from "@/components/ui/disclosure";
import { watchCut } from "@/lib/words-cut";

/** A report: its row opens as the one card open, the newest standing open until one is pressed. A member's words are worked on, not reported. */
const isCard = (report: ReportEvent) => !!(report.mark || report.userQuestion) && report.author?.kind !== "member";
/** A quiet record that can stand open when no story is present. Shared with window protection. A dialogue stands with the Coordinator's reply. */
/** A row says more open than who it was between: its words, a note, a question, causes, its repeats. Only such a row stands open unpressed. */
const saysMore = (row: HistoryRow) => Boolean(row.report.description || row.report.note || row.report.question || row.report.causes?.length || row.sameTitle || row.older.length);
const canStand = (report: ReportEvent) => !report.mark && !report.changed && !!report.description
  && ((report.by !== undefined && (isInstruction(report) || report.kind === "answer")) || report.kind === "dialogue");

const sameImage = (a: GalleryImage, b: GalleryImage) => a.id === b.id && a.src === b.src && a.path === b.path && a.alt === b.alt
  && a.reportKey === b.reportKey && a.source === b.source;
const sameGallery = (drawn: GalleryImage[], next: GalleryImage[]) => drawn.length === next.length && drawn.every((image, at) => sameImage(image, next[at]!)) ? drawn : next;

/** A closed row's picture: under its ⌄ from the words' line, never up across it, its foot reaching into the head's own
 * room below (-mb-2) so a one-line row is no taller; its column keeps the ⌄ at the right edge every row shares. */
const FEED_THUMB = "relative z-1 col-start-3 row-start-2 -mb-2 h-8 w-12 flex-none self-start rounded-sm border border-line";

/** The keys a turn's open work is kept under among the rows' own. */
const WORK = "turn:", WORK_PART = "\n";
/** How far ahead of its end History is read. */
const AHEAD = 800;
/** How many turns a feed drawn afresh draws first: more than a tall screen holds closed. */
const FIRST_SCREEN_TURNS = 8;
/** The days with their newest turns, as many as FIRST_SCREEN_TURNS in all. */
function firstScreen<Day extends { rows: unknown[] }>(days: Day[]): Day[] {
  const drawn: Day[] = [];
  let left = FIRST_SCREEN_TURNS;
  for (const day of days) {
    if (left <= 0) break;
    drawn.push(day.rows.length <= left ? day : { ...day, rows: day.rows.slice(0, left) });
    left -= day.rows.length;
  }
  return drawn;
}

/** Whether a Task's row says it has ended Runs to count; one that does not say may. */
export const hasFigures = (task: Pick<Task, "usage">) => !task.usage || countsEnded(task.usage);
/**
 * `waitFrom`: when the wait for this feed began (the task or pane opened), so its placeholders keep that wait's time.
 * `first`: nothing of it was held then, so what is drawn takes a placeholder's place.
 */
type FeedProps = { task: TaskDetail; people: PeopleIndex; onFollow: (id: string) => void; waitFrom?: number; first?: boolean };
/**
 * A long feed follows an update in a render a key can interrupt (https://react.dev/reference/react/useDeferredValue);
 * while it follows, a render of the feed alone draws no row again (RecordRow). Reached by props and not by a store, so the update can be deferred.
 */
export const ReportFeed = memo(function ReportFeed(props: FeedProps) {
  const task = useDeferredValue(props.task), people = useDeferredValue(props.people);
  // A feed opened afresh (a row pressed in the list, or History chosen again) draws its rows in a render after the first
  // frame: the Task's head and tabs are seen at once, and the rows land under them a moment later. Drawn in one go, the
  // rows held the press for the whole reader. A deferred render is begun again by every update that comes before it
  // ends, so under live updates a long feed stayed empty until React forced it, seconds later: by the next frame the
  // rows are drawn in an ordinary render if the deferred one has not ended. Until they land they are still to come, as
  // while they are read: the same placeholder on the same wait (Reader's), so rows drawn soon after show none.
  const [mounted] = useState(() => performance.now());
  const waitFrom = props.waitFrom ?? mounted;
  const deferred = useDeferredValue(true, false);
  const [due, setDue] = useState(false);
  useEffect(() => {
    if (deferred || typeof requestAnimationFrame === "undefined") return;
    const frame = requestAnimationFrame(() => setDue(true));
    return () => cancelAnimationFrame(frame);
  }, [deferred]);
  // A History read for the first time is one wait, whatever of it comes first: the working row alone, then the figures'
  // line over it, then its turns under it moved what was there each time. Read once, it never goes back to the wait.
  const root = useWorkspaceInfo(info => info.root), history = useQuery(resources.history(root, props.task.id));
  const offline = useConnection(state => state.offline), read = useRef(false);
  if (!history.isPending || offline) read.current = true;
  const drawn = (deferred || due) && read.current;
  if (!drawn) return <div data-report-feed data-history-ready={false} aria-busy className="pb-6"><RegionSkeleton shape="reports" figures={hasFigures(props.task)} waitFrom={waitFrom} /></div>;
  return <Feed {...props} task={task} people={people} waitFrom={waitFrom} />;
}, (a, b) => a.task === b.task && a.onFollow === b.onFollow && sameForFeed(a.people, b.people, a.task.id)
  && samePeopleAgentNames(a.people, b.people));
const Feed = memo(function Feed({ task, people, onFollow, waitFrom, first }: FeedProps) {
  const { t } = useTranslation("reader");
  const { t: ui } = useTranslation("ui"), { t: peopleWords, i18n } = useTranslation("people");
  const words = useMemo(() => ({ reader: t, ui, people: peopleWords, locale: i18n.language }), [t, ui, peopleWords, i18n.language]);
  const root = useWorkspaceInfo(info => info.root);
  const historyOptions = resources.history(root, task.id);
  const history = useTaskHistory(root, task.id);
  const historyRead = useReadState(historyOptions.queryKey);
  const offline = useConnection((state) => state.offline);
  const picked = useTimeView(state => state.picked?.taskId === task.id ? state.picked.key : null);
  const imageId = useViewStore(state => state.image);
  // Every row opens and closes on its own, a report's card as any other: pressed or named rows, each until pressed again.
  // They are kept in the step with where the reader stands (reader-position's rows), so the step shown again
  // (Back, Forward, a reload) lays them out as they were read. Unpressed, the newest report stands open, or what stands
  // in its place until one comes.
  const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(() => new Map(Object.entries(readerHistoryPosition(task.id)?.rows ?? {})));
  useEffect(() => noteReaderRows(task.id, chosen), [task.id, chosen]);
  const jumps = useRef(0);
  // The row a jump lands on lights as a row pointed at does, for the tint from when it is reached: each jump its
  // own, so a second press on the same link lights it again, and travel of any length leaves it lit as long.
  const [flash, setFlash] = useState<{ key: string; jump: number; landed: boolean } | null>(null);
  const event = useViewStore(state => state.event);
  const bottom = useRef<HTMLDivElement>(null);
  // History keeps its own refusal/scope gate, including while the body is being edited.
  const heldPages = historyRead.assessment.display ? history.data?.pages : undefined;
  // The first pages draw at once, as what was there before them is the shape of a read. Until the rows have caught up, History is still being read.
  const followedPages = useDeferredValue(heldPages), pages = heldPages && (followedPages ?? heldPages);
  // A feed drawn afresh draws a screen of rows first and the rest once that is painted: the rest are below the screen,
  // and drawing every row of a page held the first screen back by as long. One opened at a row (a link, a time mark, a
  // picture) draws them all at once, as it goes to that row, and so does one coming back to where it was read below its
  // top. Until the rest are down, History is still being read.
  const [whole, setWhole] = useState(() => !!(picked ?? event ?? imageId) || (readerHistoryPosition(task.id)?.scroll ?? 0) > 0), held = !!pages;
  useEffect(() => {
    if (whole || !held) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => { timer = setTimeout(() => setWhole(true), 0); });
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [whole, held]);
  // A failed page's row leaves with the rows that replace it, or a reader at the end is moved up as the column shrinks between them.
  const failure = useDeferredValue(history.isError ? history.error : null);
  // So does the shape of an older page: it stands until the rows read take its place.
  const readingOlder = useDeferredValue(history.isFetchingNextPage);
  const folder = taskFileUrl(task.id, "");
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
      if (event.dependencies) for (const id of [...event.dependencies.after, ...event.dependencies.previous]) ids.add(id);
    }
    for (const [id, each] of named) { ids.add(id); if (each.parentId) ids.add(each.parentId); }
    return [...ids].sort();
  }, [events, named, task.id, task.parent]);
  const everyName = useTaskNames(namedIds, false), shownName = useTaskNames(namedIds, true);
  // A failed Run still waiting for a decision can be closed from its row: only which of this History's Runs those are.
  const reviewRuns = useMemo(() => [...events.values()].filter(event => event.kind === "error"
    && people.runs.get(event.id)?.state === "needs_review").map(event => event.id).join(" "), [events, people.runs]);
  // Who stood at each end, as the rows say it: the placements and their Runs' agents, not their activity.
  const crewPeople = useAgentFacts(people);
  const reports = useMemo(() => {
    const waiting = new Set(reviewRuns.split(" "));
    const finished = finishedBy(task);
    const finish = finished && logKey(task.id, finished.id);
    const ordered = [...events.values()].sort(compareHistoryEvents);
    const ranks = new Map<string, number>();
    for (let at = 0; at < ordered.length; at++) ranks.set(eventKey(ordered[at]!), at);
    return reviewReports(questionReports(ordered.filter(event => !toldByWork(event)).map(event => {
      const said = reportEvent(event, id => id === task.id ? turnRecord(task) : null);
      const words = event.dependencies ? orderRecordWords(event.dependencies, id => everyName.get(id)?.title
        ?? named.get(id)?.title, t) : null;
      const report = words ? { ...said, ...words } : said;
      // A failed Run that still waits for a decision on it can be closed from its row.
      return report.key === finish ? { ...report, finish: true }
        : report.kind === "error" && waiting.has(event.id) ? { ...report, runId: event.id } : report;
    }), task), task).map(report => isCurrentWait(task, report) ? { ...report, currentWait: true } : report).sort((a, b) => b.at.localeCompare(a.at) || (ranks.get(a.key) ?? Infinity) - (ranks.get(b.key) ?? Infinity) || b.key.localeCompare(a.key));
  }, [events, task, reviewRuns, everyName, named, t]);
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
  // The turns of what is held: where each starts and which record is which part of it, the server says.
  const heads = useMemo(() => {
    const heads = new Map<string, TurnHead>();
    pages?.forEach(page => { for (const [key, head] of Object.entries(page.turns ?? {})) heads.set(key, head); });
    return heads;
  }, [pages]);
  const told = useMemo((): Told[] => [...events.values()].flatMap(event => toldByWork(event) ? [{ key: eventKey(event), at: event.at, turn: event.turn!.key, ...(event.kind === "request" ? { request: event.id } : { run: event.runId }) }] : []), [events]);
  const drawnTurns = useRef<FeedTurn[]>([]);
  const everyTurn = useMemo(() => feedTurns(rows, heads, told, drawnTurns.current), [rows, heads, told]);
  drawnTurns.current = everyTurn;
  /** The turn the work going on is for: the newest a Run of which goes on. One of words to the Coordinator alone is not the Task's work. */
  const liveTurn = everyTurn.find(turn => turn.head?.live && (turn.work.length > 0 || turn.told.length > 0 || turn.passed.size > 0 || turn.asks.some(row => row.report.kind !== "dialogue"))) ?? null;
  // Its work is in the card: with nothing else of it read yet, it has no place among the turns.
  const placed = useMemo(() => liveTurn && !liveTurn.above.length && !liveTurn.asks.length && (working(task.id, people).length > 0 || childWork(task.id, people).length > 0) ? null : liveTurn, [liveTurn, task.id, people]);
  const turns = useMemo(() => placed === liveTurn ? everyTurn : everyTurn.filter(turn => turn !== liveTurn), [everyTurn, placed, liveTurn]);
  const days = useMemo(() => feedDays(turns), [turns]);
  const arriving = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (first) fadeIn(arriving.current); }, []);
  // Whether the column is too narrow for a row to say two ends' agents (PartyTag) is said once, on the feed
  // (data-feed-tight), from its one width: a query of the column's width by each row made every scroll's style slower.
  useLayoutEffect(() => {
    const feed = arriving.current;
    if (!feed) return;
    const tell = (width: number) => feed.toggleAttribute("data-feed-tight", width < TIGHT_FEED);
    tell(feed.clientWidth);
    const resized = new ResizeObserver(([entry]) => tell(entry!.contentRect.width));
    resized.observe(feed);
    return () => resized.disconnect();
  }, []);
  // What its first screen still waits for (a turn's work, the figures) is the rest of the same wait; what a scroll brings later is its own.
  const opening = useRef(first), waitOf = useCallback(() => opening.current ? waitFrom : undefined, [waitFrom]);
  useEffect(() => { opening.current = false; }, []);
  const partial = !whole && held && turns.length > FIRST_SCREEN_TURNS;
  const catchingUp = pages !== heldPages || partial;
  const shownDays = useMemo(() => partial ? firstScreen(days) : days, [days, partial]);
  const today = useToday();
  const shown = rows.map(row => row.report);
  // Each gallery occurrence names a file; keep the first match across History updates.
  const galleryFiles = useMemo(() => {
    const files = new Map<string, TaskDetail["files"][number]>();
    for (const file of task.files) if (isMedia(file.name) && !files.has(file.name)) files.set(file.name, file);
    return files;
  }, [task.files]);
  // A gallery read again with the same images is the one already drawn, so the rows it is handed stay as they are.
  const drawnGallery = useRef<GalleryImage[]>([]);
  const gallery: GalleryImage[] = useMemo(() => {
    const images: GalleryImage[] = [];
    const append = (each: ReportEvent, key: string, description: ReportEvent["description"]) => {
      if (!description) return;
      // Shared with the body's own parse: the gallery adds its attachments to a copy.
      const media = [...markdownMedia(description)];
      if (isInstruction(each) && !key.endsWith(":note")) {
        let occurrence = 0;
        for (const item of media) if (item.kind === "file") occurrence++;
        for (const file of splitAttachments(description, folder).files) if (file.media)
          media.push({ kind: "file", occurrence: occurrence++, path: file.path, alt: file.name });
      }
      // A coordinator answer's kept copies stand for the local files it links to, as its body draws them.
      const published = !key.endsWith(":note") && each.answerFiles
        ? answerBodyFiles({ id: each.answerFiles.requestId, answerFiles: each.answerFiles.files }) : undefined;
      for (const medium of media) {
        const id = markdownMediumId(key, medium);
        if (medium.kind !== "file") {
          images.push({ id, reportKey: key, path: "", src: "", source: medium.source, alt: fenceLabel(t, medium) });
          continue;
        }
        const { path, alt } = medium;
        const copy = published?.find(file => file.path === path);
        if (copy) {
          if (copy.src && isMedia(copy.name)) images.push({ id, reportKey: key, path, alt, src: copy.src });
          continue;
        }
        const embed = reportEmbed(path);
        if (!embed || !inGallery(embed.kind)) continue;
        const safe = embed.path;
        const sourceId = each.sourceTaskId ?? task.id;
        const file = sourceId === task.id ? galleryFiles.get(safe) : undefined;
        if (sourceId === task.id && !file) continue;
        images.push({ id, reportKey: key, path: safe, alt, src: taskFileUrl(sourceId, safe, file?.revision) });
      }
    };
    for (const each of reports) {
      append(each, each.key, each.description);
      if (each.note?.description) append(each, `${each.key}:note`, each.note.description);
    }
    return sameGallery(drawnGallery.current, images);
  }, [reports, folder, task.id, galleryFiles, t]);
  drawnGallery.current = gallery;
  // What a row draws of its Task, held while those stay the same: the rest of it (its state, ball, usage, hash) changes
  // with every report that arrives, and would draw every row again. Answering reads the whole Task (FeedTask).
  const rowTask: RowTask = useMemo(() => ({ id: task.id, title: task.title, files: task.files, questions: task.questions }),
    [task.id, task.title, task.files, task.questions]);
  // An in-flight head is not an exhausted History. Both navigation entrances wait for the same adapter state.
  const historySearch = catchingUp || history.isPending || history.isFetching || history.isFetchingNextPage ? "reading"
    : history.isError ? "failed" : history.hasNextPage ? "older" : "end";
  const activeImage = imageId ? gallery.findIndex(item => item.id === imageId) : -1;
  const client = useQueryClient();
  const historyQuery = readQuery(client, historyOptions.queryKey);
  // Ask at acquisition time: scrolling and disclosures supply facts without another render or Query write.
  const needed = useRef<HistoryReader>(() => undefined);
  needed.current = incoming => {
    const area = feedList.current?.closest<HTMLElement>('[data-reader-content]');
    // Read ahead of its end, a History no longer than that keeps what it read: cut, its end would ask for it again.
    if (area && (area.scrollTop > 0 || area.scrollHeight <= area.clientHeight + AHEAD)) return { kind: 'all' };
    const kept = new Set([picked, event, gallery[activeImage]?.reportKey].filter((key): key is string => !!key));
    const viewport = area?.getBoundingClientRect();
    const visible = (node: Element) => {
      const box = node.getBoundingClientRect();
      return !!viewport && box.bottom > viewport.top && box.top < viewport.bottom && box.height > 0;
    };
    for (const row of feedList.current?.querySelectorAll<HTMLElement>('li[data-report-key], li[data-reply-of]') ?? [])
      if (visible(row)) kept.add(row.dataset.reportKey ?? row.dataset.replyOf!);
    for (const node of feedList.current?.querySelectorAll<HTMLElement>('[data-history-keep]') ?? [])
      for (const key of node.dataset.historyKeep!.split(' ')) kept.add(key);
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
    if (!imageId || activeImage >= 0) return;
    if (historySearch === "older") void history.fetchNextPage();
    else if (historySearch === "end") useViewStore.getState().setImage(null);
  }, [imageId, activeImage, historySearch, history.fetchNextPage]);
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
  // The URL's event opens its row.
  useEffect(() => {
    const row = event ? rows.find(each => each.key === targets.get(event)) : undefined;
    if (!row) return;
    setChosen(now => opened(now, row));
  }, [rows, targets, event, setChosen]);
  /** Which of a turn's work stands open is kept with the rows, so a step shown again lays it out as it was read. */
  const workOpen = useMemo(() => {
    const open = new Map<string, WorkOpen>();
    for (const [key, on] of chosen) if (on && key.startsWith(WORK)) { const [turn, what] = key.slice(WORK.length).split(WORK_PART); open.set(turn!, what!); }
    return open;
  }, [chosen]);
  const openWork = useCallback((turn: string, what: WorkOpen) => setChosen(now => {
    const next = new Map([...now].filter(([key]) => !key.startsWith(`${WORK}${turn}${WORK_PART}`)));
    if (what !== null) next.set(`${WORK}${turn}${WORK_PART}${what}`, true);
    return next;
  }), [setChosen]);
  // A record of the work between, named by the URL or a jump, stands open in its turn's work.
  const address = picked ?? event;
  // Once for each address: closed again, it stays closed whatever comes after.
  const addressed = useRef<string | null>(null);
  useEffect(() => {
    if (addressed.current === address) return;
    const turn = address ? everyTurn.find(each => each.told.includes(address) || each.work.some(row => row.key === targets.get(address))) : undefined;
    if (turn || !address) addressed.current = address;
    if (turn) setChosen(now => [...now].some(([key, on]) => on && key === `${WORK}${turn.key}${WORK_PART}${EVERYONE}`) ? now : new Map(now).set(`${WORK}${turn.key}${WORK_PART}${EVERYONE}`, true));
  }, [address, everyTurn, targets, setChosen]);
  const toggle = useCallback((row: HistoryRow, wasOpen: boolean) => {
    setChosen(now => new Map(now).set(row.key, !wasOpen));
    // Each row is its own address; a dialogue's reply is the dialogue's, whose address opens your words.
    const address = row.key, reply = address !== row.report.key;
    if (!reply && !wasOpen) useViewStore.getState().setEvent(address);
    else if (!reply && useViewStore.getState().event === address) useViewStore.getState().setEvent(null);
    // The row pressed stays where it was pressed, whatever else opens or closes with it (reading-position). The rows
    // are not drawn again yet; a restoration of where the reader was read has just stood aside for the new address.
    const pressed = feedList.current?.querySelector<HTMLElement>(reply ? `li[data-reply-of="${CSS.escape(row.report.key)}"]` : `li[data-report-key="${CSS.escape(row.key)}"]`);
    if (pressed) keepPressedRow(pressed);
  }, [setChosen]);
  // A jump (a time mark, a link): name the row, flash it and bring it into view, reading older History pages until it is
  // there. It is used up once it lands, or once History has no page left, so a later redraw does not jump again.
  useEffect(() => {
    // The URL's row must be acquired even when Back/reload restores a saved scroll instead of jumping to it.
    const target = picked ?? event;
    if (!target) return;
    const found = reports.find(report => report.key === target);
    // userQuestions can already draw an old question before History reaches its position. Acquire all records
    // above that position first, so a page arriving during the jump cannot insert rows above the destination.
    const oldest = pages?.at(-1)?.events.at(-1);
    const questionJump = picked && found?.kind === "question";
    const acquired = found && (!questionJump || history.data && (!history.hasNextPage || oldest && compareHistoryEvents(oldest,
      { at: found.at, taskId: found.taskId, id: found.id, kind: found.kind }) >= 0));
    // A deferred update still on its way can move the rows after the jump has landed; `historySearch` runs this again when it is down.
    if (picked && catchingUp) return;
    const place = told.find(each => each.key === target);
    if (place || found && acquired) {
      if (!picked) return;
      useViewStore.getState().setEvent(picked);
      const card = targets.get(picked);
      const held = card ? rows.find(row => row.key === card) : undefined;
      if (held) setChosen(now => opened(now, held));
      const jump = ++jumps.current, lit = card ?? picked;
      setFlash({ key: lit, jump, landed: false });
      const landed = () => setFlash(now => now?.jump === jump ? { ...now, landed: true } : now);
      let scrollTimer: number | undefined;
      const frame = requestAnimationFrame(() => {
        // The row named opens as it is reached. Find the destination after its disclosure settles, so its heading stays in view.
        scrollTimer = window.setTimeout(() => {
          const area = feedList.current?.closest("[data-reader-content]") ?? document;
          const folded = area.querySelector<HTMLElement>(`[data-folded-report="${CSS.escape(picked)}"]`);
          const row = area.querySelector<HTMLElement>(`li[data-report-key="${CSS.escape(card ?? picked)}"]`);
          const work = everyTurn.find(each => each.told.includes(picked) || each.work.some(inside => inside.key === (card ?? picked)));
          const box = work && area.querySelector<HTMLElement>(`[data-turn-work="${CSS.escape(work.key)}"]`);
          if (box) {
            // Its row is there once the turn's work is read and open; until then, and where it is none of its rows, the work itself.
            const inside = () => box.querySelector<HTMLElement>(place ? place.request ? `[data-turn-job="${CSS.escape(place.request)}"]` : `[data-turn-run="${CSS.escape(place.run ?? "")}"]` : `[data-turn-record="${CSS.escape(card ?? picked)}"]`);
            const arrive = (at: HTMLElement | null) => { scrollReport(at ?? box, "start", () => { if (at) lightRow(at); landed(); }); useTimeView.getState().pick(task.id, null); };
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
          const destination = folded ?? row?.querySelector<HTMLElement>("button[aria-expanded]") ?? row;
          if (destination) scrollReport(destination, questionJump ? "start" : "center", landed);
          else landed();
          useTimeView.getState().pick(task.id, null);
        }, reducedMotion() ? 0 : duration("base"));
      });
      return () => { cancelAnimationFrame(frame); clearTimeout(scrollTimer); };
    }
    // A failed read waits for the column's retry button; the jump stays, so a retry that succeeds still lands it.
    if (historySearch === "older") void history.fetchNextPage();
    else if (historySearch === "end" && picked) useTimeView.getState().pick(task.id, null);
  }, [picked, event, reports, told, rows, targets, task.id, historySearch, history.hasNextPage, history.data, history.fetchNextPage, setChosen]);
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
  // the reports, growing or going, a report's words growing with new facts (useListMotion). The questions bar above the
  // list moves its own height (QuestionsBar).
  // An arriving row fades in where it lands when it is news: a row drawn above every report drawn before it, in
  // History's own order (a report at the same time as the newest is news too), whether written just now or while the
  // saved History stood here. Only reports are counted: neither a day's divider (one arriving above every report,
  // yesterday's when the day turns over the rows it now heads, is news) nor the rows standing above the reports. What
  // fills an empty feed, older pages and a report folding into another are not news; a group of reports answers to every
  // report it holds, so one joining it is no new row. While reading below, the Reader retains the position instead: a
  // second reflow animation would move the same rows twice.
  const feedList = useRef<HTMLOListElement>(null);
  useListMotion(feedList, [shown.map(report => report.key).join(" "), today],
    (item, { stayed }) => {
      const before = stayed.filter(other => other.hasAttribute("data-report-key"));
      return before.length > 0 && before.every(other => !!(item.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING));
    },
    list => (list.closest<HTMLElement>("[data-reader-content]")?.scrollTop ?? 0) === 0,
    // The rows read and draw their own facts (the working row, a report's words), past what `deps` say.
    { watchesDrawing: true });
  // One spacing rule with MarkdownBody's FLOW steps (4 attach · 8 block · 16 section): the rail owns a 16px gutter and
  // time, child link, body and nested groups all start at the time's left edge. A row's head keeps 10px above its
  // words; an open body starts 12px under them and ends with its last block 8px further down; its copy takes no line of
  // its own but stands on the head's first line, left of the ⌃ (ROW_HEAD, HeadCopy).
  // A nested group (earlier reports, waiting actions) opens 16px below the body as a line plus 12px, like a quote.
  // The rail is the list's 1px left border, its left edge a pixel left of a row's edge (--rail): what stands on it is
  // centred on the border's centre, from a row's edge or a gutter further from inside its words (RailTime).
  // Placement needs the permitted pages already drawn, even if their refresh failed. A missing target is
  // exhausted only by a successful read; retained pages cannot complete that lookup on their own.
  const historyReady = !!pages && !catchingUp && !history.isFetching;
  // A new turn of the person's on this Task (a report or a question its ball now waits on) is read from its start. At the
  // column's top it arrives there in view; read below, the reading position holds the row in view (reading-position),
  // so the new record would come in above the screen and only its end might show: the column goes to its start. The
  // turn the feed was first drawn with is not new: opening the Task places the column by its own rules. The turn is
  // followed as its rows are drawn, whatever else History is still reading.
  const turnKey = rows.find(row => row.report.currentWait)?.key ?? null;
  const drawnTurn = useRef<string | null | undefined>(undefined);
  const rowsDrawn = !!pages && !catchingUp;
  useEffect(() => {
    if (!rowsDrawn) return;
    const before = drawnTurn.current;
    drawnTurn.current = turnKey;
    if (before === undefined || turnKey === null || turnKey === before) return;
    const row = feedList.current?.querySelector<HTMLElement>(`li[data-report-key="${CSS.escape(turnKey)}"]`);
    if (row && (row.closest<HTMLElement>("[data-reader-content]")?.scrollTop ?? 0) > 0) scrollReport(row, "start");
  }, [turnKey, rowsDrawn]);
  const figures = heads.size > 0 && hasFigures(task);
  const versions = pages?.[0]?.figures;
  // Read whole and holding no row; a refresh of it in flight does not take that back (the note would blink with each one).
  const historyEmpty = !!pages && !catchingUp && history.isSuccess && !history.hasNextPage && !rows.length;
  const item = (row: HistoryRow, place: RowPlace) => <HistoryItem key={row.key} row={row} {...place} task={rowTask} gallery={gallery} onFollow={onFollow} onToggle={toggle} onWork={showWork} flash={flash?.key === row.key}
    pressed={chosen.get(row.key) === true}
    open={chosen.get(row.key) ?? ((row.key === firstReport?.key || standing === row.key) && saysMore(row))} />;
  // What was asked for your words: open, an instruction says where its work is read; this opens that work and brings it into view.
  const showWork = useCallback((turnKey: string) => {
    openWork(turnKey, EVERYONE);
    const work = feedList.current?.querySelector<HTMLElement>(`[data-turn-work="${CSS.escape(turnKey)}"]`);
    if (!work) return;
    // Focus goes with the eye, so the keys and a screen reader go on from the work, not from the row left behind; the light
    // below shows where, so no ring stays round the card.
    if (!work.hasAttribute("tabindex")) work.setAttribute("tabindex", "-1");
    work.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
    // Once there, its edge lights for a moment, as a row a jump lands on does (lightRow), keeping its own ground.
    scrollReport(work, "start", () => work.animate([{ outline: "2px solid color-mix(in oklab, var(--ink) 40%, transparent)" }, { outline: "2px solid transparent" }], { duration: 1800 }));
  }, [openWork]);
  const selfFlow = useMemo((): Flow => { const owner = { party: "self", taskId: task.id, role: "owner" } as const; return { from: owner, to: owner }; }, [task.id]);
  /**
   * A turn's records, replies and work in their places on the rail (FeedDays' plan). While the card of the work going
   * on holds a turn's work (`carded`), that card is its work: the owner's row at the top of the turn, going on now.
   * Each place carries on the colour of the one right above it; the first, the one the rail ends in above the turn.
   */
  const railOf = ({ turn, places, carded, above }: TurnPlan) => {
    const work = workOf(turn), endRow = turnEnd(turn), end = !!endRow;
    return places.map((place, at) => {
      const joins = { hands: place.hands, fed: place.fed, apart: at > 0 && !place.hands, above: at === 0 ? above : placeTint(places[at - 1]!, carded) };
      if (place.part === "work") return carded ? <WorkingCard key={`work:${turn.key}`} task={task} turn={work} asks={turn.asks} onFollow={onFollow} place={joins} />
        : <WorkRow key={`work:${turn.key}`} at={place.at} agent={agentAt(selfFlow.from, place.at, "from")} {...joins} {...work!} hang={end} />;
      if (place.part === "reply") return item(place.row, { ...joins, frame: place.frame, reply: true, passed: false, answers: false, workTurn: null, verdicts: null, endAbove: false, figures: null });
      return item(place.row, { ...joins, frame: place.frame, reply: false, passed: place.passed, answers: place.answers, workTurn: place.passed && turn.head ? turn.key : null,
        verdicts: place.verdicts ? turn : null, endAbove: place.endAbove, figures: turn.head && !turn.head.live && place.row.key === endRow?.key ? { turn: turn.key, from: turn.head.from, worked: turn.head.seats > 0 } : null });
    });
  };
  /** A day's turns, each its divider over its rail: the rail runs on from the turn above, across the divider, to its first mark. */
  const drawDays = (layout: FeedLayout) => layout.map(day => <li key={day.key} data-day={day.key} className="relative">
    <DayHead at={day.at} motionKey={`day:${day.key}`} />
    <ol className="isolate m-0 flex list-none flex-col p-0"><DayBase.Provider value={day.at}>{day.turns.map((plan, at) => {
      const { turn } = plan;
      return <li key={turn.key} data-turn={turn.key} className={`relative pb-1 [&_article]:border-b-0 ${turn.head || at === 0 ? "" : "border-t border-line pt-3"}`}>
        {turn.head ? <TurnHeadLine head={turn.head} carded={plan.carded} above={plan.above} hands={plan.crosses} />
          : plan.above && <RailJoin above={plan.above} className="-top-[5px] h-[17px]" />}
        <ol className="m-0 flex list-none flex-col p-0">{railOf(plan)}</ol></li>;
    })}</DayBase.Provider></ol></li>);
  const workOf = (turn: FeedTurn): TurnWorkProps | null => turn.head && { turnKey: turn.key, result: turn.above[0]?.key, head: turn.head, records: turn.work, open: workOpen.get(turn.key) ?? null,
    named: address && (turn.told.includes(address) || turn.work.some(row => row.key === address)) ? address : null, setOpen: openWork, task: rowTask, onFollow };
  const feed = <WaitFrom.Provider value={waitOf}><div ref={arriving} data-report-feed data-history-ready={historyReady} data-history-exhausted={history.isSuccess && historyReady && !history.hasNextPage} aria-busy={history.isPending || history.isFetchingNextPage} className="group/feed pb-6">
      {task.userQuestions === null && <ReadFailure what={t('reportFeed.questionsUnavailable')} />}
      {task.userReviews === null && <ReadFailure what={t('reportFeed.reviewsUnavailable')} />}
      <UrlImageSlider images={gallery} />
      <FeedWords.Provider value={words}><FeedAgents taskId={task.id} historyNames={agentNames}><FeedTask.Provider value={task}><Today.Provider value={today}>{pages && <DisclosureBody open={figures} className={`mr-0 pr-0 transition-[height,margin-top] ${figures ? "-mt-2" : ""}`}><RunStats taskId={task.id} self={versions?.self} subtree={versions?.subtree} ready={!!pages} /></DisclosureBody>}{pages && <ChecklistLine taskId={task.id} last={pages[0]?.checklist} />}{/* The head of History, above the turns and off their rail: what waits on you. Every Task's turns then start the
          same way, whether it has it or not. */}
      <div data-history-head><QuestionsBar task={task} /></div>
      <ol ref={feedList} className="m-0 ml-2 flex list-none flex-col border-l border-rule p-0 pt-4 empty:pt-0 [--gutter:--spacing(4)] [--rail:-1px]">
      {/* The work going on stands in its turn once that turn is drawn (railOf); until then, at the top. */}
      {!placed && <WorkingRow task={task} turn={liveTurn && workOf(liveTurn)} asks={liveTurn?.asks ?? NO_ROWS} onFollow={onFollow} />}
      <AssignedRow task={task} />
      {shownDays.length > 0 && <FeedDays days={shownDays} placed={placed?.key} self={selfFlow}>{drawDays}</FeedDays>}
</ol>
      {historyEmpty && <EmptyHistoryNote task={task} owned={!!crewOf(task.id, people).responsible} />}
</Today.Provider></FeedTask.Provider></FeedAgents></FeedWords.Provider>
    <PendingRegion pending={history.isPending || history.isFetchingNextPage || readingOlder} shape="reportLines" />
    {/* Out of reach, reports this device does not hold say so (they are read once serve is back); what is held says its
        time in the bar's one offline mark. */}
    {failure && (historyRead.assessment.state === 'refused' ? <ReadFailure error={failure} retry={historyRead.retry} /> : offline ? (!history.data || history.isFetchNextPageError) && <ReadNote kind="absent" />
      : <ReadFailure error={failure} retry={historyRead.retry} />)}
    <div ref={bottom} />
  </div></WaitFrom.Provider>;
  return feed;
});

const NO_ROWS: readonly HistoryRow[] = [];
/**
 * The rows a record named by the URL or a jump opens: its own, and a dialogue's reply too, which stands on its own row
 * over your words (dialogueRows) and is what the dialogue is read for. Already open (pressed open, which names it too),
 * the record leaves its reply as it is.
 */
function opened(now: ReadonlyMap<string, boolean>, row: HistoryRow): ReadonlyMap<string, boolean> {
  if (now.get(row.key)) return now;
  return new Map([...now, ...[row.key, ...dialogueRows(row) ? [replyKey(row.key)] : []].map(key => [key, true] as const)]);
}

/**
 * Each party's colour on the rail: you and the Coordinator their own, as their tags have it; the open Task's owner, its
 * members and other Tasks one grey (--muted), which is as light as those two colours in either theme, so the three
 * read as one family and none is heavier than the others (the ink was near black on a light ground); the record that
 * finished the Task its check's green.
 */
const TINT = { you: "[--tint:var(--party-you)]", coordinator: "[--tint:var(--party-coordinator)]", self: "[--tint:var(--muted)]", member: "[--tint:var(--muted)]",
  child: "[--tint:var(--muted)]", parent: "[--tint:var(--muted)]", other: "[--tint:var(--muted)]", done: "[--tint:var(--done)]", live: "[--tint:var(--working)]" } as const;
type Tint = keyof typeof TINT;
/**
 * Each party's colour itself, for a line carried on in the colour of what stands above it (RailLine's `above`, RailJoin):
 * read from TINT, whose classes stay written out whole so the styles are found in them.
 */
const TINT_COLOUR = Object.fromEntries(Object.entries(TINT).map(([tint, set]) => [tint, set.slice("[--tint:".length, -1)])) as Record<Tint, string>;
const tintOf = (row: HistoryRow): Tint => row.report.finish ? "done" : row.flow.from.role === "member" ? "member" : row.flow.from.party;
/** The colour a place's line is drawn in: its row's sender's; the work the owner's, or while its card stands for it (`carded`) the colour of work going on. */
const placeTint = (place: { row: HistoryRow | null }, carded: boolean): Tint => place.row ? tintOf(place.row) : carded ? "live" : "self";
/** Where a row's mark stands on the rail, from its top: its head's room above the time and half the time's line (RECORD_HEAD). */
const DOT = "[--dot:--spacing(5)] narrow:[--dot:--spacing(4.75)]";

/**
 * The colour of a row's own parts on the rail (its line and its hand-over head), set once on the row as `--rail-ink`: its
 * party's (`--tint`) a little faint over the ground, mixed opaque so lines meeting end to end never darken where they
 * touch. Nothing is laid over the rail to say a row is pointed at or lit.
 * Pointed at or lit, its record (the row's article, `peer/record`) gives the line and the head alone the full colour
 * (RAIL_FULL): they stand after it in the row, so a plain sibling rule reaches them. Changed on the row itself, or read
 * through `:has()`, the colour made the browser work out the styles of the whole History again on every row the pointer
 * passes over as History scrolls under it.
 */
const RAIL_INK = "[--rail-ink:color-mix(in_srgb,var(--tint)_55%,var(--lit))]";
const RAIL_FULL = { bg: "peer-hover/record:bg-(--tint) peer-data-lit/record:bg-(--tint)", text: "peer-hover/record:text-(--tint) peer-data-lit/record:text-(--tint)" } as const;
/** A line carried on in the colour of what stands above it (`above`), as faint as that one's own. */
function RailJoin({ above, className }: { above: Tint; className: string }) {
  return <span aria-hidden data-rail-join style={{ "--above": TINT_COLOUR[above] } as CSSProperties}
    className={`${ON_RAIL} w-0.5 bg-[color-mix(in_srgb,var(--above)_55%,var(--lit))] ${className}`} />;
}
/**
 * The head of a hand-over: a small filled arrowhead, as wide as four of the line it ends, its corners rounded by its own
 * stroke. It takes the colour of whatever it is set in (currentColor), so with its line it reads as one thing.
 */
function RailHead({ className }: { className: string }) {
  return <svg aria-hidden data-rail-hand viewBox="0 0 8 6" className={`h-1.5 w-2 overflow-visible ${className}`}>
    <path d="M4 .9 7.1 5.1H.9Z" fill="currentColor" stroke="currentColor" strokeWidth={1} strokeLinejoin="round" /></svg>;
}

/**
 * A place's parts on the rail: one set in one colour (RAIL_INK), read from its foot up as line, mark, line, head. The
 * rail runs unbroken from mark to mark down a day; only a hand-over breaks it, for its head. Every length is here:
 * - Its own line runs from its mark down through what it says and the room after that to its foot (14px past its last
 *   words), so it never ends level with them. Its mark stands on the line with nothing cut out round it.
 * - What it says was handed to what stands right above it (`hands`): its line rises through its mark to its top, and
 *   ends in a head 4px into the room above. The line above (`fed`) stops 8px short of its foot, so 4px of the ground
 *   stand between it and the head, and it still runs 6px past its last words.
 * - Where nothing is handed on, it carries on the line of what stands right above it down to its mark, in that one's
 *   colour (`above`, RailJoin): the colour changes under the mark. A row that starts a new exchange in its turn
 *   (`apart`) stands 12px lower, and the line carried on crosses that room too.
 * `state`: a text colour its line and head take in place of its party's (a row whose mark says a state).
 */
type RailPlace = { hands: boolean; fed: boolean; apart: boolean; above: Tint | null };
function RailLine({ hands, fed, apart, above, state }: RailPlace & { state?: string }) {
  return <>
    {!hands && above && <RailJoin above={above} className={apart ? "-top-3 h-[calc(var(--dot)+--spacing(3))]" : "top-0 h-(--dot)"} />}
    <span aria-hidden data-rail-line className={`${ON_RAIL} w-0.5 ${state ? `bg-current ${state}` : `bg-(--rail-ink) ${RAIL_FULL.bg}`} ${hands ? "top-px" : "top-(--dot)"} ${fed ? "bottom-2 rounded-b-[1px]" : "bottom-0"}`} />
    {hands && <RailHead className={`${ON_RAIL} -top-1 ${state ?? `text-(--rail-ink) ${RAIL_FULL.text}`}`} />}
  </>;
}
/** The room over a row that starts a new exchange in its turn: nothing was handed to what stands above it. */
const APART = "mt-3";

/**
 * A row's part of the frame round its exchange (Frame): a faint ground with a fainter edge, as wide as the record, so
 * your words, the reply to them and what was passed on of them read as one thing, and a question with its answer.
 * Each row draws its own part inside its own box and the parts meet edge to edge, so no element spans the rows and a
 * row off screen is still skipped whole. The frame stands 2px inside the first record's top and the last one's foot
 * (a row's foot is 4px under its record). A row standing apart inside it draws its part across that room as well.
 * It lies under the record, whose own ground covers it when the row is pointed at.
 */
const FRAME = { first: "top-0.5 bottom-0 rounded-t-lg border-b-0", middle: "top-0 bottom-0 border-y-0", last: "top-0 bottom-1.5 rounded-b-lg border-t-0", only: "top-0.5 bottom-1.5 rounded-lg" } as const;
const FRAME_APART = { first: FRAME.first, only: FRAME.only, middle: "-top-3 bottom-0 border-y-0", last: "-top-3 bottom-1.5 rounded-b-lg border-t-0" } as const;
function ExchangeFrame({ part, apart }: { part: Frame; apart: boolean }) {
  return <span aria-hidden data-exchange-frame={part}
    className={`pointer-events-none absolute right-0 left-(--gutter) border border-[color-mix(in_oklab,var(--ink)_5%,transparent)] bg-[color-mix(in_oklab,var(--ink)_4.5%,transparent)] ${(apart ? FRAME_APART : FRAME)[part]}`} />;
}

type FeedDay = { key: string; at: number; rows: readonly FeedTurn[] };
/**
 * One turn as History draws it: its places newest first (turnRail), whether the card of the work going on is its work
 * (`carded`), the colour the rail ends in right above it, which its divider and its first place carry on down (`above`),
 * and whether its first row hands up across its divider (`crosses`).
 */
type TurnPlan = { turn: FeedTurn; carded: boolean; places: readonly TurnPlace[]; above: Tint | null; crosses: boolean };
type FeedLayout = { key: string; at: number; turns: TurnPlan[] }[];

/**
 * Lay out every turn's places once. Opening a row does not change the plan, nor does what the work going on says with
 * every output, which only its card reads (WorkingView): the days are laid out again only when the card comes or goes,
 * or when the turns drawn are others.
 * How a turn's rail meets the one above it in its day:
 * - it runs on unbroken, across the divider, to the turn's first mark, in the colour it ends in above;
 * - your answer standing at the top, over its question, hands up to the turn right above when that turn's foot took
 *   those very words up (`crosses`, crossesUp): the line across the divider is the answer's own and ends in a head
 *   over it, and the foot above stops short for that head (`fed`). Where the words were taken up elsewhere, in a turn
 *   further up or in another day, neither is drawn: the rail runs on as it does over any other row;
 * - a question at the top was not said to what stands above it: no line joins them.
 */
function FeedDays({ days, placed, self, children }: { days: readonly FeedDay[]; placed?: string; self: Flow; children: (layout: FeedLayout) => ReactNode }) {
  const { runs, work } = useContext(WorkingView)!;
  const active = runs.length > 0 || work.length > 0 ? placed : undefined;
  const plan = useMemo((): FeedLayout => {
    const moves = answerMoves(days.flatMap(day => day.rows));
    return days.map(({ key, at, rows }) => {
      const rails = rows.map(turn => { const carded = turn.key === active; return { turn, carded, places: turnRail(turn, self, carded || !!turn.head?.seats, carded, moves) }; });
      // The head is the divider's to draw, so a turn with no divider does not cross.
      const crosses = rails.map(({ turn, places }, turnAt) => !!turn.head && crossesUp(places, rails[turnAt - 1]?.places));
      return { key, at, turns: rails.map(({ turn, carded, places }, turnAt): TurnPlan => {
        const first = places[0], over = rails[turnAt - 1], foot = over?.places.at(-1);
        const open = first?.part === "record" && !first.moved && first.row.report.kind === "question";
        return { turn, carded, crosses: crosses[turnAt]!, places: crosses[turnAt + 1] ? places.map((place, placeAt) => placeAt === places.length - 1 ? { ...place, fed: true } : place) : places,
          above: open ? null : crosses[turnAt] ? placeTint(first!, false) : foot ? placeTint(foot, over!.carded) : null };
      }) };
    });
  }, [days, active, self]);
  return useMemo(() => children(plan), [children, plan]);
}

/**
 * A turn's work as the owner's row on the rail, between what handed it on and what came of it: its head as every row's
 * (when it started, what it is, whose), and the work under it. Under the report or question it produced it stands folded
 * to its head line (`hang`); until one comes it stands open, above the record it is of. Who it went to is the owner
 * itself, so its head names only the owner. Its line runs on through the work's own room under it (TurnWork's frame).
 * Drawn again only when one of its props is another (each compared as it is: values, and the turn's own objects).
 */
const WorkRow = memo(function WorkRow({ at, agent, hands, fed, apart, above, ...turn }: TurnWorkProps & RailPlace & { at: string; /** The owner's agent when the work started. */ agent?: string }) {
  const { reader: t } = useFeedWords();
  const label = useFeedClock(true);
  // Where its work stands open under it, the work's own first line says the owner's model: the head says it only folded.
  const shown = !turn.hang || turn.open !== null, names = useContext(AgentNames);
  const model = agent && !shown ? agent : undefined;
  return <li data-work-row={turn.turnKey} data-motion-key={`work:${turn.turnKey}`} className={`history-row relative pb-3.5 pl-(--gutter) ${apart ? APART : ""} ${DOT} ${TINT.self} ${RAIL_INK}`}>
    {/* The whole row is its record (data-record): pointed at anywhere on it, its line and head words go full and it
        takes the ground a record takes (RECORD), which ends where its work's box ends, at the sides and under it. The
        row keeps the room every row has after it (14px) under that. */}
    <article data-record className="peer/record group/row relative rounded-md hover:bg-hover">
      <div data-work-row-head className={`grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 pt-2.5 narrow:gap-x-1.5 ${INSET} [--gutter:--spacing(5.5)]`}>
        <RailTime tinted mark={{ kind: "said", tone: "quiet" }}><time dateTime={at}>{label(at)}</time></RailTime>
        <span data-row-name className="col-start-2 row-start-1 flex min-w-0 items-baseline gap-x-1 whitespace-nowrap py-px narrow:gap-x-0.5 narrow:py-0 text-xs text-soft group-hover/row:text-ink group-data-lit/row:text-ink">
          <span data-row-said className="sr-only">{t("reportFeed.row.own", { who: [t("reportFeed.row.party.self"), agent && modelLabel(agent, names).full].filter(Boolean).join(" ") })}</span>
          <span data-row-kind className="flex-none">{t("reportFeed.row.kind.work")}</span>
          <span className="-my-px ml-1.5 flex min-w-0 items-baseline narrow:my-0 narrow:ml-0.5"><PartyTag end={model ? { party: "self", agent: model } : { party: "self" }} /></span>
        </span>
      </div>
      <TurnWork {...turn} />
    </article>
    {/* After the record, so it lights them (RAIL_FULL). */}
    <RailLine hands={hands} fed={fed} apart={apart} above={above} />
  </li>;
});

/**
 * A turn's head over its records: one thin line set to the right, off the column the rows' heads read down, so what
 * stands right over it (an answer) and right under it (the question it answers) read as one exchange. A rule runs
 * from the rail to its words: when you asked, in one colour, size and weight. How long the turn took and its tokens
 * are the record it ended with's to say (TurnFigures), under that record's words. Still at work, it says so and for
 * how long, unless the card of the work going on stands in it (`carded`) and says that itself.
 * Where the column is too narrow for it, the rule gives way first, down to nothing; then the words wrap by whole
 * figures, each line set to the right.
 */
const TurnHeadLine = memo(function TurnHeadLine({ head, carded, above, hands }: { head: TurnHead; carded: boolean;
  /** The colour the rail ends in right above it. */ above: Tint | null; /** The turn's first row hands up across it (TurnPlan's `crosses`). */ hands: boolean }) {
  const { t, clock } = useTurnWords();
  // The rail passes it unbroken, from the foot of the turn above (its pb-1) on to this turn's first mark.
  // One rhythm with the rows (24px from a row's last words to the next row's head, 36px where a new exchange starts):
  // 18px from the last words of the turn above to its line (that turn's rows end 14px under their words, then its
  // foot's 4px), the line itself, and 10px on to its first row's head (the row's own), so it is nearer the rows it
  // heads, and a turn starts no further down than a line more than a new exchange does. The card of the work going on
  // has no room of its own over it as a row's head has: the line keeps those 10px for it.
  return <div data-turn-head className={`relative pl-(--gutter) text-xs text-soft tabular-nums ${carded ? "pb-2.5" : ""}`}>
    {/* Handed up across it (`hands`): the line is the first row's own, and ends in a head in the room the turn above left. */}
    {above && <RailJoin above={above} className={hands ? "-top-0.5 bottom-0" : "-top-1 bottom-0"} />}
    {above && hands && <span aria-hidden className={`contents ${TINT[above]} ${RAIL_INK} text-(--rail-ink)`}><RailHead className={`${ON_RAIL} -top-2`} /></span>}
    <p className={`m-0 flex items-center gap-x-2.5 ${INSET}`}>
      <span aria-hidden data-turn-rule className="min-w-0 flex-1 border-t border-rule" />
      <span data-turn-line className="flex min-w-0 flex-wrap justify-end gap-x-2.5">
        <span className="whitespace-nowrap"><Trans t={t} i18nKey="turns.head.asked" values={{ at: clock(head.from) }} components={{ v: <span /> }} /></span>
        {head.live && !carded && <><span className="whitespace-nowrap">{t("turns.head.working")}</span><span className="whitespace-nowrap"><Since from={head.from} /></span></>}
      </span></p>
  </div>;
});
/**
 * How long a turn took from its request to the record it ended with, and the tokens its work took (the work's own
 * total, read with the work), said under that record's words once the turn's work is over (until then the divider
 * says it is at work, and the tokens are still growing). The time says it is from the request; what each figure
 * is in whole (request to question, in all) is said to a screen reader. What is not known is not said.
 */
type TurnSpan = { turn: string; from: string; worked: boolean };
const sameSpan = (a: TurnSpan | null, b: TurnSpan | null) => a === b || !!a && !!b && a.turn === b.turn && a.from === b.from && a.worked === b.worked;
const TurnFigures = memo(function TurnFigures({ taskId, span, end }: { taskId: string; span: TurnSpan; end: { kind: string; at: string } }) {
  const { t, length } = useTurnWords();
  const tokens = useHeldTurnWork(taskId, span.turn, span.worked)?.tokens ?? null;
  const took = length(Date.parse(end.at) - Date.parse(span.from));
  return <span data-turn-figures className="flex flex-none items-baseline gap-x-2.5 text-soft tabular-nums group-hover/row:text-ink group-data-lit/row:text-ink">
    <span data-turn-took className="whitespace-nowrap"><span className="sr-only select-none">{t(end.kind === "question" ? "turns.head.toQuestion" : "turns.head.toReport", { time: took })}</span><span aria-hidden>{t("turns.head.since", { time: took })}</span></span>
    {tokens !== null && <span data-turn-tokens className="whitespace-nowrap"><span className="sr-only select-none">{t("turns.total", { tokens: tokenText(tokens) })}</span><span aria-hidden>{t("turns.stats.tokens", { tokens: tokenText(tokens) })}</span></span>}
  </span>;
}, (a, b) => a.taskId === b.taskId && sameSpan(a.span, b.span) && a.end.kind === b.end.kind && a.end.at === b.end.at);
/** How long since `from`, kept up to date: a turn still at work. */
function Since({ from }: { from: string }) {
  const { t, length } = useTurnWords(), now = useNow();
  return <>{t("turns.head.since", { time: length(Math.max(0, now - Date.parse(from))) })}</>;
}

/**
 * A row in its place on the rail. The row pointed at, here or on the list's line, is asked of the store here and not of
 * the feed, so moving along a long History draws the two rows it moves between and no others.
 */
const HistoryItem = memo(function HistoryItem({ row, hands, fed, apart, above, frame, pressed, flash, ...props }: RowProps & RowPlace & { pressed: boolean; flash: boolean }) {
  const report = row.report, taskId = props.task.id;
  const hovered = useTimeView(state => state.hovered?.taskId === taskId && state.hovered.key === row.key);
  // A row is pointed at or jumped to: its words darken and its own line and head go full (RAIL_INK).
  const pointed = flash || hovered;
  // A record with a mark on the list's line is pointed at there too while the pointer is on it.
  const point = (on: boolean) => { if (report.mark || report.finish) useTimeView.getState().hover(taskId, on ? row.key : null); };
  // The current wait, and the row a jump lands on, say it on their own line and head, not on a line laid over them: in the
  // colour their mark has, full. A mark that says a state keeps that state's colour (RailTime); a plain one has its
  // party's, which a row jumped to takes full as a row pointed at does.
  const tone = reportTone(report);
  const state = (report.currentWait || flash) && !report.finish && tone !== "quiet" && tone !== "working" ? TONE[tone] : undefined;
  // A dialogue's reply is a row of the dialogue's record: its address is the dialogue's, and your words' row holds it.
  const own = props.reply ? { "data-reply-of": report.key } : { "data-report-key": row.key };
  return <li {...own} data-history-keep={pressed ? report.key : undefined} data-motion-key={[row.key, ...row.older.map(each => each.key)].join(" ")}
    className={`history-row relative pb-1 pl-(--gutter) ${apart ? APART : ""} ${DOT} ${TINT[tintOf(row)]} ${RAIL_INK}`}>
    {/* Before the record, so the record stands over it. */}
    {frame && <ExchangeFrame part={frame} apart={apart} />}
    {/* What it handed over the row right above took up, or nobody's row did: then its head says who it went to (`unmet`). */}
    <RecordRow row={row} lit={pointed} onPoint={point} unmet={!hands} {...props} />
    {/* After the record, so it lights them (RAIL_FULL). */}
    <RailLine hands={hands} fed={fed} apart={apart} above={above} state={state} />
  </li>;
}, (a, b) => sameRow(a.row, b.row) && a.hands === b.hands && a.fed === b.fed && a.apart === b.apart && a.above === b.above && a.frame === b.frame && a.reply === b.reply && a.passed === b.passed && a.answers === b.answers && a.workTurn === b.workTurn
  && a.verdicts === b.verdicts && a.endAbove === b.endAbove && sameSpan(a.figures, b.figures) && a.open === b.open && a.pressed === b.pressed && a.flash === b.flash && a.task === b.task
  && a.gallery === b.gallery && a.onFollow === b.onFollow && a.onToggle === b.onToggle && a.onWork === b.onWork);

type RowTask = MarkdownTask & Pick<TaskDetail, "questions">;
/**
 * Where a row stands in its turn. `hands`/`fed`: whether it handed what it says to the row right above it, and whether the
 * row right under it handed it what it says; `apart`: it starts a new exchange under another row of its turn; `above`: the
 * colour the rail ends in right above it (RailLine). `frame`: its part of the frame round its exchange (ExchangeFrame). `reply`:
 * the Coordinator's reply of a dialogue, on its own row over your words. `passed`: an instruction the Coordinator passed
 * on of your words, with `workTurn` the turn whose work it opens. `verdicts`: the turn whose verdicts stand under it.
 * `endAbove`: what ended it (your confirmation, or the answer framed with it) stands right above it, so it does not say it
 * again. `figures`: the turn it ended (its key, when it was asked and whether it has work), whose time and tokens it
 * says under its words (TurnFigures).
 */
type RowPlace = RailPlace & { frame: Frame | null; reply: boolean; passed: boolean; answers: boolean; workTurn: string | null; verdicts: FeedTurn | null; endAbove: boolean; figures: TurnSpan | null };
type RowProps = { row: HistoryRow; open: boolean; onToggle: (row: HistoryRow, wasOpen: boolean) => void; task: RowTask; gallery: GalleryImage[]; onFollow: (id: string) => void;
  onWork: (turn: string) => void } & Omit<RowPlace, keyof RailPlace | "frame">;
type RecordProps = RowProps & { lit: boolean; onPoint: (on: boolean) => void; /** What it handed over the row right above it did not take up: nobody's row stands at its line's end. */ unmet: boolean };
/**
 * The one row of History: every record, whatever its kind or state, is this. Its time on the rail with its dot,
 * then who it came from or went to, what it says, and how it ended when it waits on someone. What is written only goes
 * darker when it is the row being read: colour and weight say only what is yours to do, or what closed and needs no reading.
 */
function RecordRow({ row, lit, onPoint, unmet, open: wanted, onToggle, task, gallery, onFollow, onWork, reply, passed, answers, workTurn, verdicts, endAbove, figures }: RecordProps) {
  const { reader: t, ui, locale } = useFeedWords();
  const stateWords = (state: TaskState) => stateWord(state, ui);
  const label = useFeedClock(true);
  const { report, sameTitle: same, outcome } = row;
  const home = report.taskId;
  const request = isInstruction(report);
  const plain = (report.note?.title ?? report.text).replace(/\bR\d+\b/g, "").replace(/\s+/g, " ").trim();
  // One word for one act, whoever does it (the sender stands next to it): what you tell the Coordinator and what it
  // passes on to the Task are both a request, as the turn's divider and its work call it; either is an answer when it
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
    : report.changed ? t("reportFeed.row.changedTo", { state: stateWords(report.changed) })
    : report.cause ? causeReason(report.cause, ui)
    : report.kind === "error" || report.kind === "run_end" ? t(`history.reasons.${report.text}`, { defaultValue: t("history.reasons.unknown") })
    : report.kind === "answer" ? answerLine(taskStatement(report.quote ?? report.answerText ?? report.description ?? report.text, home)) || kindWord
    : taskStatement(plain, home) || kindWord;
  const received = report.consumedBy?.length ? t("reportFeed.received") : null;
  const context = { task, gallery, onFollow };
  // The other Task the row names: where an instruction passed on went, or the Task at either end of any other row.
  const ends = rowEnds(row), away = ("own" in ends ? [ends.own] : ends.ends).filter(end => end.taskId && end.party !== "self");
  const elsewhere = passed && home !== task.id ? [{ id: home, title: away.find(end => end.taskId === home)?.title }]
    : away.flatMap((end, at) => away.findIndex(each => each.taskId === end.taskId) === at ? [{ id: end.taskId!, title: end.title }] : []);
  const work = passed ? workTurn : null;
  // A row whose closed words are all its open state would show does not open (closedSaysAll, the one rule). Its words
  // are drawn up to two lines, so the rule holds only while they are not cut there: that is measured on the words
  // themselves, closed, and only on such a row (watchCut: one observer, no reads on scroll). Until the first measure
  // comes (before the first paint) the row waits closed, so one asked open (standing, pressed before, named by an
  // address) never shows a body that says nothing more; a row named by a jump then only lights.
  const all = closedSaysAll(row, words, !!(received || work || elsewhere.length));
  // A Run's end and a failure say their reason whole, on as many lines as it takes: never cut, never measured.
  const uncut = report.kind === "run_end" || report.kind === "error";
  const [fits, setFits] = useState<boolean | null>(null);
  const waits = all && !uncut && fits === null, opens = !(all && (uncut || fits === true));
  const open = wanted && opens && !waits;
  // Watched from the words' own ref: the head is a button or not by this answer, so the words are drawn anew when it
  // changes, and the watch moves to them with it. A row that fits is measured on, and opens again once it is cut (a
  // narrower column); one that is cut is measured on while closed, and stops opening once it fits.
  const measured = all && !uncut && !open;
  const wordsBox = useCallback((box: HTMLSpanElement | null) => {
    if (measured && box) return watchCut(box, cut => setFits(!cut));
  }, [measured, words]);
  // The commit the first measure comes in is no move of the row: what it opens then is drawn open at once.
  const settled = useRef(false), still = !settled.current;
  useLayoutEffect(() => { settled.current = !waits; }, [waits]);
  // An instruction's, an answer's or a dialogue's words (yours, or its reply on its own row) are its body's first line: open, the body says them once.
  const dialogue = report.kind === "dialogue", firstLine = request || report.kind === "answer" || dialogue;
  const handsOver = !report.note && (!!report.description || dialogue) && firstLine, bodySaysIt = open && handsOver;
  const wordsLine = useRef<HTMLSpanElement>(null);
  const leaving = useHandOver(bodySaysIt, wordsLine, still);
  // The head's words are its open heading only where they stay in it; handed over, they are always the closed line.
  const heading = open && !handsOver;
  const yours = !!report.userQuestion || outcome?.kind === "waiting" && outcome.on === "you";
  // How it ended, unless what ended it stands right above it and says so.
  const ended = outcome && !endAbove ? outcome : null;
  // Closed, weight says what is yours to do; open, the words are the head of what is read under them.
  const strong = yours || report.kind === "urgent";
  const faint = same || report.released;
  // An instruction's attached files: its first picture beside the closed row; all of them as cards when open.
  const sent = request && report.description ? splitAttachments(report.description, taskFileUrl(home, "")) : null;
  const held = (name: string) => home === task.id ? task.files.find(file => file.name === name) : undefined;
  const sentPicture = sent?.files.find(file => file.media);
  const media = request ? sentPicture?.path && held(sentPicture.path)?.name : firstReportMedia(report.description ?? "") ?? undefined;
  const shownMedia = media && (home !== task.id || isMedia(media) && held(media)) ? media : null;
  // What its copy takes: a note's own words where it has one, else what the record says.
  const copy = report.note?.description ? () => reportCopy(report.note!.title, report.note!.description) : recordCopy(report);
  const lines = <>
    <RailTime tinted mark={report.finish ? FINISH_MARK : { kind: "said", tone: reportTone(report) }}><time dateTime={report.at}>{label(report.at)}</time></RailTime>
    <RowName row={row} kindWord={kindWord} unmet={unmet} />
    {/* Open, its copy stands just left of its ⌃ (HeadCopy): the head keeps that room free, so who said it and on which
        model end before the copy's mark at any width (on a phone the mark is 16px in a 44px place to press). */}
    <span data-row-chevron className={`col-start-3 row-start-1 flex items-center justify-self-end ${open && copy ? "pl-7 narrow:pl-6" : ""} ${opens ? "" : "invisible"}`}><DisclosureChevron open={open} /></span>
    {/* What the row says, closed: up to two lines, whatever it is, so a row never keeps a line's room it does not use.
        Handed over to the body, the words leave as one, so the row never stands taller on the way than at either end. */}
    {/* What the Coordinator passed on says first where it went, with the conversation's own slip, on a line of its
        own: the words under it keep their two lines, and it stands the same closed and open. */}
    {passed && <span data-row-slip className="col-span-2 col-start-1 mt-1 flex min-w-0"><TaskSlip task={home} answer={answers} /></span>}
    {(!bodySaysIt || leaving) && words !== null && <span ref={wordsLine} data-row-said-lines data-leaving={leaving || undefined} aria-hidden={leaving || undefined} className="col-span-2 col-start-1 mt-0.5 block min-h-0 min-w-0 overflow-y-clip">
      <span ref={wordsBox} data-row-words dir="auto" title={same ? report.text : undefined} className={`min-w-0 ${dialogue || passed ? "text-sm" : "text-base"} ${heading || uncut ? "" : "line-clamp-2"} ${strong || heading ? "font-semibold" : "font-normal"} ${
        heading ? "text-ink" : faint || dialogue || passed ? opens ? SOFT_WORDS : SOFT_WORDS_STILL : strong ? "text-ink" : opens ? ROW_WORDS : ROW_WORDS_STILL}`}>{words}</span></span>}
    {!open && shownMedia && <MediaThumb name={shownMedia} src={taskFileUrl(home, shownMedia, held(shownMedia)?.revision)} className={FEED_THUMB} />}
    {!open && sent && sent.files.length > (shownMedia ? 1 : 0) && <span data-attachment-count className="relative z-1 col-start-3 row-start-2 flex flex-none items-center gap-0.5 text-xs text-muted">
      <Icon name="file" className="size-3.5" />{sent.files.length}</span>}
    {/* The place to answer, open below, says it waits: the words would push the first choice off a phone's screen. How
        it ended comes first and is never cut for the figures: where both do not fit, the figures go to a line of their own. */}
    {!(open && report.question) && (ended || figures) && <span data-row-foot className="col-span-2 col-start-1 mt-0.5 flex min-w-0 flex-wrap items-baseline gap-x-2.5 text-xs">
      {ended && <RowEnd outcome={ended} />}{figures && <TurnFigures taskId={task.id} span={figures} end={report} />}</span>}
  </>;
  return <><article data-report-card-open={open ? "" : undefined} data-released={report.released} data-lit={lit || undefined} className="peer/record relative border-b border-rule">
    {/* The record itself is the row the pointer lights (group/row), not how its result was taken under it. */}
    <div data-record data-lit={lit || undefined} onMouseEnter={() => onPoint(true)} onMouseLeave={() => onPoint(false)} className={RECORD}>
    <div className="flex items-baseline gap-2">
      {/* With nothing more to open it is no button: the same head in the same place, its room for the ⌄ kept (unseen),
          and its words can be selected, which is its copy. */}
      {opens ? <button type="button" aria-expanded={open} onClick={() => onToggle(row, open)} className={`${RECORD_HEAD} items-center rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink`}>{lines}</button>
        : <div data-row-whole className={`${RECORD_HEAD} items-center`}>{lines}</div>}
      {report.runId && <CloseRun runId={report.runId} taskId={task.id} />}
      {open && copy && <HeadCopy text={copy} />}
    </div>
    <DisclosureBody key={waits ? "waits" : "measured"} open={open}><div className="min-w-0 pb-2.5 font-normal text-ink">
      {same && <p className="mb-2 text-base font-medium">{report.text}</p>}
      {row.asks && <p data-row-asks className="mb-2 text-xs text-muted">{t("reportFeed.row.answerTo", { question: row.asks })}</p>}
      {report.quote && report.kind === "answer" && <p className="mb-2">{report.quote}</p>}
      {report.note?.description
        ? <><MarkdownBody text={report.note.description} task={task} onFollow={onFollow} gallery={gallery} galleryReportKey={`${report.key}:note`} />
          <RowFold label={t("reportFeed.sentBody")}><RecordBody report={report} {...context} copy /></RowFold></>
        : <RecordBody report={report} {...context}>
          {report.question && <FeedWaitingActions question={report.question} onFollow={onFollow} />}
        </RecordBody>}
      {/* Where it leads (an instruction's work, its Task) or that it was taken in: a line of its own under what it says. */}
      {(received || work || elsewhere.length > 0) && <div data-row-ways className="mt-2">{received && <p data-row-received className="m-0 text-xs text-muted">{received}</p>}
        {(work || elsewhere.length > 0) && <RowWays workTurn={work} elsewhere={elsewhere} onWork={onWork} onFollow={onFollow} />}</div>}
      {row.older.length > 0 && <RowFold label={t("reportFeed.row.older", { n: row.older.length })} holds={row.older.map(each => each.key)}>
        <ol className="m-0 list-none p-0">{row.older.map(each => {
          const copied = recordCopy(each);
          return <li key={each.key} data-folded-report={each.key} className="border-t border-rule py-2">
            {/* Its copy stands on its time's line, as a row's stands on its head's. */}
            <p className="mb-1 flex items-center justify-between gap-2 text-xs tabular-nums text-muted"><time dateTime={each.at}>{label(each.at)}</time>
              {copied && <CopyButton clip={() => textClip(copied())} label={t("reportFeed.copy")} className="-my-1.5 size-7 min-h-7 narrow:-my-3.5 narrow:size-11 narrow:min-h-11" />}</p>
            <RecordBody report={each} {...context} /></li>;
        })}</ol></RowFold>}
      {report.causes?.length ? <ul className="mt-2 m-0 list-none p-0 text-xs text-muted">{report.causes.map(cause => <li key={cause.id}>
        <button type="button" onClick={() => onFollow(cause.taskId)} className="min-h-7 text-left underline hover:text-ink narrow:min-h-11">
          {t("reportFeed.row.cause", { at: label(cause.at), title: cause.title || t("reportFeed.row.kind.report") })}</button></li>)}</ul> : null}
    </div></DisclosureBody></div>
  </article>
    {/* How the turn's result was taken stands under the record it was taken on, a step in: apart from it, so pointing at
        it does not light the record (RAIL_FULL). */}
    {verdicts?.head && <div className="[--gutter:--spacing(5)]"><HeldVerdicts task={task.id} turn={verdicts.key} head={verdicts.head} result={verdicts.above[0]?.key} /></div>}
  </>;
}

/** A failed Run that still waits for a decision can be closed from its row. */
function CloseRun({ runId, taskId }: { runId: string; taskId: string }) {
  const { t } = useTranslation("reader");
  const disabled = useWriteDisabled(taskId);
  return <Button variant="outline" className="min-h-7 px-2 text-xs" disabled={disabled}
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
 * What a record says, as its row opens it: its words, then what it asks (`children`). Its copy stands on its row's head
 * (HeadCopy); held where it has no head of its own (`copy`: the words sent under a note), the copy closes them.
 */
function RecordBody({ report, task, gallery, onFollow, copy, children }: { report: ReportEvent; task: MarkdownTask; gallery: GalleryImage[]; onFollow: (id: string) => void; copy?: boolean; children?: ReactNode }) {
  const openTaskFile = useViewStore(state => state.openTaskFile);
  // A dialogue's body is your words whole, then the reply.
  const yours = report.kind === "dialogue" && report.text ? <p data-row-said-words dir="auto" className="mb-2 whitespace-pre-wrap text-soft last:mb-0">{report.text}</p> : null;
  const copied = copy ? recordCopy(report) : null;
  if (!report.description) return <>{yours}{children}{copied && <BodyCopy text={copied} />}</>;
  const home = report.taskId, request = isInstruction(report), galleryKey = report.key;
  const held = (name: string) => home === task.id ? task.files.find(file => file.name === name) : undefined;
  const sent = request ? splitAttachments(report.description, taskFileUrl(home, "")) : null;
  const openAttachment = (path: string) => {
    const image = gallery.find(item => item.reportKey === galleryKey && item.path === path);
    if (image) useViewStore.getState().setImage(image.id);
    else openTaskFile(home, path);
  };
  return <>
    {yours}
    {sent ? <>{sent.words && <MarkdownBody text={sent.words} task={task} onFollow={onFollow} gallery={gallery} galleryReportKey={galleryKey} />}
        <AttachmentCards className={sent.words ? "mt-2" : undefined} cards={sent.files.map(file => {
          const saved = held(file.path);
          return { id: file.path, name: file.name, size: saved?.size,
            src: file.media && saved ? taskFileUrl(home, saved.name, saved.revision) : null, open: () => openAttachment(file.path) };
        })} /></>
      : report.kind === "answer" ? <MarkdownBody text={report.description} task={task} onFollow={onFollow} gallery={gallery} galleryReportKey={galleryKey} />
      : <ReportBody text={report.description} sourceTaskId={home} parentTask={task} gallery={gallery} galleryReportKey={galleryKey} onFollow={onFollow}
        files={report.kind === "dialogue" && report.answerFiles ? answerBodyFiles({ id: report.answerFiles.requestId, answerFiles: report.answerFiles.files }) : undefined} />}
    {children}
    {copied && <BodyCopy text={copied} />}
  </>;
}

/** What a row holds under its own words and stays closed until asked for: the words sent under a note, the earlier repeats. */
function RowFold({ label, holds, children }: { label: string; holds?: string[]; children: ReactNode }) {
  const event = useViewStore(state => state.event);
  const named = !!event && !!holds?.includes(event);
  const [open, setOpen] = useState(named);
  useEffect(() => { if (named) setOpen(true); }, [named]);
  return <div data-history-keep={open && holds ? holds.join(" ") : undefined} className="mt-4 border-l border-rule pl-3 text-sm">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-h-11 w-full items-center justify-between py-2 text-left text-muted">
      {label}<DisclosureChevron open={open} /></button>
    <DisclosureBody open={open}>{children}</DisclosureBody>
  </div>;
}

/**
 * Open, a row leads on: an instruction to the work it asked for, and any row to each other Task it names (the one it came
 * from, the one it went to). That Task is followed as any task reference in the row is (followReference: Back reopens this row
 * and marks the way taken).
 */
function RowWays({ workTurn, elsewhere, onWork, onFollow }: { workTurn: string | null; /** Each other Task it names, with its title, said in the way's label. */ elsewhere: readonly { id: string; title?: string }[]; onWork: (turn: string) => void; onFollow: (id: string) => void }) {
  const { reader: t } = useFeedWords();
  const openWords = (way: { id: string; title?: string }) => way.title ? t("reportFeed.row.openTask", { task: `${way.id} ${way.title}` }) : undefined;
  return <div className="flex flex-wrap gap-x-4 text-xs">
    {workTurn && <button type="button" data-instruction-work onClick={() => onWork(workTurn)} className={WAY}>{t("turns.instructionWork")}<Icon name="right" className="size-3" /></button>}
    {elsewhere.map(way => <button key={way.id} type="button" data-row-open data-task-reference={way.id} title={openWords(way)} aria-label={openWords(way)} onClick={event => followReference(event.currentTarget, way.id, () => onFollow(way.id))} className={WAY}>
      {t("reportFeed.row.openTask", { task: way.id })}<Icon name="right" className="size-3" /></button>)}</div>;
}

/** Words read as what a row holds rather than what it is: your words to the Coordinator, its reply, an instruction it passed on. */
const SOFT_WORDS = "text-soft group-hover/row:text-ink group-data-lit/row:text-ink";
/** The same words on a row with nothing to open: pointing at it changes nothing a press would act on, so they keep their
 * colour (the record's ground still says which row the pointer is on); named by a jump, they are read as any row's. */
const SOFT_WORDS_STILL = "text-soft group-data-lit/row:text-ink", ROW_WORDS_STILL = "text-row-words group-data-lit/row:text-ink";
/** A way on from an open instruction. */
const WAY = "inline-flex min-h-7 items-center gap-1 text-ink underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ink narrow:min-h-11";
/** What a History row says, not opened: a record's words, and as one with them, the words of the work going on now; opened, ink. */
const ROW_WORDS = "text-row-words group-hover/row:text-ink group-data-lit/row:text-ink";
/**
 * A record's box, and its ground: pointed at anywhere (its head, or what it says under it when open), or jumped to, it
 * takes the app's hover ground on itself, from one edge of the column to the other, where the work's box, the working
 * card and a turn's divider end too. Its words stand 6px in from that edge on both sides, so they never touch the
 * ground's edge; its mark still stands on the rail, 6px further from its time (--gutter, RailTime).
 */
const RECORD = "group/row relative rounded-md px-1.5 [--gutter:--spacing(5.5)] hover:bg-hover data-lit:bg-hover";
/** The room a record's words keep from the column's edge (RECORD), kept by what stands in the column with them. */
const INSET = "px-1.5";
/** A row's head: time, who, the way down the side; on a phone what it says takes the width under the time as well. */
/** A record's head. Its rows keep their own heights from the top (content-start): a phone's 44px floor, when an open row's
 * words have gone to its body, is room under the first line, not a taller first line its time would centre lower in. */
const RECORD_HEAD = "grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] content-start gap-x-2 narrow:gap-x-1.5 pt-2.5 pb-2.5 text-left narrow:min-h-11";

/**
 * What the record is, then who it was between (history-rows' rowName): the one it came from on the left, the one it
 * went to on the right, as short tags and the arrow. What it is comes first, right after the time, so rows can be read
 * down by kind. A screen reader hears it as words. It stays one line; where even short tags do not fit (larger text),
 * the two ends are cut at the line's end and what the record is stays whole. Open, the head says the same as closed, in
 * the same place: nothing of it moves when the row opens. Who it went to is named only where its kind does not say it
 * (namesRecipient): following the rail up says the rest, and a screen reader hears both. Where the rail leads to no row
 * (`unmet`: nobody's row took it up, so its line ends at its own mark), who a report went to
 * (namesUnmetRecipient) stands after who said it, quietly: its mark, and its word where the feed has the room.
 */
function RowName({ row, kindWord, unmet }: { row: HistoryRow; kindWord: string; unmet: boolean }) {
  const { reader: t } = useFeedWords();
  const urgent = row.report.kind === "urgent";
  const name = rowEnds(row), pair = "ends" in name && namesRecipient(row);
  const toward = unmet && !pair && "ends" in name && namesUnmetRecipient(row) ? name.ends[1] : null;
  const words = (end: NameEnd) => [t(`reportFeed.row.party.${end.party}`), end.taskId, end.agent, end.title].filter(Boolean).join(" ");
  const said = "own" in name ? t("reportFeed.row.own", { who: words(name.own) })
    : t("reportFeed.row.between", { from: words(name.ends[0]), to: words(name.ends[1]) });
  // The line itself keeps the 1px its tags stand out above and below its words (their py-px). A phone's tags
  // stand on the line with none.
  return <span data-row-name className="col-start-2 row-start-1 flex min-w-0 items-baseline gap-x-1 whitespace-nowrap py-px narrow:gap-x-0.5 narrow:py-0 text-xs text-soft group-hover/row:text-ink group-data-lit/row:text-ink">
    <span data-row-said className="sr-only">{said}</span>
    <span data-row-kind className={`flex-none ${urgent ? "font-semibold text-turn" : ""}`}>{kindWord}</span>
    {row.older.length > 0 && <span data-row-times className="flex-none tabular-nums">{t("reportFeed.row.times", { n: row.older.length + 1 })}</span>}
    {/* The whole head is one size of text at every width: where two ends do not fit, their agents' names are cut (PartyTag). */}
    {/* Cut across only: cut all round, a phone's tight small line cut the agents' g and p off below. */}
    <span data-row-ends className="-my-px ml-1.5 flex min-w-0 items-baseline overflow-x-clip gap-x-1 narrow:my-0 narrow:ml-0.5 narrow:gap-x-0.5">
      <PartyTag end={"own" in name ? name.own : name.ends[0]} pair={pair} />
      {pair && "ends" in name && <><TextMark className="narrow:mx-px"><Icon name="arrowRight" data-row-arrow className="size-3.5 narrow:size-3 text-muted group-hover/row:text-ink group-data-lit/row:text-ink" /></TextMark>
        <PartyTag end={name.ends[1]} pair /></>}
      {toward && <TowardTag end={toward} />}
    </span>
  </span>;
}

/** The feed's width (px) under which a row that names two ends says neither's agent: both at their longest need this much. */
const TIGHT_FEED = 640;
/** Each kind of party's one look (styles/reader.css gives its colour): people round, a member a ring, Tasks square, each with its own mark. */
const PARTY_MARK = { you: "human", coordinator: "chat", member: "member", self: "thisTask", parent: "parentTask", child: "childTask", other: "otherTask" } as const satisfies Record<NameEnd["party"], IconName>;
const PERSON = new Set<NameEnd["party"]>(["you", "coordinator", "member"]);

/** A party's mark before its words, centred on their capitals (TextMark): every tag of who, and a working child's line. */
function PartyMark({ party }: { party: NameEnd["party"] }) {
  return <TextMark><Icon name={PARTY_MARK[party]} className="party-mark size-3.5" /></TextMark>;
}

/**
 * One end of a row as a tag, the same on a closed row and an open one: its kind's mark, who it is, then the agent its
 * Run ran (opus(high)) wherever its record or its Task's people say one (you have none). The parent is its one word
 * (there is one), a child or any other Task its ID (a Task has many children, and rows from several stand together), a
 * person their word, and the Coordinator and the open Task their role, as the work details name them. Where the line
 * is too short for all of it, only the agent's name is cut (AgentLabel), never to less than its first letters (3ch):
 * who it is and the effort stay whole. A row that names two ends has no room for two agents in a narrow column (a
 * phone, a reader beside the list: the feed under TIGHT_FEED), so there neither is drawn, rather than a sliver of
 * each; the row's label still says them. The
 * title of a Task it names is said in the tag's label; the way to that Task is under what the row says (RowWays).
 */
function PartyTag({ end, pair }: { end: NameEnd; /** It is one of the two ends a row names. */ pair?: boolean }) {
  const { reader: t } = useFeedWords();
  const agentNames = useContext(AgentNames);
  const agent = end.agent && modelLabel(end.agent, agentNames);
  const kin = end.party === "parent";
  const task = !PERSON.has(end.party) && end.party !== "self";
  // The Coordinator and the owner are their role; a member with an agent is that agent (its mark says it is a member).
  const role = end.party === "coordinator" || end.party === "self";
  const word = kin ? t(`reportFeed.row.party.${end.party}`) : role || (!end.agent && PERSON.has(end.party)) ? t(`reportFeed.row.tag.${end.party}`) : null;
  const title = end.party === "coordinator" ? t("ui:role.coordinatorDescription") : kin ? [end.taskId, end.title].filter(Boolean).join(" ") : end.title;
  // It narrows only as far as its agent's name is ellipsized: narrowed further, the arrow after it lay over its last
  // words (You at 320px). On a phone it stands on the line's baseline with no 1px over and under.
  return <span aria-hidden data-row-end={end.party} title={title} className="party-tag inline-flex max-w-full items-baseline gap-1 whitespace-nowrap py-px narrow:gap-0.5 narrow:py-0">
    <PartyMark party={end.party} />
    {word && <span data-row-party className={`flex-none ${end.party === "self" ? "" : "font-semibold"}`}>{word}</span>}
    {task && end.taskId && !kin && <span data-row-task className="flex-none font-semibold tabular-nums">{end.taskId}</span>}
    {agent && <AgentLabel data-row-agent label={agent} mark={false} className={`min-w-min grid-cols-[auto_minmax(3ch,1fr)_auto] ${pair ? "group-data-feed-tight/feed:hidden" : ""}`} />}
  </span>;
}

/**
 * Who a row went to, where its line leads to no row: an arrow and that party's mark, in its colour, and its word where
 * the feed is not tight. It is lighter than a tag (no weight, no agent) and never narrows: the sender's agent before it
 * is cut first, as at any line's end.
 */
function TowardTag({ end }: { end: NameEnd }) {
  const { reader: t } = useFeedWords();
  const word = t(`reportFeed.row.tag.${end.party}`);
  return <span aria-hidden data-row-toward={end.party} title={word} className="party-tag inline-flex flex-none items-baseline gap-1 whitespace-nowrap text-muted narrow:gap-0.5">
    <TextMark><Icon name="arrowRight" className="size-3.5 narrow:size-3" /></TextMark>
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
  return <span data-row-end-words className={`min-w-0 truncate ${yours ? "font-medium text-turn" : "text-soft group-hover/row:text-ink group-data-lit/row:text-ink"}`}>{words}</span>;
}

const useTaskPeople = () => useContext(TaskPeople);
/**
 * Who a row is between, as its head and its open body both say it: a stop the AI stack carried on goes from the AI that
 * stopped to the one that took over, not back to its requester.
 */
function rowEnds(row: HistoryRow): HistoryRow["name"] {
  const { carriedOn, recipient } = row.report;
  return carriedOn && recipient && "ends" in row.name
    ? { ends: [row.name.ends[0], { ...row.name.ends[0], agent: carriedOnAgent(recipient) }] } : row.name;
}
const carriedOnAgent = (agent: NonNullable<ReportEvent["recipient"]>) =>
  runAgentLabel({ agent: agent.profileKey, modelId: agent.modelId ?? null, effort: agent.effort ?? null });
function carriedOnWords(report: ReportEvent, names: readonly ModelName[], t: TFunction<"reader">, ui: TFunction<"ui">): string {
  const reason = report.cause ? limitName(report.cause, ui) : t("reportFeed.row.carriedOn.limit");
  const next = report.recipient;
  return next ? t("reportFeed.row.carriedOn.to", { reason, next: `${next.profileKey} ${modelLabel(carriedOnAgent(next), names).short}` })
    : t("reportFeed.row.carriedOn.next", { reason });
}
const AgentNames = createContext<readonly ModelName[]>([]);

/** Parents whose work below was unfolded, so coming Back from a child finds the row as it was left. */
const unfoldedBelow = new Set<string>();

/** One owner of which working rows are drawn and which names those rows add to the History's scope. */
function FeedAgents({ taskId, historyNames, children }: { taskId: string; historyNames: readonly ModelName[]; children: ReactNode }) {
  const { t } = useTranslation("reader");
  const people = usePeopleFor(taskId, true);
  const [unfolded, setUnfolded] = useState(() => unfoldedBelow.has(taskId));
  const unfold = (next: boolean) => { if (next) unfoldedBelow.add(taskId); else unfoldedBelow.delete(taskId); setUnfolded(next); };
  const runs = working(taskId, people);
  const work = childWork(taskId, people);
  const shownWork = unfolded ? work : work.slice(0, 1);
  const names = [...historyNames, ...runs.map(run => agentModelName(run.modelId, run.effort, run.agent)),
    ...shownWork.flatMap(item => { const run = item.runs[0]!; return item.own ? [agentModelName(run.modelId, run.effort, run.agent)] : []; })];
  // Runtime activity updates do not change the set, so memoized History tags only redraw when their names change.
  const namesKey = JSON.stringify(names);
  const agentNames = useMemo(() => names, [namesKey, t]);
  const view = { runs, work, unfolded, unfold };
  return <TaskPeople.Provider value={people}><WorkingView.Provider value={view}><AgentNames.Provider value={agentNames}>
    {children}
  </AgentNames.Provider></WorkingView.Provider></TaskPeople.Provider>;
}
/**
 * The card of the work going on, here or below, and the turn it is for: one place for the same work. It stands at the top
 * of the column until its turn is drawn, then in that turn under its divider (WorkingCard's `place`). The
 * responsible person (whom the input sends to; otherwise the first member) leads: how long they have worked, their latest
 * words in two lines, their model, and their latest step on one line (RunSteps); a press opens the words whole. Then each
 * other person at work, what they were asked for and what they last said (LivePerson); each Task below with someone at
 * work in it or below it, one line each that opens it (childWork); those who are done in this turn, and the
 * way to all its work (LiveRest). Each working line ends with how full its agent's conversation is (ContextMeter).
 * It reads only each Run's latest activity, never the agent's output log, and
 * FeedAgents reads the subtree and shares exactly the rows drawn here with the name scope.
 */
function WorkingRow({ task, turn, asks, onFollow }: { task: TaskDetail; turn: TurnWorkProps | null; asks: readonly HistoryRow[]; onFollow: (id: string) => void }) {
  const { runs, work } = useContext(WorkingView)!;
  return runs.length || work.length ? <WorkingCard task={task} turn={turn} asks={asks} onFollow={onFollow} /> : null;
}

/**
 * In its turn (`place`), the card is the owner's row of the turn's work, going on now: on the owner's line, joined to what
 * handed it on, under the turn's divider, which says when it was asked; the way to the whole work is then its details.
 * At the top of History, before its turn is drawn, it says which words it is for.
 */
function WorkingCard({ task, turn, asks, onFollow, place }: { task: TaskDetail; turn: TurnWorkProps | null; asks: readonly HistoryRow[]; onFollow: (id: string) => void;
  place?: RailPlace }) {
  const { t } = useTranslation("reader");
  const { runs, work, unfolded, unfold } = useContext(WorkingView)!;
  const live = useLiveTurn(turn, runs, work);
  const hidden = unfolded ? 0 : work.length - 1;
  const [first, ...more] = work, [lead, ...others] = runs;
  // The turn's first words of yours, or else whatever asked for it.
  const said = [...asks].reverse().find(row => row.flow.from.party === "you") ?? asks.at(-1);
  const ask = said ? { at: said.report.at, words: taskStatement((said.report.note?.title ?? said.report.text).replace(/\s+/g, " ").trim(), said.report.taskId) || said.report.text } : null;
  // The Tasks past the first unfold under it as every History disclosure does (DisclosureBody), not at once.
  // The card stands between the edges the boxes of work below do, with their room inside. First in the column, it hides the rail over its mark.
  // In its turn it stands 14px under the divider's words (their pb-3.5) and keeps a row's room after it. Its mark is
  // the dot every row has (LIVE_DOT), in the colour of work going on as its line is: it stands on the row itself, 23px
  // down (the middle of the lead's head line), where its line starts (--dot, RailLine), so nothing that opens inside
  // the card moves it off the rail's line.
  return <li data-working-row data-motion-key="working" className={`relative pl-(--gutter) ${place ? `pb-3.5 ${place.apart ? APART : ""} ${TINT.live} ${RAIL_INK} [--dot:23px]` : "pb-3 first:before:absolute first:before:-top-4 first:before:-left-px first:before:h-9.5 first:before:w-px first:before:bg-lit"}`}>
    <div ref={live.box} data-turn-work={turn?.turnKey} onClickCapture={held} className="relative rounded-md bg-hover [--card-hover:color-mix(in_oklab,var(--ink)_6%,transparent)] [--gutter:--spacing(8)] narrow:[--gutter:--spacing(7)]">
    <LiveFlow live={live} ask={ask} inTurn={!!place} />
    {lead && <WorkingLead key={lead.id} run={lead} live={live} task={task} onFollow={onFollow} onRail={!!place} />}
    {others.map(run => <LivePerson key={run.id} run={run} live={live} words={run.activity?.note?.text ?? ""} {...personParts(run)}>
      <PersonDetail run={run} task={task} onFollow={onFollow} /></LivePerson>)}
    {first && <ul data-working-below={work.length} className={`m-0 list-none px-4 py-1.5 narrow:px-3 ${lead ? "border-t border-rule" : ""}`}>
      <li><ChildWorkLine item={first} mark={!lead} onRail={!!place} live={live} onFollow={onFollow} /></li>
      {more.length > 0 && <li><DisclosureBody open={unfolded}><ul className="m-0 list-none p-0">
        {more.map(item => <li key={item.id}><ChildWorkLine item={item} mark={false} live={live} onFollow={onFollow} /></li>)}
      </ul></DisclosureBody></li>}
      {more.length > 0 && <li><button type="button" data-working-more aria-expanded={unfolded} onClick={() => unfold(!unfolded)}
        className="flex min-h-7 items-center gap-1 text-xs text-soft hover:text-ink focus-visible:outline-2 focus-visible:outline-ink narrow:min-h-11">
        <span className="flex min-h-lh items-center gap-1"><span className="cap-box">{unfolded ? t("reportFeed.childWorking.fold") : t("reportFeed.childWorking.others", { count: hidden })}</span>
        <Icon name="down" className={`size-3 transition-transform duration-(--motion-base) ${unfolded ? "rotate-180" : ""}`} /></span></button></li>}
    </ul>}
    <LiveRest live={live} />
    </div>
    {place && <><RailLine {...place} />{LIVE_DOT}</>}
  </li>;
}

/** How a person at work is named in the card: which of the Task's people, their model, how long, and how full their conversation is. */
function personParts(run: ControlRunDTO) {
  return { name: <PersonName run={run} />, time: <PersonTime run={run} />,
    context: run.activity?.context ? <CapCentred className="h-4.5 text-xs"><ContextMeter context={run.activity.context} press={false} /></CapCentred> : null };
}
function PersonName({ run }: { run: ControlRunDTO }) {
  const { t } = useTranslation("reader");
  const member = useTaskPeople()?.placements.get(run.placementId)?.responsible === false;
  return <><span className="whitespace-nowrap font-semibold text-ink">{t(`reportFeed.row.party.${member ? "member" : "self"}`)}</span><AgentLabel data-working-model label={modelLabel(runAgentLabel(run), useContext(AgentNames))} mark={false} /></>;
}
function PersonTime({ run }: { run: ControlRunDTO }) { return <>{useDuration()(run.startedAt)}</>; }

/** A person's words whole and their steps, opened under their line. */
function PersonDetail({ run, task, onFollow }: { run: ControlRunDTO; task: TaskDetail; onFollow: (id: string) => void }) {
  const words = run.activity?.note?.text ?? "";
  return <><TookOver run={run} />{words && <div data-working-note dir="auto" className={NOTE}><MarkdownBody text={words} task={task} onFollow={onFollow} report variant="note" /></div>}
    <PersonSteps run={run} /></>;
}

/** The Run it took the request over from, when the one before stopped on a limit. */
function TookOver({ run }: { run: ControlRunDTO }) {
  const { t } = useTranslation("reader"), { t: ui } = useTranslation("ui");
  const people = useTaskPeople(), names = useContext(AgentNames);
  const before = people ? [...people.runsByTask.get(run.taskId) ?? []].find(each => each.supersededBy === run.id) : undefined;
  const cause = before?.availability?.cause ?? before?.errorCause?.cause;
  return before ? <span data-working-took-over className="mt-1 block text-xs text-soft narrow:mt-1.5">{t("reportFeed.working.tookOver", { agent: `${before.agent} ${modelLabel(runAgentLabel(before), names).short}`,
    reason: cause ? limitName(cause, ui) : t("reportFeed.row.carriedOn.limit") })}</span> : null;
}

/**
 * A person's work line (the moving mark and the latest step, or what it is at before any), and under it, pressed, every
 * step: the line then counts them. They are read then and not before, and come at once: they change every few seconds,
 * so they do not ride a disclosure's move. Whether there is a list is whether the Run has taken any step (tookSteps), as
 * everywhere its steps are offered; it is brought up to date whenever any of its steps starts or ends.
 */
function PersonSteps({ run }: { run: ControlRunDTO }) {
  const { t: ui } = useTranslation("ui"), { t: say } = useTranslation("people");
  const step = useActivityText();
  const worked = tookSteps(run.activity);
  // A person's steps open on their own work line, apart from the words: one press, one thing opened.
  const [listed, setListed] = useState(false);
  const reading = listed && worked;
  const full = useRunSteps(run.id, reading, run.activity?.stepEvents ?? 0);
  const count = stepCount(full), latest = run.activity?.steps?.at(-1);
  // Before it has run anything, the line says so in the words a Run's last sign of life has.
  const idle = step(run.activity) || ui("coordinatorCard.thinking");
  return <>{worked ? <button type="button" data-working-steps aria-expanded={listed} onClick={event => { keepPressedRow(event.currentTarget); setListed(!listed); }}
      className="group/steps mt-1 flex min-h-5 w-full min-w-0 cursor-pointer items-center gap-2 rounded-sm text-left text-xs focus-visible:outline-2 focus-visible:outline-ink narrow:relative narrow:z-1 narrow:-mt-1.5 narrow:-mb-3 narrow:min-h-11">
      <WorkLine step={latest} idle={idle} label={listed && count !== undefined ? say("now.step.count", { count }) : undefined} className="min-w-0 flex-1 group-hover/steps:text-ink" />
      <DisclosureChevron open={listed} /></button>
      : <WorkLine step={latest} idle={idle} className="mt-1 min-h-5 text-xs narrow:mt-1.5" />}
    {worked && <StepList steps={full} open={reading} className="mt-1" />}</>;
}

/**
 * The person who leads the card, as a History row: time worked, who it is, their words, and their work line under that.
 * The words open and close as every History disclosure does (LeadNote), and the ⌄ turns with them, there where there is
 * more to open: words cut short, or a member's part of the turn's work (the owner's is all of it, at the card's end).
 */
function WorkingLead({ run, live, task, onFollow, onRail }: { run: ControlRunDTO; live: LiveTurn; task: TaskDetail; onFollow: (id: string) => void; /** The card stands in its turn, on the rail. */ onRail: boolean }) {
  const { t } = useTranslation("reader"), { t: ui } = useTranslation("ui");
  const key = personKey(run.placementId), open = live.people.has(key);
  const duration = useDuration();
  const people = useTaskPeople();
  const model = modelLabel(runAgentLabel(run), useContext(AgentNames));
  const words = run.activity?.note?.text ?? "";
  const member = people?.placements.get(run.placementId)?.responsible === false;
  const toggle = (row: HTMLElement) => live.toggle(key, row);
  const part = live.now.get(run.id), flow = part ? live.flowOf(part) : null;
  const [more, setMore] = useState(false);
  const aim = partAim(part), asked = useRef<HTMLDivElement>(null);
  useFadeIn(asked, live.waiting);
  return <div data-live-person><div className="px-4 py-3 narrow:px-3"><div role="button" tabIndex={0} data-turn-seat={key} aria-expanded={open} data-working-here data-working-person={run.placementId}
    onClick={event => {
      // Let nested controls and text selection handle their own press.
      if (!(event.target as Element).closest("button, a") && window.getSelection()?.isCollapsed !== false) toggle(event.currentTarget);
    }}
    onKeyDown={event => { if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); toggle(event.currentTarget); } }}
    className="group/row flex min-w-0 cursor-pointer flex-col rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ink narrow:min-h-11">
    <div className="flex min-w-0 items-baseline gap-2 narrow:gap-1.5">
      <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5 narrow:gap-y-1">
        {/* The time is boxed to its capitals: the strut keeps its line whole where the rest wraps under it. */}
        <span className="inline-flex items-baseline text-sm before:content-['\200b']"><RailTime mark={onRail ? undefined : WORKING_MARK} live>
          <span className="text-sm font-semibold text-ink">{ui("state.doing")} · {duration(run.startedAt)}</span>
        </RailTime></span>
        <span className="inline-flex min-w-0 max-w-full items-baseline gap-1 text-xs text-soft">
          <span className="shrink-0 font-medium text-muted">{t(`reportFeed.row.party.${member ? "member" : "self"}`)}</span>
          <AgentLabel data-working-model label={model} mark={false} />
        </span>
      </div>
      {run.activity?.context && <CapCentred className="text-xs"><ContextMeter context={run.activity.context} press conversations={task.conversations ?? undefined} /></CapCentred>}
      {/* As wide as a child line's → keeps past its end (press-end: 16px less a sixth), so every meter ends on one edge. */}
      <CapCentred data-working-chevron className="w-[calc(--spacing(4)*20/24)] justify-end text-xs"><span className={open || more || flow ? "flex" : "invisible"}><DisclosureChevron open={open} /></span></CapCentred>
    </div>
    <TookOver run={run} />
    <div ref={asked}>{aim ? <span data-turn-aim className="mt-1 line-clamp-1 text-xs text-soft narrow:mt-1.5">{aim}</span>
      : !part && member && live.waiting && <span aria-hidden className="mt-1 flex h-lh items-center text-xs narrow:mt-1.5"><Bar className="h-3 w-2/5" /></span>}</div>
    {part && <LiveOutcome part={part} />}
    {words && <LeadNote open={open} words={words} task={task} onFollow={onFollow} cut={setMore} />}
    <PersonSteps run={run} />
  </div></div>
  {flow && <DisclosureBody release open={open} className="mr-0 overflow-clip pr-0 text-xs">{flow}</DisclosureBody>}</div>;
}

const NOTE = "min-w-0 text-sm text-ink [overflow-wrap:anywhere] [&>div]:text-inherit";

/**
 * The lead's words, one copy open or folded: folded, its DisclosureBody keeps their first whole lines shown (up to
 * two, as useLineClip draws them), and opening unfolds the rest under them on the same curve as every History
 * disclosure, so no line is drawn twice on the way. The "…" goes as it opens and comes back once it has folded.
 */
function LeadNote({ open, words, task, onFollow, cut }: { open: boolean; words: string; task: TaskDetail; onFollow: (id: string) => void; /** Told whether the words are more than the lines shown folded. */ cut: (more: boolean) => void }) {
  const [shut, setShut] = useState(!open);
  if (open && shut) setShut(false);
  const clip = useLineClip(!shut, words);
  useEffect(() => {
    if (open || shut) return;
    return onArrival(clip.current?.parentElement, () => setShut(true));
  }, [open, shut, clip]);
  // What stays shown folded: the words' first whole lines as they are drawn now, open or not, so a fold always ends
  // on the words it holds then.
  const [least, setLeast] = useState(0);
  useLayoutEffect(() => {
    const box = clip.current, content = box?.firstElementChild;
    if (!box || !content) return;
    const measure = () => { const lines = wholeLinesHeight(box); setLeast(lines); cut(content.getBoundingClientRect().height > lines + 1); };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(content);
    return () => observer?.disconnect();
  }, [clip, words, cut]);
  return <DisclosureBody open={open} least={least} className="mt-1 narrow:mt-1.5">
    <div ref={clip} data-working-note dir="auto" className={`${NOTE} ${shut ? "line-clamp-2" : "block"}`}>
      <MarkdownBody text={words} task={task} onFollow={onFollow} report variant="note" /></div>
  </DisclosureBody>;
}

/**
 * One child at work, in it or below it, read as this Task's own people are: how long, then which child and the model its
 * own people work on (none when only the work below it goes on: who that is is the child's to show), then what it is. The row it stands in already
 * says this is work going on: only its first line (the one with the mark, when this Task itself does not work) says so. A press
 * opens it in place, as every other row of the card does: the way to the Task, then its part of the turn's work.
 */
function ChildWorkLine({ item, mark, onRail, live, onFollow }: { item: ChildWork; mark: boolean; onRail?: boolean; live: LiveTurn; onFollow: (id: string) => void }) {
  const { t } = useTranslation("reader");
  const duration = useDuration();
  const run = item.runs[0]!, names = useContext(AgentNames);
  const model = item.own ? modelLabel(runAgentLabel(run), names) : null;
  const others = item.runs.length - 1;
  const seat = live.work?.seats.find(each => each.role === "child" && each.task === item.id), key = `@task:${item.id}`, open = live.people.has(key);
  return <div data-live-person data-child-work={item.id}><button type="button" data-turn-seat={key} aria-expanded={open} onClick={event => live.toggle(key, event.currentTarget)}
    className={`${RECORD_HEAD} group/row w-full items-baseline !py-1.5 focus-visible:outline-2 focus-visible:outline-ink`}>
    <RailTime mark={mark && !onRail ? WORKING_MARK : undefined} live>{duration(run.startedAt)}</RailTime>
    <span className="col-start-2 row-start-1 flex min-w-0 items-baseline gap-x-2 text-xs text-soft group-hover/row:text-ink">
    <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5">
      <span data-row-end="child" className="party-tag inline-flex items-baseline gap-1 font-medium">
        <PartyMark party="child" />
        <span>{t("reportFeed.row.party.child")}</span><span className="tabular-nums">{item.id}</span></span>
      {model && <AgentLabel data-child-work-model label={model} mark={false} />}{mark && <span>{t("reportFeed.row.working")}</span>}
      {others > 0 && <span data-child-work-others className="whitespace-nowrap">·&nbsp;{t("reportFeed.working.others", { count: others })}</span>}
      </span>
      {run.activity?.context && <CapCentred><ContextMeter context={run.activity.context} press={false} /></CapCentred>}</span>
    <span data-child-work-title className={`col-span-2 col-start-1 mt-1 narrow:mt-1.5 line-clamp-2 min-w-0 text-sm ${ROW_WORDS} [overflow-wrap:anywhere]`}>{item.title}</span>
    <span className="col-start-3 row-start-1 row-span-2 flex self-center"><DisclosureChevron open={open} /></span>
  </button>
  <DisclosureBody release open={open} className="-mx-4 mr-0 overflow-clip pr-0 text-xs narrow:-mx-3"><OpenTask task={item.id} onFollow={onFollow} />{seat && live.flow(seat.key, undefined, live.shut)}</DisclosureBody></div>;
}

/**
 * Context, the reader's page of the task itself: its context as its launches carry it, with a copy of that
 * same text. The entry under the title opens it (`ReaderEntries`); it has no time.
 */
export function ContextPage({ task, onFollow }: { task: TaskDetail; onFollow: (id: string) => void }) {
  return <div className="text-ink"><TaskAbout task={task} onFollow={onFollow} />
    <BodyCopy text={() => reportCopy(taskCopy(task), task.values.context)} /></div>;
}

/**
 * A row whose body says its first line (an instruction, an answer, a dialogue) hands that line over as it
 * opens and takes it back as it closes, one move either way: the head's words fold to nothing as the body unfolds, and
 * come back from nothing as it folds, on DisclosureBody's own curve. The words stay drawn while they fold, so
 * the line is never gone from the row: the body's own copy stands under who it was between, and its unfolding reaches
 * it only after them. Taken away at once, the line left an empty band for that time and then came back lower, which
 * read as the words blinking. The row only grows as it opens and only shrinks as it closes: the line and the
 * body move on the same curve, and the body is taller than the line.
 * `still`: the change is no move of the row (its first measure came, RecordRow), and is taken at once.
 * Returns `leaving`: the words are still drawn, folding, though the body already says them.
 */
function useHandOver(handed: boolean, words: RefObject<HTMLElement | null>, still = false) {
  const [was, setWas] = useState(handed), [leaving, setLeaving] = useState(false);
  // Known before committing, so the words are never unmounted for the commit that opens the body.
  if (was !== handed) { setWas(handed); setLeaving(handed && !still && !reducedMotion()); }
  const moving = useRef<Animation | null>(null), shown = useRef(handed);
  useLayoutEffect(() => {
    const line = words.current;
    if (shown.current === handed) return;
    shown.current = handed;
    if (still) return;
    // Turned back on the way, the line goes on from where it is drawn; else from all of it (folding) or nothing.
    const from = moving.current && line ? { height: `${line.offsetHeight}px`, marginTop: getComputedStyle(line).marginTop } : null;
    moving.current = null;
    if (!line) return;
    // Every move the line still holds goes, a fold that finished but kept its end too: it is measured as it stands.
    for (const each of line.getAnimations()) each.cancel();
    if (reducedMotion()) return;
    const full = line.offsetHeight, drawn = { height: `${full}px`, marginTop: getComputedStyle(line).marginTop }, gone = { height: "0px", marginTop: "0px" };
    // Turned back, the line takes only the share of its step it has to go.
    const at = from ? Number.parseFloat(from.height) : 0, share = from && full > 0 ? Math.min(1, (handed ? at : full - at) / full) : 1;
    const move = line.animate(handed ? [from ?? drawn, gone] : [from ?? gone, drawn],
      { duration: duration("base") * share, easing: easing("unfold"), fill: handed ? "forwards" : "none" });
    move.onfinish = () => { moving.current = null; if (handed) setLeaving(false); };
    moving.current = move;
  }, [handed, words]);
  return leaving;
}

/**
 * A copy that closes what it copies at the right, on a line of its own: Context's, and the words sent under a note.
 * Its icon ends on the column's right edge (press-end); the disclosure's clip reaches past that edge.
 */
function BodyCopy({ text }: { text: () => string }) {
  const { t } = useTranslation("reader");
  // 4px round it, so its focus ring is not cut by the disclosure's clip.
  return <div className="flex items-center justify-end py-1 pl-1">
    <CopyButton clip={() => textClip(text())} label={t("reportFeed.copy")} className="press-end press-reach min-h-7 w-(--edge-press) narrow:min-h-11 narrow:w-(--edge-press) [--edge-press:--spacing(7)] [--edge-icon:--spacing(3.5)]" /></div>;
}

/**
 * An open row's copy, on its head's first line just left of its ⌃, centred on the line as the rail's mark is (--dot):
 * it takes no line of its own, so the body ends with its last words and what hangs under it follows them. It is drawn
 * while the row is open, on a phone as on a computer, and comes right after the head in the order of the keys.
 */
function HeadCopy({ text }: { text: () => string }) {
  const { t } = useTranslation("reader");
  return <CopyButton clip={() => textClip(text())} label={t("reportFeed.copy")}
    className="absolute top-(--dot) right-5.5 size-7 min-h-7 -translate-y-1/2 narrow:right-3.5 narrow:size-11 narrow:min-h-11" />;
}

/** The working row's mark: someone's Run is going, so it pulses (RailTime's `live`). */
const WORKING_MARK = { kind: "start", tone: "working" } as const satisfies NonNullable<ReportEvent["mark"]>;
/** The same on the rail, where the card stands in its turn: the dot every row has, in the colour of work going on, pulsing, on the row's own line (--dot). */
const LIVE_DOT = <TimelineMark kind="said" tone="working" live className={`${ON_RAIL} top-(--dot) z-1 -translate-y-1/2 bg-transparent ring-0 text-(--tint)`} />;

/**
 * Every row's time and the mark it puts on the column's rail, so each mark stands the same way beside its time.
 * A record centres the time on its single-line head; a working row aligns it with its first line. The time's box is
 * trimmed to its capitals over its baseline, so the mark centres on the figures as drawn, whatever size the text is
 * set to, as the list's marks centre on a row's id (RowLines). A browser without text-box centres it on the time's
 * whole line, a pixel or so lower. The mark stands beside the time, not in it, so the time holds only its own text.
 * `live`: the row is work going on now (the working row), and its mark pulses (TimelineMark). `tinted`: its plain dot takes the colour of who
 * said it (its row's `--tint`), as its line does, and stands on that line with nothing cut out around it; a mark that says a state keeps that state's colour. The time is said in the
 * row's one quiet colour, as what it is and who it was between, under its words.
 */
function RailTime({ mark, live, tinted, children }: { mark?: ReportEvent["mark"]; live?: boolean; tinted?: boolean; children: ReactNode }) {
  return <span data-rail-time className="relative min-w-[4.6ch] flex-none text-xs whitespace-nowrap tabular-nums text-soft group-hover/row:text-ink group-data-lit/row:text-ink cap-box">
    {/* A quiet mark darkens with its row's words; one that says what you act on keeps its colour. */}
    {mark && <TimelineMark kind={mark.kind} tone={mark.tone} live={live} className={`${ON_RAIL} z-1 -ml-(--gutter) top-1/2 -translate-y-1/2 ${tinted && mark.kind === "said" ? "bg-transparent ring-0" : ""} ${tinted && mark.kind === "said" && (mark.tone === "quiet" || mark.tone === "working") ? "text-(--tint)" : mark.tone === "quiet" ? "group-hover/row:text-ink group-data-lit/row:text-ink" : ""}`} />}
    {children}</span>;
}

/** A row's head: 10px above its words, and every part on the first line's baseline, so ⌄ (an icon sits on the
 * baseline) and the time line up with a title of any length. Below it, 10px to the divider when closed, and 12px to
 * its own body when open: wider than the title's own and the body's line gaps, so the title stands apart from
 * its body whether it takes one line or wraps (a thumbnail's -6px keeps a one-line row its height). A narrow screen
 * keeps the 44px a finger needs inside the head itself, which a one-line title with its 12px below already nearly
 * fills, so its body sits as far from it as under a wrapped title. */
const ROW_HEAD = "flex min-w-0 items-baseline gap-2 pt-2.5";
const headEnd = (open: boolean, least: string) => open ? "pb-3 narrow:min-h-11" : `pb-2.5 ${least}`;


/**
 * A History with no record yet, of a task no AI owns, says it has not started and what starts it (before-work), in place
 * of a blank column.
 */
function EmptyHistoryNote({ task, owned }: { task: TaskDetail; owned: boolean }) {
  const { t } = useTranslation("reader");
  const { runs, work } = useContext(WorkingView)!;
  if (beforeWork(task, owned) !== "unassigned" || runs.length || work.length) return null;
  return <Message data-empty-history="unassigned" tone="empty" icon="history" live
    title={t("reportFeed.empty.unassigned.title")} description={t("reportFeed.empty.unassigned.next")} />;
}

/**
 * A task not started whose AI owner is placed shows that owner at work, as the working row shows a Run at work, from
 * the time it was placed: until its Run starts (no request yet, or one waiting for its turn) and the working row takes over.
 * Work going on below is the working row's to say; a task waiting for others to finish first says so in its own row.
 */
function AssignedRow({ task }: { task: TaskDetail }) {
  const { t } = useTranslation("reader");
  const { runs, work } = useContext(WorkingView)!;
  const people = useTaskPeople();
  const names = useContext(AgentNames);
  const duration = useDuration();
  const owner = people ? crewOf(task.id, people).responsible : null;
  if (!people || !owner || runs.length || work.length || beforeWork(task, true) !== "assigned") return null;
  // Before its first Run the owner has no effort yet: it is named alone, not "not started" beside "at work".
  const model = modelLabel(people.runsByPlacement.get(owner.id)?.length ? placementAgentLabel(owner, people) : owner.profileKey, names);
  return <li data-assigned-row data-motion-key="working" className="relative pl-(--gutter)"><div className="border-b border-rule py-1">
    <div className={`${RECORD_HEAD} items-baseline !py-1.5`}>
      <RailTime mark={WORKING_MARK} live>{duration(owner.startedAt)}</RailTime>
      <span className="col-start-2 row-start-1 flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-xs text-soft">
        <span className="font-medium">{t("reportFeed.row.party.self")}</span>
        <AgentLabel label={model} mark={false} /><span>{t("reportFeed.row.working")}</span></span>
    </div>
  </div></li>;
}

/** A single entry point into the existing navigation/acquisition effect. Server membership owns question state: this Task's own questions to you. */
function QuestionsBar({ task }: { task: TaskDetail }) {
  const { t } = useTranslation('reader');
  const clock = useFeedClock();
  const label = useFeedClock(true);
  const asked = [...task.userQuestions ?? []].sort((a, b) => b.askedAt.localeCompare(a.askedAt));
  const [open, setOpen] = useState(false);
  // It comes and goes as the questions do, its height moving as every disclosure's does, so the turns under it glide:
  // going, it folds with the last questions it said still in it.
  const said = useRef(asked);
  if (asked.length) said.current = asked;
  const questions = said.current;
  if (!questions.length) return <DisclosureBody open={false}>{null}</DisclosureBody>;
  const go = (question: (typeof questions)[number]) => useTimeView.getState().pick(task.id, logKey(question.taskId, question.id));
  const one = questions.length === 1 ? questions[0]! : null;
  // Its words start where the turns' do, and its rule runs the width the figures' line above it does.
  return <DisclosureBody open={asked.length > 0}><div data-questions-bar={asked.length > 0 || undefined} className="border-b border-rule pl-6">
    <button type="button" aria-expanded={one ? undefined : open} onClick={() => one ? go(one) : setOpen(!open)}
      aria-label={one ? t('reportFeed.goQuestion', { title: one.title }) : t('reportFeed.listQuestions', { count: questions.length })}
      className={`${ROW_HEAD} ${headEnd(false, 'min-h-11')} w-full items-center text-left text-sm`}>
      <Icon name="question" className="size-4 flex-none text-turn" />
      <span className="min-w-0 flex-1 font-semibold text-turn">{t('reportFeed.questions', { count: questions.length })}</span>
      {one ? <span className="flex-none text-xs font-medium text-turn">{t('reportFeed.goAnswer')}</span> : <DisclosureChevron open={open} />}
    </button>
    {!one && <DisclosureBody open={open}><ol className="m-0 list-none border-l border-rule p-0 pl-3">
      {questions.map(question => <li key={question.id} className="border-t border-rule">
        <button type="button" onClick={() => go(question)} aria-label={t('reportFeed.goQuestionAt', { at: clock(question.askedAt), title: question.title })}
          className="flex min-h-11 w-full items-baseline gap-2 py-2 text-left text-sm">
          <span className="flex-none text-xs tabular-nums text-muted">{label(question.askedAt)}</span>
          <span className="min-w-0 flex-1 line-clamp-2 text-ink">{question.title}</span>
          <span className="flex-none text-xs font-medium text-turn">{t('reportFeed.goAnswer')}</span></button></li>)}
    </ol></DisclosureBody>}
  </div></DisclosureBody>;
}

/** The turns by the reader's calendar day, newest first: a turn stands under the day it started, however long it goes on. */
const feedDays = (turns: FeedTurn[]) => calendarDays(turns, turn => turn.at);

/**
 * A day's divider: it heads the day's rows and stays at the top while they pass under it, until the next day's pushes it
 * out (it is sticky inside its own day). Stuck, it only changes how it is drawn (styles.css, by scroll-state), so
 * scrolling moves no layout and runs no script. The list's motion places it by its day (`data-motion-sticky`).
 * Today's rows open the timeline with no divider: one is drawn only where a day has turned, over yesterday's and older.
 */
const DayHead = memo(function DayHead({ at, motionKey }: { at: number; motionKey: string }) {
  const { t, i18n } = useTranslation("people");
  const today = useContext(Today);
  if (sameCalendarDay(at, today)) return null;
  const { name, date } = dayHeading(at, today, t, i18n.language);
  return <h3 data-day-head data-motion-key={motionKey} data-motion-sticky className="day-head m-0">
    <span data-day-words className="day-words flex items-center gap-1.5 text-xs tabular-nums">{name && <><span className="font-semibold text-ink">{name}</span>{" "}</>}
      <span className={name ? "text-muted" : "font-semibold text-ink"}>{date}</span></span></h3>;
});

/**
 * The people as History's rows name them (end-agent): the placements and each Run's agent and times. The same object
 * while those say the same, so a Run's activity or another Task's change does not lay the rows out again.
 */
function useAgentFacts(people: PeopleIndex): Pick<PeopleIndex, "placements" | "runsByPlacement"> {
  const held = useRef<{ key: string; facts: Pick<PeopleIndex, "placements" | "runsByPlacement"> } | null>(null);
  const parts: string[] = [];
  for (const placement of people.placements.values())
    parts.push(`${placement.id} ${placement.taskId} ${placement.profileKey} ${placement.responsible} ${placement.startedAt} ${placement.endedAt}`);
  for (const runs of people.runsByPlacement.values()) for (const run of runs)
    parts.push(`${run.id} ${run.placementId} ${run.agent} ${run.modelId ?? ""} ${run.effort ?? ""} ${run.createdAt} ${run.startedAt}`);
  const key = parts.join("\n");
  if (held.current?.key !== key) held.current = { key, facts: { placements: people.placements, runsByPlacement: people.runsByPlacement } };
  return held.current.facts;
}
