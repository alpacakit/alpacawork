import { countPageOpened } from '@/features/telemetry/count';
import { isDatedRead } from '@/data/read-model';
import type { ReadAssessment } from '@/data/read-model';
import { rowTask } from '@/data/map';
import { type Busy } from "@alpacawork/contract";
import { useTimelineAxis } from "@/data/timeline-axis";
import { useLaneReads, useTimelineLanes } from "@/data/timeline-lanes";
import { createContext, Fragment, memo, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type Dispatch, type SetStateAction, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { TodayMarks } from "@/features/analysis/TodayMarks";
import { AutomationAttentionRows, useHomeAttention } from "@/features/automations/AttentionRows";
import { useTranslation } from "react-i18next";
import { useInfiniteQuery, type InfiniteData } from "@tanstack/react-query";
import { isFinished } from "@alpacawork/contract/branch";
import { HOME_SECTIONS, homeRowAt, userTurn } from "@alpacawork/contract";
import { turnKind } from "@/features/guide/guide-definition";
import type { TaskProjectedPageDTO, TaskPageRowDTO, TaskTimelineLaneDTO } from "@alpacawork/contract/control";
import { StateIcon } from "@/components/ui/state-label";
import { TaskId } from "@/components/ui/task-id";
import { Icon } from "@/components/ui/icon";
import { TextMark } from "@/components/ui/text-mark";
import { NativeSelect } from "@/components/ui/native-select";
import { TONE, useTaskLook } from "@/components/ui/tone";
import { SentArc } from "./SentArc";
import { useClosedCounts, useListPlace, useHomeList, usePeople, useIsTaskRead, useReadState, useTaskIndex, useWorkspaceInfo } from "@/data/queries";
import { resources } from "@/data/resources";
import { usePageSentinel } from "@/data/page-sentinel";
import type { Task, WorkspaceInfo } from "@/data/types";
import type { BelowRun, TaskHistory } from "@/domain/time-history";
import { belowOf, chronologyKey, newTimeProjectionHeld, projectTimePeople, timeHistories, timeHistoryBases, type HeldBase, type HeldHistory } from "./time-people";
import { pageRow } from "@/data/read-model";
import { childProgress, childrenOf, descendants, pathTo, type TaskIndex } from "@/domain/tasks";
import { useTitleKeys } from "@/features/forms/title-keys";
import { finishWordsFor, useFinishWords } from "@/features/people/labels";
import { TaskRowLines } from "./RowLines";
import { HEAD_PRESS, SECTION_MARK, SectionHead } from "./SectionHead";
import { RowProjectTile } from "./RowProjectTile";
import { RowEnd, RowTime, RowTimeRoom } from "./RowStatus";
import { MadeByMark } from "./MadeByMark";
import { capitalized, dayAge, dayClock, dayHeading } from "@/domain/day-clock";
import type { FinishWords } from "@/domain/finish-words";
import { saysRuns } from "@/domain/row-status";
import { advanceNow, useNow, useToday } from "@/state/clock";
import { useTimeView } from "@/state/time-view";
import { useNarrow, useViewStore } from "@/state/view-store";
import { ListScroll } from "@/features/shell/ListScroll";
import { BarRoom } from "@/features/chrome/Bar";
import { cn } from "@/lib/utils";
import { DEFAULT_TIMELINE_VIEW_MS, listColumns, SPEED_LANE } from "@/state/screen-settings";
import { useListWidth } from "@/lib/use-list-width";
import { atOf, EDGE_HALO, EdgeGround, EdgeLayer, buildAxis, futureBandWidth, futureWords, type FutureWords, Ground, StripGround, Lane, laneMarks, lineOf, lineReports, pastWidth, ProbeRule, ROW_GROUND, shownScaleMs, stretchReport, stripAxis, stripKeys, TimeClock, clockHeight, textScale, rowTurn, TurnEdge, wordsW, type RowTurn, useStrip, useStripProbe, showZoom, StripPress, xOf, type Level, type MarkAt, type Piece, type Scale } from "./time-line";
import { drawnTaskIds, useListNavigationSource } from "./list-navigation";
import { ShelvedRow } from "./ShelvedRow";
import { PageReadFailure, type PageRead, type ReadView } from "./PageReadFailure";
import { Welcome } from "./Welcome";
import { scrollMotion, useListMotion, useTint } from "@/lib/motion";
import { sameDrawingSource, type DrawingSource } from "@/lib/drawing";
import { useWorkspaceSelector } from "@/data/workspace-store";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useConnection } from "@/data/connection";
import { PullMark, usePullToRefresh } from "./pull-refresh";
import { ReadFailure, ReadNote } from "@/components/ui/loadable";
import { useDeviceValue } from "@/lib/device-storage";
import { HeadingAgents, HeadingSpeedUnit, HeadingTokenSpeed, RowTokenSpeed, SpeedLane } from "./token-speed";
import { foldOf, foldsOpen, isOpen, OLD_DAYS, SECTION_START, sectionDays, sectionFold, storedWith, type Day, type Fold, type SectionDays } from "./section-fold";
import { useOfflineShown } from "@/data/reach";
import { useListEntrance } from "./list-entrance";
import { ROW_CONTROLS } from "./row-press";


/** The flat home list and its time strips. */
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const SHORT_PERIODS = [DEFAULT_TIMELINE_VIEW_MS, 30 * MINUTE] as const;
const PERIODS = [HOUR, 6 * HOUR, DAY, 7 * DAY] as const;
const MOBILE_PERIOD_W = 72;

function periodText(ms: number, locale: string): string {
  const format = (value: number, unit: Intl.NumberFormatOptions["unit"]) =>
    new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "short", maximumFractionDigits: value < 10 ? 1 : 0 }).format(value);
  if (ms === 7 * DAY) return format(1, "week");
  if (ms === HOUR) return format(1, "hour");
  if (ms < 2 * HOUR) return format(Math.round(ms / MINUTE), "minute");
  if (ms < 2 * DAY) return format(Math.round(ms / HOUR * (ms < 10 * HOUR ? 10 : 1)) / (ms < 10 * HOUR ? 10 : 1), "hour");
  return format(Math.round(ms / DAY * 10) / 10, "day");
}

/** The selected zoom remains visible even when the folded axis fits on screen. */
function Period({ chosen, previewScale, fullScale, onScale, onShowAll }: {
  chosen: number | "all"; previewScale: number | null; fullScale: number; onScale: (ms: number) => void; onShowAll: () => void;
}) {
  const { t, i18n } = useTranslation("tree");
  const periods: number[] = [...SHORT_PERIODS, ...PERIODS.filter((ms) => ms === chosen || ms < fullScale * 0.98)];
  const custom = typeof chosen === "number" && !periods.includes(chosen) ? chosen : null;
  if (custom !== null) periods.push(custom);
  periods.sort((a, b) => a - b);
  return <span data-time-period className="relative ml-auto flex h-full flex-none items-center bg-bg narrow:absolute narrow:top-full narrow:left-0 narrow:z-20 narrow:ml-0 narrow:h-11 narrow:border-r narrow:border-rule"
    // As wide as its longest period at the reader's text size.
    style={{ width: MOBILE_PERIOD_W * textScale() }}>
    <NativeSelect data-span name="period" value={String(chosen)} aria-label={t("timeView.scaleLabel")} title={t("timeView.scaleLabel")}
      onChange={(event) => event.target.value === "all" ? onShowAll() : onScale(Number(event.target.value))}
      className="h-full min-h-6 w-full appearance-none border-0 bg-bg py-0 ps-1.5 pe-5 text-xs text-ink [text-align-last:right] narrow:[text-align-last:auto] hover:bg-hover focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-[-2px] focus-visible:outline-ink narrow:min-h-11">
      {periods.map((ms) => <option key={ms} value={ms} disabled={ms === custom}>
        {periodText(ms === custom && previewScale ? previewScale : ms, i18n.language)}</option>)}
      <option value="all">{t("timeView.scaleAll")}</option>
    </NativeSelect>
    <Icon name="down" aria-hidden="true" className="pointer-events-none absolute end-1 size-3 text-muted" />
  </span>;
}
/** In progress, Needs attention, Awaiting review, Waiting, Not started, On hold and Done: the home list's sections, in the order they are drawn. */
type HomeSection = (typeof HOME_SECTIONS)[number];
type HomeRow = WorkspaceInfo["home"][number];
/**
 * `lifted`: a task shown on its own row away from its parent; its row starts with the way up to it. `row`: the home
 * list's row it is drawn for (the request it is listed under, its summary); null on a row of Done's pages the home list does not hold.
 */
type Node = { task: Task; path: string[]; lifted: boolean; row: HomeRow | null;
  /** The day its heading says (its start), so the row's times say the clock alone on it; null under no such heading. */
  day: number | null;
  /** A row as its page holds it (a list kept as of an earlier time, or a row the index does not hold yet): drawn, but no fact of the workspace's and never read. */
  dated?: boolean };
type ListColumns = {
  narrow: boolean; labelWidth: number;
  /** The speed column's width at the title column's end, within `lead`; 0 when there is none. Only In progress rows
   *  and their heading draw it: every other row's title runs on over its width. */
  lane: number;
  /** The strips are always beside the rows on a wide sheet; on a narrow one only when asked for (Time). */
  strips: boolean;
};
type Shared = ListColumns & { drawing: DrawingSource; index: TaskIndex };

/** A day as drawn, its rows' nodes. */
type Part = { day: Day<Listed>; nodes: Node[] };
/** A section's fold of the days before as drawn: closed, it has no parts. */
type Earlier = NonNullable<SectionDays<Listed>["earlier"]> & { open: boolean; parts: Part[] };
/** `open` and `hidden` as sectionFold says. `count` is the server's. `nodes`: its rows right under its heading, of a section
 *  not divided by day; `days` and `earlier`: those of an open one that is (sectionDays). */
type Section = { section: HomeSection; count: number; open: boolean; hidden: number | null; nodes: Node[]; days: Part[]; earlier: Earlier | null; workingTops: Task[] | null };
type Listed = { task: Task; row: HomeRow | null; dated?: boolean };
const partNodes = (section: Section) =>
  [...section.nodes, ...[...section.days, ...section.earlier?.parts ?? []].flatMap((part) => part.nodes)];
/** The least the time strip is drawn at: under it, a list too narrow for its titles cuts them instead. */
const LEAST_STRIP = 120;
/** A wide row's height, its strip's too: a 14px title with room above and below. */
const WIDE_ROW = 32;
const NO_SECTIONS: ReadonlySet<HomeSection> = new Set();
const NO_FOLDS: ReadonlySet<string> = new Set();
const without = <T,>(set: ReadonlySet<T>, item: T): ReadonlySet<T> => { const next = new Set(set); next.delete(item); return next; };
const rowIsVisible = (id: string, rows: ReadonlySet<string> | null) => rows?.has(id) ?? true;
const sameVisibleRows = (a: ReadonlySet<string> | null, b: ReadonlySet<string>) => {
  if (a === null || a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
};
/** A fetched window is retained through small axis shifts; zooming far enough asks for detail. */
export function timelineWindow(old: { from: number; to: number } | null, seen: { from: number; to: number }) {
  const step = 5 * 60_000;
  if (old && seen.from >= old.from && seen.to <= old.to && seen.to - seen.from >= (old.to - old.from) * 0.6) return old;
  const next = { from: Math.floor(seen.from / step) * step - step,
    to: Math.ceil(seen.to / step) * step + step };
  return old?.from === next.from && old.to === next.to ? old : next;
}
type RowTime = { scale: Scale; pieces: Piece[]; now: number };
type Seen = { from: number; to: number };
const ColumnsContext = createContext<ListColumns | null>(null);
const RowTimeContext = createContext<RowTime | null>(null);
const RowHistoriesContext = createContext<ReadonlyMap<string, TaskHistory | null> | null>(null);
const StripWidthContext = createContext(0);
const StripEdgesContext = createContext<{ seen: Seen | null; show: (from: number, to: number) => void } | null>(null);

/** The list with its time strips. */
/** `entering`: drawn in place of the analysis just now, so its lines come in (useListEntrance). */
export const TimeTree = memo(function TimeTree({ entering = false }: { entering?: boolean }) {
  const root = useWorkspaceInfo(info => info.root);
  const project = useViewStore((state) => state.project);
  // Each list has its own reading position and holds only its own chronology.
  return <TimeTreeList key={JSON.stringify([root, project])} entering={entering} project={project} />;
});

function TimeTreeList({ entering, project }: { entering: boolean; project: string | null }) {
  const index = useTaskIndex();
  const drawing = useWorkspaceSelector(data => data.drawing);
  const root = useWorkspaceInfo(info => info.root);
  const today = new Date(useToday()).setHours(23, 59, 59, 999);
  // The home list as the server projects it for the project in view: its rows by section and each section's count.
  const home = useHomeList();
  // The page's opening time ends where its list first shows rows.
  useEffect(() => { if (home.rows.length) countPageOpened(); }, [home.rows.length]);
  // Whether each section, and its fold of the days before, is open is kept on this device; one opened for the task in the detail, and
  // a section whose rows past its first few are shown, are so for this visit only.
  const stored = useDeviceValue(foldsOpen);
  const [opened, setOpened] = useState<ReadonlySet<string>>(NO_FOLDS);
  const [more, setMore] = useState<ReadonlySet<HomeSection>>(NO_SECTIONS);
  const fold = { stored, opened, more };
  const doneOpen = isOpen(foldOf("done"), fold);
  // Done: the finished rows of the project in view (its nested projects' included), as the index pages and counts them.
  const closedCounts = useClosedCounts();
  // A scope holding no Task at all (one asked by an agent included) says how work starts in the list's place
  // (useListPlace).
  const place = useListPlace(), welcome = place === "welcome";
  const finishedOptions = resources.finished(root, null, project);
  const finished = useInfiniteQuery({ ...finishedOptions, enabled: doneOpen });
  const finishedRead = useReadState(finishedOptions.queryKey);
  const finishedRows = usePageTasks(finished.data, finishedRead.assessment), finishedDated = isDatedRead(finishedRead.assessment);
  const finishedPageIds = useMemo(() => {
    const ids = new Set<string>();
    if (finished.data) for (const page of finished.data.pages) for (const row of page.rows) ids.add(row.id);
    return ids;
  }, [finished.data]);
  const finishedSentinel = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  usePageSentinel(finishedSentinel, finished, box);
  // Rows outside the vertical viewport keep their space, but have no time drawing to recompute
  // for each zoom. Keep one small screen margin so ordinary scrolling reveals a finished strip.
  const [visibleRows, setVisibleRows] = useState<ReadonlySet<string> | null>(() => typeof IntersectionObserver === "undefined" ? null : new Set());
  // Automations whose run failed wait for a look among the tasks that do (one row each, ahead of them).
  const attention = useHomeAttention();
  const { tree, sections, listed, daysBySection, lanes } = useMemo(() => {
    // Each Task the home list lists has its own row, in its section, in the order the server lists them.
    const listed: Record<HomeSection, Listed[]> = { doing: [], error: [], review: [], awaited: [], held: [], todo: [], done: [] };
    for (const row of home.rows) {
      const task = index.byId.get(row.taskId);
      if (task) listed[row.section].push({ task, row });
    }
    // The home list's rows are of work not finished: Done lists what its loaded pages list, in their order.
    // A list kept as of an earlier time draws its own rows; a row the workspace holds is drawn as it holds it, and one it
    // does not hold yet (a page is current a render before the index holds its rows) as its page does, so none blinks.
    for (const id of finishedPageIds) {
      const held = finishedDated ? undefined : index.byId.get(id), own = finishedRows?.get(id);
      if (held) listed.done.push({ task: held, row: null });
      else if (own) listed.done.push({ task: own, row: null, dated: true });
    }
    const daysBySection = new Map(HOME_SECTIONS.map((section) => [section, sectionDays(section, listed[section],
      ({ task }) => homeRowAt(section, task.ball, task.movedAt), today)]));
    // A section is drawn while it holds something, its heading included: Done holds its finished Tasks and the
    // shelved ones at its end. One divided by day is drawn over a list holding any, so that nothing waits on you is said.
    const holds = { ...home.counts, error: home.counts.error + attention, done: closedCounts.finished + closedCounts.shelved };
    const nodeOf = ({ task, row, dated }: Listed, day: number | null): Node => {
      const up = !!task.parent && !dated;
      const path: string[] = [];
      if (up) {
        const lineage = pathTo(task.id, index);
        for (let at = 0; at < lineage.length - 1; at++) path.push(lineage[at]!.id);
      }
      return { task, path, lifted: up, row, day, dated };
    };
    const sections: Section[] = HOME_SECTIONS.filter((section) => !welcome && (holds[section] > 0 || place === "list" && SECTION_START[section].days)).map((section) => {
      const all = listed[section];
      const { open, shown, hidden } = sectionFold(section, all.length, { stored, opened, more });
      const split = open ? daysBySection.get(section) : null;
      const nodes = split ? [] : all.slice(0, shown).map((row) => nodeOf(row, null));
      const partOf = (day: Day<Listed>): Part => ({ day, nodes: day.rows.map((row) => nodeOf(row, day.at)) });
      const before = split?.earlier, beforeOpen = !!before && isOpen(before.fold, { stored, opened });
      const earlier = before ? { ...before, open: beforeOpen, parts: beforeOpen ? before.days.map(partOf) : [] } : null;
      const workingTops = section === "doing" ? sectionTops(all, index) : null;
      return { section, count: section === "done" ? closedCounts.finished : holds[section], open, hidden, nodes, days: (split?.days ?? []).map(partOf), earlier, workingTops };
    });
    // What the strips' time is laid out for: the rows drawn, and those of an open section's days folded away, so that
    // opening or closing the days before moves rows up and down, not the time beside them.
    const lanes = sections.flatMap(({ nodes, days, earlier }) =>
      [...nodes, ...[...days.map(({ day }) => day), ...earlier?.days ?? []].flatMap(({ rows }) => rows)].map(({ task }) => task.id)).join();
    return { tree: { nodes: sections.flatMap(partNodes) }, sections, listed, daysBySection, lanes };
  }, [place, welcome, index, home, stored, opened, more, closedCounts, finishedPageIds, finishedRows, finishedDated, today, attention]);
  const navigation = useMemo(() => ({ ids: drawnTaskIds(tree), open: openDetail }), [tree]);
  useListNavigationSource(navigation);
  // Only a change to the drawn rows/section furniture can rearrange this fixed-height list. Selecting a row
  // changes its ring, not its place; do not remeasure every row or restart its visibility observer for that.
  const rowLayout = useMemo(() => JSON.stringify(sections.map(({ section, nodes, days, earlier, hidden, open }) => {
    const parts = (each: Part[]) => each.map(({ day, nodes }) => [day.key, nodes.map(({ task }) => task.id)]);
    return [section, nodes.map(({ task }) => task.id), parts(days), earlier && parts(earlier.parts), hidden !== null, open];
  })), [sections]);
  useLayoutEffect(() => {
    const root = box.current;
    if (!root || typeof IntersectionObserver === "undefined") return;
    const visible = new Set<string>();
    const bounds = root.getBoundingClientRect();
    const rows = root.querySelectorAll<HTMLElement>("li[data-row]");
    for (const row of rows) {
      const position = row.getBoundingClientRect();
      if (position.bottom > bounds.top - 300 && position.top < bounds.bottom + 300 && row.dataset.row)
        visible.add(row.dataset.row);
    }
    setVisibleRows(was => sameVisibleRows(was, visible) ? was : new Set(visible));
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.row;
        if (!id) continue;
        if (entry.isIntersecting) visible.add(id);
        else visible.delete(id);
      }
      setVisibleRows(was => sameVisibleRows(was, visible) ? was : new Set(visible));
    }, { root, rootMargin: "300px 0px" });
    rows.forEach((row) => observer.observe(row));
    return () => observer.disconnect();
  }, [rowLayout]);
  // The rows that just left the list because their task finished (a completion). The list's time re-lays out as such a
  // row goes and moves under it, so that row's picture is drawn in the list and held where it was seen; a row that leaves
  // for another reason (a fold) keeps the state it had and is drawn as before. This runs before the motion below.
  const drawnRows = useRef<Set<string>>(new Set()), rowStates = useRef(new Map<string, string>()), finishedLeaving = useRef<Set<string>>(new Set());
  const finishedBefore = useRef(closedCounts.finished);
  useLayoutEffect(() => {
    const drawn = new Set(drawnTaskIds(tree));
    // A row the home list still lists has only been folded away. One it no longer lists left the list's data; it is a
    // completion only if its task has finished now, or a task finished in this change (a move leaves it unfinished).
    const listed = new Set(home.rows.map(row => row.taskId));
    const completed = closedCounts.finished > finishedBefore.current;
    const leaving = new Set<string>();
    for (const id of drawnRows.current) {
      if (drawn.has(id) || listed.has(id)) continue;
      const before = rowStates.current.get(id), now = index.byId.get(id)?.state;
      if (!before || isFinished(before)) continue;
      if (completed || now && isFinished(now)) leaving.add(id);
    }
    finishedBefore.current = closedCounts.finished;
    finishedLeaving.current = leaving;
    drawnRows.current = drawn;
    const states = new Map(rowStates.current);
    for (const id of drawn) { const state = index.byId.get(id)?.state; if (state) states.set(id, state); }
    rowStates.current = states;
  });
  // A task added, moving to another section or leaving one: the rows glide to their new places.
  // Measure row rearrangements within their sheet: pulling moves that whole sheet, not its rows.
  useListMotion(sheetRef, [rowLayout], undefined, undefined, { within: box, justFinished: id => finishedLeaving.current.has(id) });
  const rowNodes = tree.nodes;
  const visibleIds = useMemo(() => {
    const ids = new Set<string>();
    for (const node of rowNodes) {
      if (rowIsVisible(node.task.id, visibleRows)) ids.add(node.task.id);
    }
    return [...ids];
  }, [rowNodes, visibleRows]);
  return <ListTimeline root={root} box={box} sheetRef={sheetRef} drawing={drawing} index={index}
    rowNodes={rowNodes} visibleIds={visibleIds} lanes={lanes} empty={sections.length === 0} entering={entering} welcome={welcome}>
    <RevealReaderRow index={index} listed={listed} daysBySection={daysBySection} opened={opened} setOpened={setOpened} setMore={setMore} />
    <ListSections sections={sections} visibleRows={visibleRows} drawing={drawing} index={index}
      finished={finished} finishedRead={finishedRead} finishedSentinel={finishedSentinel} setOpened={setOpened} setMore={setMore} />
  </ListTimeline>;
}

/** Sections and labels need column widths, while their time strips also need the moving axis. */
function ListSections({ sections, visibleRows, drawing, index, finished, finishedRead, finishedSentinel, setOpened, setMore }: {
  sections: Section[]; visibleRows: ReadonlySet<string> | null; drawing: DrawingSource; index: TaskIndex;
  finished: PageRead; finishedRead: ReadView; finishedSentinel: RefObject<HTMLDivElement | null>;
  setOpened: Dispatch<SetStateAction<ReadonlySet<string>>>; setMore: Dispatch<SetStateAction<ReadonlySet<HomeSection>>>;
}) {
  const { t } = useTranslation("tree");
  const columns = useContext(ColumnsContext);
  if (!columns) throw new Error("List sections need their column widths");
  const shared = useMemo<Shared>(() => ({ ...columns, index, drawing }), [columns, index, drawing]);
  const toggle = (fold: Fold, open: boolean) => {
    foldsOpen.set(storedWith(foldsOpen.get(), fold, !open));
    if (open) setOpened((was) => without(was, fold.key));
  };
  return <>
    {sections.map((section, at) => <Fragment key={section.section}>
      <TaskSectionHead section={section} first={at === 0} shared={shared} onToggle={() => toggle(foldOf(section.section), section.open)} />
      {section.section === "error" && section.open && <AutomationAttentionRows width={frozen(shared)} edge={columnEdge(shared)} />}
      <Rows nodes={section.nodes} shared={shared} visibleRows={visibleRows} />
      {section.open && section.count === 0 && !section.days.length && SECTION_START[section.section].days && <NoneLine section={section.section} shared={shared} />}
      {section.days.map(({ day, nodes }) => <Fragment key={day.key}>
        <DayHead section={section.section} day={day} shared={shared} />
        <Rows nodes={nodes} shared={shared} visibleRows={visibleRows} />
      </Fragment>)}
      {section.earlier && <>
        <DayHead section={section.section} shared={shared} fold={section.earlier}
          onToggle={() => section.earlier && toggle(section.earlier.fold, section.earlier.open)} />
        {section.earlier.parts.map(({ day, nodes }) => <Fragment key={day.key}>
          <DayLine section={section.section} day={day} shared={shared} />
          <Rows nodes={nodes} shared={shared} visibleRows={visibleRows} />
        </Fragment>)}
      </>}
      {section.section === "done" && section.open && <div className="bg-bg"><PageTail page={finished} read={finishedRead} sentinel={finishedSentinel} shared={shared} /></div>}
      {section.hidden !== null && <SectionLine shared={shared} data={{ "data-group-more": section.section, "data-motion-key": `more:${section.section}` }}>
        <button type="button" aria-expanded={section.hidden === 0} onClick={() => setMore((was) => was.has(section.section) ? without(was, section.section) : new Set(was).add(section.section))}
          className={LINE_PRESS}>{section.hidden > 0 ? t("home.more", { count: section.hidden }) : t("home.less")}</button>
      </SectionLine>}
      {section.section === "done" && section.open && <div className="bg-bg"><div data-time-shelved style={frozen(shared)} className="sticky left-0 py-1">
        <ul className="m-0 list-none p-0"><ShelvedRow /></ul></div></div>}
    </Fragment>)}
  </>;
}

/** The axis and its window belong to the sheet that draws and scrolls them. */
function ListTimeline({ root, box, sheetRef, drawing, index, rowNodes, visibleIds, lanes, empty, entering, welcome, children }: {
  root: string; box: RefObject<HTMLDivElement | null>; sheetRef: RefObject<HTMLDivElement | null>; drawing: DrawingSource; index: TaskIndex;
  rowNodes: Node[]; visibleIds: string[]; lanes: string; empty: boolean; entering: boolean; welcome: boolean; children: ReactNode;
}) {
  const { t } = useTranslation("tree");
  const { t: pt, i18n } = useTranslation("people");
  const now = useNow();
  const narrow = useNarrow();
  const people = usePeople();
  const markRef = useRef<HTMLDivElement>(null);
  const preferred = useTimeView((state) => state.viewMs);
  const [preview, setPreview] = useState<{ preferred: typeof preferred; viewMs: number } | null>(null);
  // A jump to earlier activity holds its own zoom only while reading the same list at the same preference.
  const inPreview = preview !== null && preview.preferred === preferred;
  if (preview && !inPreview) setPreview(null);
  const chosen = inPreview ? preview.viewMs : preferred;
  const stripsAsked = useTimeView((state) => state.strips);
  const strips = !narrow || stripsAsked;
  // The chronology is read for the strips; a phone's list without them (Time not asked for) reads none.
  const needsTimeline = strips && visibleIds.length > 0;
  const [windowRange, setWindowRange] = useState<{ from: number; to: number } | null>(null);
  const range = windowRange ?? { from: now - DEFAULT_TIMELINE_VIEW_MS, to: now };
  const offline = useConnection((state) => state.offline);
  const offlineShown = useOfflineShown();
  const timeline = useLaneReads(root, visibleIds, { from: new Date(range.from).toISOString(), to: new Date(range.to).toISOString() },
    offline, needsTimeline && windowRange !== null);
  const timelineLanes = useTimelineLanes(root);
  // The time projection reads chronology, not a task's title, body, progress or
  // Run activity sample. Keep its identity when those unrelated fields change.
  const chronology = useMemo(() => chronologyKey(people), [people]);
  useEffect(advanceNow, [chronology]);
  // What stays the same between reads stays the same object, so a row that nothing happened to is not drawn again.
  const projection = useRef(newTimeProjectionHeld()), heldBases = useRef(new Map<string, HeldBase>()), heldHistories = useRef(new Map<string, HeldHistory>());
  // Only strips consume the acquired chronology. Keep held identities while Time is hidden;
  // reopening projects the latest people and pages, including before the axis is ready.
  const projected = useMemo(() => strips ? projectTimePeople(people, timelineLanes, projection.current) : null, [chronology, timelineLanes, strips]);
  // The Runs under each row come from the window the list reads now.
  const heldBelow = useRef({ lanes: [] as readonly TaskTimelineLaneDTO[], below: new Map<string, BelowRun[]>() });
  const below = useMemo(() => belowOf(timeline.shown, heldBelow.current), [timeline.shown]);
  // A phone's list has no history consumers. Keep the held row identities, but do not
  // build or project histories for clock ticks and chronology changes while Time is hidden.
  const bases = useMemo(() => projected ? timeHistoryBases(projected.timePeople, projected.notes, below, heldBases.current) : null, [projected, below]);
  const histories = useMemo(() => bases ? timeHistories(bases, now, heldHistories.current) : null, [bases, now]);
  const laneIds = useMemo(() => lanes ? lanes.split(",") : [], [lanes]);
  const axis = useTimelineAxis(root, laneIds, strips);
  const axisReady = axis.busy !== undefined;
  // Hold newly published activity while reading back in time or manipulating the strip. Window reads never feed this.
  const axisSnapshot = useRef<{ busy: Busy | undefined; earliest: number | null } | null>(null);
  const onNow = useRef<() => boolean>(() => true);
  const heldAxis = axisSnapshot.current;
  // Checking the live scroll position can force layout. Only read it if there is a new axis to adopt.
  if (!heldAxis || ((heldAxis.busy !== axis.busy || heldAxis.earliest !== axis.earliest)
    && (!strips || !heldAxis.busy || onNow.current()))) {
    axisSnapshot.current = { busy: axis.busy, earliest: axis.earliest };
  }
  const axisBusy = axisSnapshot.current?.busy ?? [];
  const earliest = axisSnapshot.current?.earliest ?? now - DAY;
  /** The strip reaches back to 5 minutes before the oldest history, or before a screen at the zoom if that is further. */
  const startAt = (ms: number) => Math.min(earliest, now - ms) - 5 * MINUTE;
  const list = useListWidth(box, 1200), { width: sheet, zoomWidth } = list;
  // The title column: narrower when the sheet itself is narrow (the detail is open beside it), so the time keeps its room.
  // Beside it, before the time, the column of the In progress rows' output speed (listColumns).
  const columns = listColumns(sheet), lane = narrow || !strips ? 0 : columns.lane;
  const lead = narrow ? 0 : Math.min(columns.title + lane, Math.max(0, sheet - LEAST_STRIP));
  // The width the zoom is for (useStrip): a reader past half the screen only hides the strip's oldest part.
  const laid = Math.max(sheet, zoomWidth) - lead;
  // Hidden strips need only the clock-width minimum, not each row's end prediction.
  const futureLabels = useMemo(() => {
    const labels: FutureWords[] = [];
    if (strips) rowNodes.forEach(node => {
      const label = futureWords(stripFinish(node, finishWordsFor(node.task.id, index, people, now, pt, i18n.language)), now);
      if (label) labels.push(label);
    });
    return labels;
  }, [strips, rowNodes, index, people, now, pt, i18n.language]);
  const futureWidth = futureBandWidth(futureLabels);
  // All of time is drawn from the zoom that shows the history; the strip zooms out from it until all of it is in sight.
  const viewMs = chosen === "all" ? showZoom(earliest, now, Math.max(LEAST_STRIP, sheet - lead), Math.max(LEAST_STRIP, laid), futureWidth).viewMs
    : chosen;
  const from = startAt(viewMs);
  // A fitted axis can enlarge linear time after long quiet gaps fold. Use its scale near now as well as the zoom scale.
  const fitted = buildAxis(from, now, now, axisBusy, Math.max(LEAST_STRIP, sheet - lead), viewMs);
  const tail = fitted.at(-1);
  const fittedPerMs = tail && tail.to > tail.from ? (tail.x1 - tail.x0) / (tail.to - tail.from) : 0;
  // Keep 2px of rounding room so the last pixel stays inside the future band.
  const room = (ms: number) => Math.min(ms * (futureWidth - 2) / pastWidth(laid, futureWidth),
    fittedPerMs > 0 ? (futureWidth - 2) / fittedPerMs : Number.POSITIVE_INFINITY);
  const strip = useStrip(box, list, lead, { from: startAt, end: (ms) => now + room(ms), now, busy: axisBusy, viewMs, all: chosen === "all", futureWidth,
    setViewMs: (zoom) => { setPreview(null); useTimeView.getState().setViewMs(zoom); },
  }, strips && axisReady, drawing);
  onNow.current = strip.onNow;
  const { pieces, seen, to } = strip;
  const fullScale = useMemo(() => {
    if (!strips) return null;
    const duration = Math.max(0, now - earliest);
    const air = Math.max(MINUTE, duration * 0.06);
    const fullViewMs = Math.max(20 * MINUTE, duration + 2 * air);
    const full = stripAxis({ from: startAt, end: () => now, now, busy: axisBusy, viewMs: fullViewMs, futureWidth }, strip.screen, strip.screen, true);
    return shownScaleMs(full, strip.layout, futureWidth);
  }, [strips, earliest, now, axisBusy, futureWidth, strip.screen, strip.layout]);
  useEffect(() => {
    if (!seen || !needsTimeline) return;
    setWindowRange((old) => timelineWindow(old, seen));
  }, [seen, needsTimeline]);
  const scale = useMemo<Scale>(() => ({ x: (at) => xOf(pieces, at), from: pieces[0]?.from ?? from, to, width: strip.width }), [pieces, from, to, strip.width]);
  const showAll = () => rowNodes.length && strip.showAll(earliest, now);
  const nowSeen = !seen || seen.to >= now;
  // Once its rows, and the time on their strips where strips are shown, are drawn.
  useListEntrance(box, entering, rowNodes.length > 0 && (!strips || axisReady && visibleIds.length > 0), lead);
  const keys = (event: KeyboardEvent<HTMLDivElement>) => stripKeys(event, strip, showAll,
    (box.current?.getBoundingClientRect().left ?? 0) + lead + strip.screen / 2);
  const labelWidth = narrow ? strip.screen : lead;
  const columnsShown = useMemo<ListColumns>(() => ({ narrow, labelWidth, lane, strips: strips && axisReady }),
    [narrow, labelWidth, lane, strips, axisReady]);
  const stripRef = useRef(strip);
  stripRef.current = strip;
  const showTime = useMemo(() => (start: number, end: number) => stripRef.current.show(start, end,
    (viewMs) => setPreview({ preferred, viewMs })), [preferred]);
  const rowTime = useMemo<RowTime>(() => ({ scale, pieces, now }), [scale, pieces, now]);
  const edges = useMemo(() => ({ seen, show: showTime }), [seen, showTime]);
  // A pull briefly opens a new stream itself. As with the progress line, only the shown offline state
  // disables it: a blip is treated as the progress line treats it, and the hook owns ending any pull when it is disabled.
  usePullToRefresh(box, sheetRef, markRef, narrow && !offlineShown, () => useConnection.getState().refresh());
  // A phone has one 44px clock row (h-11, which grows with the reader's text size as the clock does); only an actual
  // clock row reserves its own height.
  // A list with no section drawn has no time to read: no clock row and no ground either.
  const k = textScale(), row = 44 * k;
  const head = empty ? 0 : !narrow ? clockHeight(k) + 1 : strips ? row + 1 : 0;

  // The frozen top and columns layer inside this isolated sheet.
  return (
    <ListScroll ref={box} data-time-tree style={{ scrollPaddingTop: `calc(var(--bar-in) + ${head}px)`, ...narrow && { overscrollBehaviorY: "none" } }} tabIndex={0} onKeyDown={strips ? keys : undefined} aria-description={strips ? t("timeView.help") : undefined}
      className="isolate outline-none focus-visible:ring-1 focus-visible:ring-line">
      <div className="sticky left-0 w-0"><BarRoom /></div>
      <div ref={sheetRef} style={{ width: lead + strip.width, "--head": `${head}px` } as CSSProperties} className="relative min-w-full">
        {strips && axisReady && !narrow && !empty && <Ground pieces={pieces} width={strip.width} now={now} lead={lead} seen={seen} />}
        {narrow && <div style={frozen(columnsShown)} className="sticky left-0 h-0"><PullMark mark={markRef} /></div>}
        {/* The frozen top: the title column and the clock over the strip, kept under what is left
            of the bar over the list. */}
        {head > 0 && <div className={cn("sticky top-(--bar-h) translate-y-[calc(var(--bar-in)-var(--bar-h))] z-20 flex border-b border-rule bg-bg transition-transform duration-(--motion-base) ease-(--bar-ease) motion-reduce:transition-none", narrow && "flex-col")}>
          {(!narrow || strips) && <div data-time-corner style={{ width: narrow ? strip.screen : lead }}
            className={cn("sticky left-0 z-10 flex flex-none items-center gap-2 bg-bg px-1 text-xs text-muted", narrow ? "h-0" : "h-7.5 border-r border-rule")}>
            {strips && !nowSeen && <button type="button" data-to-now onClick={strip.toNow}
              className="ml-auto flex flex-none items-center gap-0.5 rounded-sm px-1 font-medium text-ink hover:bg-hover narrow:absolute narrow:top-full narrow:right-0 narrow:ml-0 narrow:min-h-11 narrow:min-w-11 narrow:justify-center narrow:bg-bg">{t("timeView.toNow")}<Icon name="right" className="size-3" /></button>}
            {fullScale !== null && <Period chosen={chosen} previewScale={inPreview ? shownScaleMs(pieces, strip.layout, futureWidth) : null} fullScale={fullScale}
              onScale={strip.toScale} onShowAll={showAll} />}
          </div>}
          {strips && <div className="flex-none narrow:flex narrow:h-11 narrow:items-center"><TimeClock place="list" pieces={pieces} width={strip.width} now={now} onShowAll={showAll} seen={seen} inset={narrow && !nowSeen ? 72 * k : 0} insetStart={narrow ? MOBILE_PERIOD_W * k : 0} /></div>}
        </div>}
        {/* Only when no axis is drawn. Out of reach with none read here it says the axis is not on this device, not the
            failure again; an axis drawn in its stead (one read earlier, out of reach only) needs no note. */}
        {axis.error && !axisReady && <div style={frozen(columnsShown)}>{offline ? <ReadNote kind="absent" className="px-1 py-1.5">{t("timeView.axisAbsent")}</ReadNote>
          : <ReadFailure error={axis.error} retry={axis.retry} />}</div>}
        {/* A failed strip read must not move its rows and thereby change which rows are read. */}
        {needsTimeline && windowRange !== null && <div data-timeline-read
          style={{ ...frozen(columnsShown), top: `calc(var(--bar-in) + ${head}px)` }} className="sticky left-0 z-30 h-0">
          <div className="bg-bg">{timeline.absent ? <ReadNote kind="absent" className="py-1.5 pr-2 pl-4" />
            : timeline.error && !offline && <ReadFailure error={timeline.error} retry={timeline.retry} />}</div>
        </div>}
        <ColumnsContext.Provider value={columnsShown}>
          <StripWidthContext.Provider value={strip.width}>
            <RowTimeContext.Provider value={rowTime}>
              <RowHistoriesContext.Provider value={histories}>
                <StripEdgesContext.Provider value={edges}>{children}</StripEdgesContext.Provider>
              </RowHistoriesContext.Provider>
            </RowTimeContext.Provider>
          </StripWidthContext.Provider>
        </ColumnsContext.Provider>
        {/* The rule down the sheet at the pointed time; on a narrow screen the titles lie across the strips, so the clock alone says it. */}
        {!narrow && <ProbeRule place="list" pieces={pieces} lead={lead} scroller={box} />}
        {/* In the sheet a pull moves; as wide as the list's box, whatever the strip's width. */}
        {welcome && <div style={{ width: sheet }} className="sticky left-0"><Welcome /></div>}
      </div>
    </ListScroll>
  );
}

/** Only a selection that needs to reveal a row changes the list's folds or how much of a section is shown. */
function RevealReaderRow({ index, listed, daysBySection, opened, setOpened, setMore }: {
  index: TaskIndex; listed: Record<HomeSection, Listed[]>; daysBySection: ReadonlyMap<HomeSection, SectionDays<Listed> | null>;
  opened: ReadonlySet<string>; setOpened: Dispatch<SetStateAction<ReadonlySet<string>>>;
  setMore: Dispatch<SetStateAction<ReadonlySet<HomeSection>>>;
}) {
  const selectedHere = useViewStore(state => state.reader.open ? state.selected : null);
  // Done may need to fetch a page before the row is present.
  const openedDone = !!selectedHere && doneRow(index.byId.get(selectedHere));
  const selectedAt = useMemo(() => {
    if (openedDone) return { section: "done" as const, at: 0, fold: null };
    if (!selectedHere) return null;
    for (const section of HOME_SECTIONS) {
      const rows = listed[section];
      const at = rows.findIndex(({ task }) => task.id === selectedHere);
      if (at < 0) continue;
      const earlier = daysBySection.get(section)?.earlier;
      const fold = earlier?.days.some(day => day.rows.includes(rows[at]!)) ? earlier.fold : null;
      return { section, at, fold };
    }
    return null;
  }, [openedDone, selectedHere, listed, daysBySection]);
  // Opening a task in the detail opens its section, and its rows past the first few, for this visit; before paint, so its row
  // is on the list with its ring. Closing the section afterwards is the reader's to do.
  useLayoutEffect(() => {
    if (!selectedAt) return;
    const { section, at, fold } = selectedAt;
    const shut = [foldOf(section), ...fold ? [fold] : []].filter((each) => !isOpen(each, { stored: foldsOpen.get(), opened }));
    if (shut.length) setOpened((was) => new Set([...was, ...shut.map(({ key }) => key)]));
    if (at >= (SECTION_START[section].rows ?? Infinity)) setMore((was) => was.has(section) ? was : new Set(was).add(section));
  }, [selectedHere, selectedAt?.section, selectedAt?.fold?.key]);
  return null;
}

const Rows = memo(function Rows({ nodes, shared, visibleRows }: { nodes: Node[]; shared: Shared; visibleRows: ReadonlySet<string> | null }) {
  return <ol className="relative m-0 list-none p-0">
    {nodes.map((node) => <TaskRow key={node.task.id} node={node} shared={shared} visible={rowIsVisible(node.task.id, visibleRows)} />)}
  </ol>;
});

function PageTail({ page, read, sentinel, shared }: { page: PageRead; read: ReadView; sentinel: RefObject<HTMLDivElement | null>; shared: Shared }) {
  return <div ref={sentinel} data-page-tail style={frozen(shared)} className="sticky left-0 min-h-2 text-xs text-muted">
    {(page.isPending && page.isFetching || page.isFetchingNextPage) && <RegionSkeleton shape="rows" />}
    <PageReadFailure page={page} read={read} />
  </div>;
}

/**
 * A page list's rows as its own Query holds them, while that list may be shown: what draws a list that is no longer the
 * latest (read-model: an active obsolete read, display without project), or a row the index does not hold yet. They keep
 * their acquired rows and never join the workspace's rows, counts, chronology or what is read (serverReadFacts projects
 * current lists alone).
 */
const datedTasks = new WeakMap<TaskPageRowDTO, Task>();
function usePageTasks(data: InfiniteData<TaskProjectedPageDTO> | undefined, assessment: ReadAssessment): ReadonlyMap<string, Task> | null {
  const { display } = assessment;
  return useMemo(() => {
    if (!data || !display) return null;
    const rows = new Map<string, Task>();
    for (const page of data.pages) for (const row of page.rows) {
      let task = datedTasks.get(row);
      if (!task) { task = rowTask(pageRow(row)); datedTasks.set(row, task); }
      rows.set(row.id, task);
    }
    return rows;
  }, [data, display]);
}

/** A section's colour, on the small square before its name (system.md: the name itself is in ink), so every name starts on one line. */
const TASK_SECTION_MARK = { error: SECTION_MARK.error, review: SECTION_MARK.review, awaited: SECTION_MARK.muted, held: SECTION_MARK.muted,
  doing: SECTION_MARK.working, todo: SECTION_MARK.todo, done: SECTION_MARK.done } satisfies Record<HomeSection, string>;

/**
 * A section's heading: its name and how many. Pressing the heading opens or closes the section, every section alike.
 */
function TaskSectionHead({ section, first, shared, onToggle }: { section: Section; first: boolean; shared: Shared; onToggle: () => void }) {
  const { t } = useTranslation("tree");
  const name = { doing: t("home.running"), error: t("home.error"), review: t("home.turn"), awaited: t("home.awaited"), held: t("home.held"), todo: t("home.todo"), done: t("home.finished") }[section.section];
  const tops = section.workingTops;
  const compact = shared.lane < SPEED_LANE;
  return <SectionHead id={section.section} first={first} name={name} count={section.count}
    mark={TASK_SECTION_MARK[section.section]} open={section.open} onToggle={onToggle} style={frozen(shared)} className={columnEdge(shared)}
    aside={tops && shared.lane > 0 && <>
      <SpeedLane width={shared.lane} className={cn(compact && "pr-3")}><HeadingTokenSpeed tops={tops} compact={compact} /></SpeedLane>
      <RowTimeRoom>{compact && <HeadingSpeedUnit tops={tops} />}</RowTimeRoom>
    </>}>
    {section.section === "done" && <TodayMarks />}
    {tops && <span className="ml-auto flex min-w-0 shrink items-baseline narrow:pr-1.5"><HeadingAgents tops={tops} narrow={shared.narrow} timeApart={shared.lane > 0} /></span>}
  </SectionHead>;
}

/** A line of a section that is not a row: "N more", a day's line, that of the days before. */
function SectionLine({ shared, data, children }: { shared: Shared; data: Record<`data-${string}`, string>; children: ReactNode }) {
  return <div {...data} className="border-b border-rule">
    <div style={frozen(shared)} className={cn("sticky left-0 flex bg-bg pl-list-text", columnEdge(shared))}>{children}</div>
  </div>;
}
const LINE_PRESS = "flex min-h-8 items-center gap-1 pr-2 text-sm text-muted hover:text-ink narrow:min-h-11";

/**
 * The line of a day or of the days before: room above it parts the days; its words stay under the section's name and the
 * rows' titles. The room is padding, so in a narrow title column the line grows downward and keeps it rather than
 * spilling over the line above.
 */
const DAY_LINE = "flex min-w-0 items-end pt-4 pr-2 pb-1.5 text-xs text-muted";
const DAY_WORDS = "flex min-w-0 items-baseline gap-1.5";
/** A day's name, date or count, kept whole on its line; only the words saying a section holds none wrap. */
const DAY_WORD = "shrink-0 whitespace-nowrap";
const NONE_WORDS = "min-w-0 [overflow-wrap:anywhere] [word-break:auto-phrase]";

/** Nothing in a section of days, said where its days would stand. */
function NoneLine({ section, shared }: { section: HomeSection; shared: Shared }) {
  const { t } = useTranslation("tree");
  return <SectionLine shared={shared} data={{ "data-none-line": section, "data-motion-key": `none:${section}` }}><p className={cn(DAY_LINE, NONE_WORDS, "m-0 pt-2")}>{t("home.turnNone")}</p></SectionLine>;
}

/**
 * A line standing in a section of days: today's or yesterday's (`day`), or that of the days before (`day` null). Its name,
 * the date where it is one day, and how many, or that it holds none. Only the days before fold: pressed, the line opens or
 * closes them.
 */
function DayHead(props: { section: HomeSection; shared: Shared } &
  ({ day: Day<Listed>; fold?: never; onToggle?: never } | { day?: never; fold: Earlier; onToggle: () => void })) {
  const { section, shared, fold, onToggle } = props;
  const { t, i18n } = useTranslation("people");
  const { t: tt } = useTranslation("tree");
  const today = useToday();
  const { day, key, count } = props.fold ? { day: null, key: props.fold.fold.key, count: props.fold.count }
    : { day: props.day, key: `${section}/${props.day.key}`, count: props.day.rows.length };
  // The first stands right under the section's heading, which has the room above it.
  const first = day?.age === 0;
  // A line holding rows is as tall as a press on a narrow screen.
  const line = cn(DAY_LINE, first && "pt-2", count > 0 && "narrow:min-h-11");
  const words = <span className={DAY_WORDS}>
    <span className={cn(DAY_WORD, "font-medium text-ink")}>{day ? dayAge(day.age, t) : t("day.earlier")}</span>
    {day?.at != null && <span className={cn(DAY_WORD, "tabular-nums")}>{dayHeading(day.at, today, t, i18n.language).date}</span>}
    {count > 0 ? <span className={cn(DAY_WORD, "tabular-nums")}>{count}</span> : <span className={NONE_WORDS}>{tt("home.turnNone")}</span>}
    {fold && <TextMark><span className={cn("block size-3 transition-transform motion-reduce:transition-none", fold.open && "rotate-90")}><Icon name="right" className="block size-full" /></span></TextMark>}
  </span>;
  return <SectionLine shared={shared} data={{ "data-list-day": key, "data-motion-key": `head:${key}` }}>
    {fold ? <button type="button" data-list-fold={key} aria-expanded={fold.open} onClick={onToggle} className={cn(line, "-ml-list-text flex-1 pl-list-text", HEAD_PRESS, "-outline-offset-2")}>{words}</button>
      : <h3 className={cn(line, "m-0 font-normal")}>{words}</h3>}
  </SectionLine>;
}

/** A day's name over its rows in the open fold of the days before, closer and quieter than the fold's line. */
function DayLine({ section, day, shared }: { section: HomeSection; day: Day<Listed>; shared: Shared }) {
  const { t, i18n } = useTranslation("people");
  const today = useToday();
  return <SectionLine shared={shared} data={{ "data-day-line": section, "data-motion-key": `day:${section}/${day.key}` }}>
    <h3 className={cn(DAY_LINE, "m-0 pt-3 font-normal")}>
      <span className={DAY_WORDS}>
        <span className={cn(DAY_WORD, "font-medium")}>{day.at === null ? t("day.agoOrMore", { count: OLD_DAYS }) : dayAge(day.age, t)}</span>
        {day.at !== null && <span className={cn(DAY_WORD, "tabular-nums")}>{dayHeading(day.at, today, t, i18n.language).date}</span>}
      </span>
    </h3>
  </SectionLine>;
}

/** The full section's rows that no other row in it already summarizes, whether their rows are visible or folded. */
function sectionTops(rows: readonly Listed[], index: TaskIndex) {
  const ids = new Set(rows.map(({ task }) => task.id));
  return rows.filter(({ task }) => !pathTo(task.id, index).some(({ id }) => id !== task.id && ids.has(id))).map(listedTask);
}

/**
 * The title column's edge on a computer: one line down the whole list, through the headings and the "N more" lines as
 * through the rows, so the titles and the time read as two panes. A phone's rows lie across the strips and have none.
 */
const columnEdge = (shared: Shared) => !shared.narrow && "border-r border-rule";
/** What stays at the left while the strip scrolls: as wide as the title column, or the screen on a narrow one. */
const frozen = (columns: ListColumns) => ({ width: columns.labelWidth });

type TaskRowProps = { node: Node; shared: Shared; visible: boolean };
const sameRowItems = <T,>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((item, at) => item === b[at]);
const sameRowScope = (a: TaskRowProps, b: TaskRowProps) => {
  const id = a.node.task.id;
  if (id !== b.node.task.id || a.node.task !== b.node.task ||
    a.node.lifted !== b.node.lifted || a.node.day !== b.node.day || a.node.row !== b.node.row || a.node.dated !== b.node.dated || !sameRowItems(a.node.path, b.node.path)) return false;
  const x = a.shared, y = b.shared;
  if (!sameDrawingSource(x.drawing, y.drawing) || x.narrow !== y.narrow || x.labelWidth !== y.labelWidth || x.lane !== y.lane || x.strips !== y.strips ||
    a.visible !== b.visible) return false;
  // Node props and viewport membership live outside Shared and must be checked first.
  if (x.index === y.index) return true;
  // A home row's own subtree supplies its progress. A change elsewhere in the index does not change its label.
  const before = [a.node.task, ...descendants(id, x.index)];
  const after = [b.node.task, ...descendants(id, y.index)];
  if (!sameRowItems(before, after)) return false;
  for (const task of before) {
    const taskId = task.id;
    const left = x.index.childCounts?.[taskId], right = y.index.childCounts?.[taskId];
    if (left?.live !== right?.live || left?.finished !== right?.finished) return false;
  }
  for (const ancestor of a.node.path) if (x.index.byId.get(ancestor) !== y.index.byId.get(ancestor)) return false;
  return true;
};

const TaskRow = memo(function TaskRow({ node, shared, visible }: TaskRowProps) {
  const { t: pt } = useTranslation("people");
  const { index, narrow } = shared;
  const { path } = node;
  const task = listedTask(node);
  const titleKeys = useTitleKeys(task);
  const label = useRef<HTMLDivElement>(null);
  useTint(label, `row:${task.id}`, task.hash, shared.drawing);
  const title = useRef<HTMLButtonElement>(null);
  const endId = useId(), timeId = useId();
  // A working row beside the speed column says its time at the row's end (RowTime), outside its end's words.
  const timeApart = shared.lane > 0 && node.row?.section === "doing";
  const enter = useRef<(() => void) | null>(null);
  const look = useTaskLook(task);
  // The title column and strip have the same height; a wide row is always WIDE_ROW.
  const level = narrow ? NARROW_STRIP_LEVEL : WIDE_STRIP_LEVEL;
  // A home row's summary is the server's: its children finished of all. A row without a home summary uses the index's child
  // counts.
  const summary = node.row?.summary ?? null;
  const hasChildren = childrenOf(task.id, index).length > 0
    || ((index.childCounts?.[task.id]?.live ?? 0) + (index.childCounts?.[task.id]?.finished ?? 0) > 0);
  const progress = summary ? summary.total > 0 ? summary : null : hasChildren ? childProgress(task.id, index) : null;
  // A computer's row takes one ground under its title and its time: the picked row's, or a thinner one while pointed at.
  const selected = useViewStore(state => state.reader.open && state.selected === task.id);
  const picked = !narrow && selected;
  const ground = picked ? "bg-row-picked-solid" : narrow ? "bg-bg" : "bg-bg group-hover:bg-row-hover-solid";
  // A dot for what changed since it was read. It hangs left of the row's first line, centred on the
  // list's mark line as a heading's square is, so the state icons start on one vertical line whether a row is read or not.
  const readHere = useIsTaskRead(task.id);
  const unreadTask = !node.dated && !readHere;
  const unread = unreadTask && <i aria-hidden="true" data-unread
    className={cn("size-1.5 -translate-x-1/2 rounded-full bg-changed", narrow ? "block" : "absolute top-1/2 left-list-mark -translate-y-1/2")} />;
  // The title's press, in either form: it opens the task and carries the row's keys.
  const press = (content: ReactNode, className: string, describedBy?: string) => <button ref={title} type="button" data-read={task.id} onClick={() => openDetail(task.id)}
    aria-describedby={describedBy}
    onKeyDown={(event) => {
      if (event.key === "ArrowRight" && enter.current) { event.preventDefault(); enter.current(); }
      else titleKeys(event);
    }}
    className={className}>{content}</button>;
  return (
    <li data-row={task.id} data-row-section={node.row?.section} data-row-turn={node.row?.section === "review" ? turnKind(task) : undefined} data-depth={0} data-held={task.state === "held" || undefined} data-dated={node.dated || undefined}>
      <div data-row-head data-motion-key={task.id} data-picked={picked || undefined}
        className={cn("group group/strip-row relative flex border-b border-rule", narrow && "flex-col",
          picked ? "bg-row-picked"
            : !narrow && "group/strip-hover hover:bg-row-hover")}>
        {/* A press anywhere on the row's words that is not a control of its own opens the task, as its title does, so every
            part keeps its own tip under the pointer (the speed, the agents at work, a stopped AI's logo). On a phone the title's
            cover still makes the whole row one press, for its focus and its tap size. */}
        <div ref={label} data-row-label onClick={(event) => {
          // The title takes the focus, as a press on it does, so the row's keys go on from it.
          if (pressOutsideControls(event)) { title.current?.focus({ preventScroll: true }); openDetail(task.id); }
        }}
          style={narrow ? frozen(shared) : { ...frozen(shared), height: level.height }}
          className={cn("sticky left-0 z-2 flex flex-none cursor-pointer items-stretch overflow-hidden", ground,
          columnEdge(shared), narrow && selected && "ring-1 ring-muted ring-inset")}>
          {/* A row lifted away from its parent says that parent once, before its id. */}
          {narrow ? <TaskRowLines task={task} look={look} unread={unread}
            lifted={node.lifted && path.length ? path.at(-1)! : null}
            counts={progress && <span data-row-progress className="flex-none">{pt("line.children", { done: progress.done, total: progress.total })}</span>}
            // On a phone the whole row is the title's press (44px and more), under the fold box.
            title={(content, layout, describedBy) => press(content, cn(layout, "narrow:after:absolute narrow:after:inset-0 narrow:after:content-['']"), describedBy)} />
          : <div className="relative flex min-w-0 flex-1 items-center gap-1.5 py-1 pr-2 pl-list-lead">
            {unread}
            <span title={look.word} className="relative flex flex-none">
              <Icon name={look.icon} className={cn("size-list-icon", TONE[look.tone])} aria-label={look.word} />
              <SentArc task={task} />
            </span>
            {press(<>
              <RowProjectTile project={task.projectId} />
              <MadeByMark task={task} />
              <TaskId id={task.id} className="flex-none text-xs tabular-nums text-muted cap-box" />
              {/* The title keeps about half the line; what stands at its end (the agents first) gives way. */}
              <RowTitle title={task.title} className="min-w-[45%] flex-1 text-base text-ink" />
            </>, "flex min-w-[45%] flex-1 items-center gap-1.5 text-left", timeApart ? `${endId} ${timeId}` : endId)}
            {/* The row's one time at its end, with what is so of its state before it. It stands beside the press, as its time
                is a press of its own; a press on the rest of it opens the task through the row's words. */}
            <RowEnd id={endId} task={task} childCount={progress ? `${progress.done}/${progress.total}` : null}
              timeApart={timeApart} />
          </div>}
          {timeApart && <>
            <SpeedLane width={shared.lane} className={cn("items-center", shared.lane < SPEED_LANE && "pr-3")}><RowTokenSpeed task={task} compact={shared.lane < SPEED_LANE} /></SpeedLane>
            <RowTime id={timeId} task={task} />
          </>}
        </div>
        {shared.strips && (visible
          ? <RowHistory node={node} narrow={narrow} level={level} title={title} enter={enter} />
          : <EmptyStrip height={level.height} />)}
      </div>
    </li>
  );
}, sameRowScope);

function EmptyStrip({ height }: { height: number }) {
  const width = useContext(StripWidthContext);
  return <svg data-time-strip width={width} height={height} className="block flex-none" aria-hidden="true" />;
}

/**
 * A row's title, in every form a row takes (a phone's one- and two-line rows, a computer's): one line that runs to the
 * row's right edge and is cut there with "…". A line clamp would wrap first and break a long Latin word ("main-conversation")
 * only at its own breaks, leaving the line short before its "…". The form sets the size, weight and colour.
 */
function RowTitle({ title, className }: { title: string; className?: string }) {
  return <span data-row-title className={cn("min-w-0 cap-truncate", className)}>{title}</span>;
}

function openDetail(id: string, key?: string, returnTo?: HTMLElement) {
  useTimeView.getState().pick(id, key ?? null);
  useViewStore.getState().openTask(id, { reader: true, event: key ?? null, returnTo });
}

/**
 * A press on an element's own content that no control in it took: not on a button or link, not in what a control
 * opened elsewhere on the page (a tip's card is the row's in React, so its presses bubble here), and not the end of
 * selecting its words.
 */
function pressOutsideControls(event: MouseEvent<HTMLElement>): boolean {
  const target = event.target as Element;
  return event.currentTarget.contains(target) && !target.closest(ROW_CONTROLS)
    && window.getSelection()?.isCollapsed !== false;
}

/** A node's task as its row in the home list is drawn: with the section the row is listed in. */
const listedTask = ({ task, row }: Listed): Task => row ? { ...task, homeRow: row } : task;

/** A row's end words on its strip: none on an Awaiting review row (saysRuns), whose icon says the review. */
const stripFinish = (node: Node, finish: FinishWords | null) => saysRuns(listedTask(node)) ? finish : null;

type RowStripProps = { node: Node; narrow: boolean; level: Level;
  title: RefObject<HTMLButtonElement | null>; enter: RefObject<(() => void) | null> };

/** Pass the held history of this row through to its strip. */
function RowHistory(props: RowStripProps) {
  const histories = useContext(RowHistoriesContext);
  return <RowStrip {...props} history={histories?.get(props.node.task.id) ?? null} />;
}

// One at work is a band about the row's middle, standing where the title's letters stand; more at once rise over it
// toward the row's top. The row's marks and words keep the row's middle, beside the title, whatever the line does.
const NARROW_STRIP_LEVEL: Readonly<Level> = { height: 22, base: 17, unit: 8, rise: 13 };
const WIDE_STRIP_LEVEL: Readonly<Level> = { height: WIDE_ROW, base: 21, unit: 10, rise: 17 };
export const STRIP_LEVELS = { narrow: NARROW_STRIP_LEVEL, wide: WIDE_STRIP_LEVEL };

/** One row's line, drawn again only when its own history or the shared clock and scale change. */
const RowStrip = memo(function RowStrip({ node, narrow, level, title, enter, history }: RowStripProps & { history: TaskHistory | null }) {
  const rowTime = useContext(RowTimeContext);
  if (!rowTime) throw new Error("Time row needs its clock and scale");
  const { scale, pieces, now } = rowTime;
  const { task } = node;
  const finish = stripFinish(node, useFinishWords(task.id));
  const strip = useRef<SVGSVGElement>(null);
  const line = useMemo(() => lineOf(history, now, scale), [history, now, scale]);
  const marks = useMemo(() => laneMarks(history), [history]);
  const open = (key?: string) => openDetail(task.id, key);
  const reportAt = (time: number) => stretchReport(line.stretches, lineReports(history), time, now);
  const probe = useStripProbe({ place: "list", row: task.id, pieces, stretches: line.stretches, hands: line.hands, now,
    back: () => title.current?.focus() });
  useLayoutEffect(() => {
    enter.current = history ? () => { if (strip.current) probe.enter(strip.current); } : null;
    return () => { enter.current = null; };
  }, [enter, history, probe.enter]);
  const { height } = level;
  const turn = useMemo(() => rowTurn(task), [task]);
  return <svg ref={strip} data-time-strip width={scale.width} height={height} tabIndex={-1} className="flex-none cursor-pointer outline-none"
    onClick={(event) => { const hit = reportAt(atOf(pieces, event.clientX - event.currentTarget.getBoundingClientRect().left));
      open(hit?.key); }} {...probe.strip}
    role="img" aria-label={[task.title, finish?.long].filter(Boolean).join(", ")}>
    <rect x={0} y={0} width={scale.width} height={height} fill="transparent" />
    {narrow && <StripGround pieces={pieces} width={scale.width} height={height} now={now} />}
    {history && <Lane line={line} marks={marks} scale={scale} level={level} now={now} turnFrom={turn?.at ?? null}
      finish={finish} onPick={(key) => { probe.mark.hide(); open(key); }} probe={probe.mark} />}
    {history && <RowStripEdges node={node} height={height} history={history} line={line}
      marks={marks} turn={turn} now={now} scale={scale} probe={probe.mark} />}
  </svg>;
});

function RowStripEdges({ node, height, history, line, marks, turn, now, scale, probe }: {
  node: Node; height: number; history: TaskHistory; line: ReturnType<typeof lineOf>; marks: MarkAt[];
  turn: RowTurn | null; now: number; scale: Scale; probe: ReturnType<typeof useStripProbe>["mark"];
}) {
  const edges = useContext(StripEdgesContext);
  const { t } = useTranslation("tree");
  const { t: pt, i18n } = useTranslation("people");
  const seen = edges?.seen;
  if (!seen) return null;
  // Under its day's heading the row says the clock alone.
  const clock = (at: number) => dayClock(at, now, pt, i18n.language, node.day ?? now);
  const edge = edgeOf(node.task, history, line, marks, seen, now, scale, turn);
  // The room is judged by the time the row itself writes, so a short clock ("22:38") keeps its "From" where a date would not fit.
  const written = edge?.side === "left" ? edgeForm(scale.x(Math.min(now, seen.to)) - scale.x(seen.from),
    clock(edge.kind === "turn" ? edge.turn.at : edge.at), (time) => t("timeView.edge.since", { time }), textScale()) : "since";
  const turnNote = (at: number) =>
    written === "since" ? t("timeView.edge.since", { time: clock(at) }) : written === "time" ? capitalized(clock(at)) : "";
  return edge && written !== "none" ? (edge.kind === "turn" ? <TurnEdge turn={edge.turn} x={scale.x(seen.from) + TURN_EDGE_X} y={height / 2}
      onPick={() => { probe.hide(); openDetail(node.task.id, edge.turn.key); }} probe={probe} words={turnNote(edge.turn.at)}
      heard={t("timeView.edge.turn", { kind: edge.turn.why === "question" ? t("ui:turn.question") : t("ui:state.waitingReview"), time: clock(edge.turn.at) })} />
      : <EdgeNote edge={edge} x={edge.side === "left" ? scale.x(seen.from) + 6 : scale.x(seen.to) - 6} y={height / 2} clock={clock}
        form={written}
        onGo={() => edges.show(edge.go[0], edge.go[1])} />) : null;
}

/** How much a left edge's note writes: "From …", the time alone, only its icon, or nothing where now's rule is at the edge. */
export type EdgeForm = "since" | "time" | "icon" | "none";
/** Where a turn's note stands (TurnEdge, its icon centred there): its icon where a state's is, from 6 to 18. */
const TURN_EDGE_X = 12;
/**
 * How far every left edge's note reaches from the strip's left edge besides its words, to the end of its ground: its
 * words start past its icon or "‹" (a state's and a quiet row's at 6 + 15, a turn's at 12 + 10) and the ground goes 4
 * beyond them. One width for every kind, so the times of a list stand in one column.
 */
const EDGE_LEAD = 26;
/** How far short of now's rule a left edge's note ends. */
const EDGE_GAP = 2;
/**
 * What a left edge's note writes in `room`, the strip's width from its left edge to now's rule: as much of its own
 * `time` as ends before the rule, "From …", the time alone, then only its icon; with no room for that, nothing over
 * the future band.
 */
export function edgeForm(room: number, time: string, since: (time: string) => string, k: number): EdgeForm {
  const fits = (words: string) => EDGE_LEAD + wordsW(words, k) + EDGE_GAP <= room;
  return fits(since(time)) ? "since" : fits(capitalized(time)) ? "time" : fits("") ? "icon" : "none";
}
type Edge = { side: "left" | "right"; kind: "done" | "stopped" | "todo" | "quiet" | "starts"; at: number; go: [number, number] }
  | { side: "left"; kind: "turn"; turn: RowTurn };
const overlaps = (segment: { from: number; to: number }, seen: { from: number; to: number }) => segment.to >= seen.from && segment.from <= seen.to;

/**
 * What a row writes at the strip's edge, or null when its line says it on screen: work, a mark, or a wait (for you,
 * a stop, children) inside what is shown.
 */
export function edgeOf(task: Task, own: TaskHistory, { hands, waits }: ReturnType<typeof lineOf>, marks: MarkAt[], seen: { from: number; to: number }, now: number, scale: Pick<Scale, "x" | "from" | "to">, turn: RowTurn | null): Edge | null {
  const start = own.start;
  let last = start;
  for (const event of own.events) last = Math.max(last, event.at);
  for (const hand of hands) last = Math.max(last, hand.to);
  if (isFinished(task.state)) {
    const end = own.end ?? last;
    return end < seen.from ? { side: "left", kind: task.state === "done" ? "done" : "stopped", at: end, go: [start, end] } : start > seen.to ? { side: "right", kind: "starts", at: start, go: [start, end] } : null;
  }
  if (start > seen.to) return { side: "right", kind: "starts", at: start, go: [start, Math.min(now, last)] };
  if (task.state === "todo" && !hands.length) return { side: "left", kind: "todo", at: start, go: [start, now] };
  // What the turn waits on: its edge note takes over only when the whole glyph has left the view.
  if (turn && scale.x(turn.at) + 9 <= scale.x(seen.from)) return { side: "left", kind: "turn", turn };
  const shown = hands.some((hand) => overlaps(hand, seen)) || marks.some(({ event }) => event.at >= seen.from && event.at <= seen.to)
    || waits.some((wait) => overlaps(wait, seen));
  if (shown) return null;
  if (last >= seen.from) return null;
  // A turn's mark that a fold holds at the screen's edge is still the row's note, not its last movement.
  return turn && turn.at < seen.from ? { side: "left", kind: "turn", turn }
    : { side: "left", kind: "quiet", at: last, go: [Math.max(start, last - 3_600_000), last] };
}


/**
 * The edge's note, with the state icon the title column uses, on the row's ground so the line under it does not run through.
 * The icon says the state, so the row writes only its time; the state's word stays in what is heard and pointed at.
 */
function EdgeNote({ edge, x, y, clock, form, onGo }: { edge: Exclude<Edge, { kind: "turn" }>; x: number; y: number; clock: (at: number) => string;
  form: EdgeForm; onGo: () => void }) {
  const { t } = useTranslation("tree");
  const state = edge.kind === "done" || edge.kind === "stopped" || edge.kind === "todo" ? edge.kind : null;
  const left = edge.side === "left";
  const time = clock(edge.at);
  // Alone (beside a state icon, or as the whole quiet note) the time is a label: "Yesterday 16:51".
  const label = capitalized(time);
  const since = t("timeView.edge.since", { time });
  const heard = edge.kind === "done" ? t("timeView.edge.done", { time })
    : edge.kind === "stopped" ? t("timeView.edge.stopped", { time })
    : edge.kind === "todo" ? t("timeView.edge.todo", { time })
    : edge.kind === "quiet" ? label
    : since;
  const words = form === "icon" ? "" : edge.kind === "todo" && form === "since" ? since : state || form === "time" ? label : heard;
  // At the left edge the words start where every left note's do, past its icon or, on a quiet row, its "‹".
  const text = left ? words : `${words} ›`;
  const textX = left ? x + 15 : x;
  const textW = wordsW(text, textScale());
  const mark = cn("text-xs tabular-nums group-hover/edge:fill-ink group-focus-visible/edge:fill-ink", ROW_GROUND.stroke,
    state ? "fill-trail" : "fill-muted");
  return <EdgeLayer><StripPress onPress={onGo} attributes={{ "data-edge": edge.kind }} className="group/edge">
    <title>{t("timeView.edge.go", { note: heard })}</title>
    <EdgeGround from={left ? x - 8 : textX - textW - 4} to={left ? textX + textW + 4 : x + 8} y={y} />
    {state && <StateIcon state={state} x={x} y={y - 6} width={12} height={12} />}
    {left && !state && <text x={x + 6} y={y + 3.5} textAnchor="middle" strokeWidth={EDGE_HALO} paintOrder="stroke" strokeLinejoin="round"
      className={mark}>‹</text>}
    {text && <text x={textX} y={y + 3.5} textAnchor={left ? "start" : "end"} strokeWidth={EDGE_HALO} paintOrder="stroke" strokeLinejoin="round"
      className={mark}>{text}</text>}
  </StripPress></EdgeLayer>;
}

/**
 * Whether a list row stands in the home list's Done section, by the home list's own rule (contract/home): a listed (active)
 * task right below its project, neither held nor waiting on the user, whose own state is finished.
 */
export function doneRow(task: Pick<Task, "kind" | "parent" | "hold" | "ball" | "baseState"> | undefined): boolean {
  return !!task && task.kind === "task" && task.parent === null && !task.hold
    && userTurn(task.ball) === null && isFinished(task.baseState);
}
