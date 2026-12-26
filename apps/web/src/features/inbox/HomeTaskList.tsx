import { type DependencyList, Fragment, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { DisclosureBody } from "@/components/ui/disclosure";
import { ReadFailure } from "@/components/ui/loadable";
import { NewDot } from "@/components/ui/new-mark";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { Seg } from "@/components/ui/tabs";
import { useConnection } from "@/data/connection";
import { useOfflineShown } from "@/data/reach";
import { useTaskIndex, useWorkspaceInfo } from "@/data/queries";
import { isDatedRead } from "@/data/read-model";
import type { Task } from "@/data/types";
import type { TaskSection } from "@/domain/tasks";
import { TodayMarks } from "@/features/analysis/TodayMarks";
import { completionTaken } from "@/features/coordinator/sent-mark";
import { AutomationAttentionRows } from "@/features/automations/AttentionRows";
import { type AutomationResult, openResult, ResultRow, useAutomationResults } from "@/features/automations/ResultRow";
import { useOverdueCount } from "@/features/people/labels";
import { ListScroll } from "@/features/shell/ListScroll";
import { drawnTaskIds, useListNavigationSource } from "@/features/tree/list-navigation";
import {
  openListedTask,
  PageTail,
  sectionName,
  sectionTops,
  useListedTasks,
  useWaitingCount,
} from "@/features/tree/listed-tasks";
import { PullMark, usePullToRefresh } from "@/features/tree/pull-refresh";
import { type Day, FIRST_DOING, useDayWords } from "@/features/tree/section-fold";
import { DisclosureButton, DisclosureLabel, SectionHead } from "@/features/tree/SectionHead";
import { ShelvedRow } from "@/features/tree/ShelvedRow";
import { type Listed, waitingKey } from "@/features/tree/waiting";
import { HeadingAgents, HeadingTokenSpeed } from "@/features/tree/token-speed";
import { useWidthBucket } from "@/lib/element-width";
import { useListMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { type TaskList, useNarrow, useViewStore } from "@/state/view-store";
import { NextSteps, useNextSteps } from "@/features/guide/learn";
import { HeadingArrival, useChatArrivals } from "./ChatArrival";
import { TaskGroupRow } from "./TaskGroupRow";
import { TaskRow } from "./TaskRow";

/** Layout tier derived from the list's own width. */
export type ListWidthTier = "stacked" | "wide";

export const DEFAULT_LIST_WIDTH = 520;

const OTHER_SECTIONS = ["awaited", "todo", "held", "done"] as const;
type OtherSection = (typeof OTHER_SECTIONS)[number];

function listWidthTier(width: number): ListWidthTier {
  return width < 400 ? "stacked" : "wide";
}

/**
 * Observe a column's content width via the shared width-bucket owner and map it to one ListWidthTier.
 * Owned once per screen by the persistent column (LeftColumn on desktop, PhoneWorkbench on phone).
 */
export function useListWidthTier(
  ref: RefObject<HTMLElement | null>,
  { initialWidth = DEFAULT_LIST_WIDTH }: { initialWidth?: number } = {},
): ListWidthTier {
  return useWidthBucket(ref, listWidthTier, { initialWidth, ignoreZero: true });
}

/**
 * Waiting-first, icon-free, single-rail task list for desktop and phone:
 * - Top collapsible In progress live telemetry drawer (`DisclosureBody` + `data-fold-surface`) with aligned tracks.
 * - Shared `Seg` mode switcher directly above the list it controls (`Waiting for you` | `Automations` | `Others`).
 * - Zero horizontal section indentation: headings, day shelves, and two-line micro-grid rows align on one rail.
 * - Compositor-only motion: `DisclosureBody` owns folds, CSS `motion-rise` owns mode switches, `useListMotion` owns live row moves.
 */
export function HomeTaskList({ mode, overlaid = false, widthTier }: {
  mode: TaskList;
  overlaid?: boolean;
  widthTier: ListWidthTier;
}) {
  const { t } = useTranslation("ui");
  const { t: tt } = useTranslation("tree");
  const waitingCount = useWaitingCount();
  const setListMode = useViewStore((state) => state.setList);
  const results = useAutomationResults();

  const stacked = widthTier === "stacked";

  const { home, index, closedCounts, reviewDays, openRows, toggleRow, openSections, toggleSection, bySection, finished, finishedRead } =
    useListedTasks(mode);
  const scrollRoot = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const initialMode = useRef(mode);
  const modeSwitched = useRef(false);
  if (mode !== initialMode.current) modeSwitched.current = true;
  useLayoutEffect(() => { if (scrollRoot.current) scrollRoot.current.scrollTop = 0; }, [mode]);
  const arrival = useChatArrivals(scrollRoot, bySection, openSections.doing);

  const workingTops = useMemo(() => sectionTops(bySection.doing, index), [bySection.doing, index]);
  const visibleOthers = useMemo(
    () => OTHER_SECTIONS.filter((sec) => (sec === "done" ? closedCounts.finished > 0 : bySection[sec].length > 0)),
    [bySection, closedCounts.finished],
  );
  const navigation = useMemo(() => {
    const nodes: Listed[] = [];
    if (openSections.doing) nodes.push(...openSections["doing/rest"] ? bySection.doing : bySection.doing.slice(0, FIRST_DOING));
    if (mode === "automations") {
      const drawn = new Map(results.days?.flatMap(day => day.rows).map(result => [result.automation.id, result]));
      return { ids: [...drawnTaskIds({ nodes }), ...drawn.keys()],
        open: (id: string) => { const result = drawn.get(id); if (result) openResult(result); else openListedTask(id); } };
    }
    if (mode === "other") {
      for (const section of visibleOthers) if (openSections[section]) nodes.push(...bySection[section]);
    } else {
      // A folded row's tasks too: going on to one of them opens it, so none that waits is passed over.
      for (const day of reviewDays) nodes.push(...day.rows.flat());
    }
    return { ids: drawnTaskIds({ nodes }), open: openListedTask };
  }, [mode, visibleOthers, openSections, bySection, reviewDays, results.days]);
  useListNavigationSource(navigation);

  const otherCount =
    home.counts.awaited + home.counts.todo + home.counts.held + closedCounts.finished + closedCounts.shelved;

  return (
    <div
      data-inbox-task-list={mode}
      data-inbox-list
      data-width-tier={widthTier}
      data-inbox-controls
      className="flex min-h-0 flex-1 flex-col animate-read-appearance"
    >
      <ListScroll
        ref={scrollRoot}
        overlaid={overlaid}
        fade={overlaid ? "start" : "both"}
        data-inbox-list-scroll
        tabIndex={overlaid ? 0 : undefined}
        // A row the keyboard brings into view stops below the stuck In progress heading.
        className={cn("has-data-inbox-doing-body:scroll-pt-[calc(var(--bar-h,0px)+var(--header-h))]", overlaid ? "overscroll-y-none" : "pb-4")}
      >
        <div ref={sheet} className="relative">
          {overlaid && <ListPull scroll={scrollRoot} sheet={sheet} />}
          <DoingSection
            rows={bySection.doing}
            arrival={arrival}
            workingTops={workingTops}
            open={openSections.doing}
            restOpen={openSections["doing/rest"]}
            onToggle={() => toggleSection("doing")}
            onToggleRest={() => toggleSection("doing/rest")}
          />
          <div data-inbox-mode-bar className="mb-3 flex flex-none items-center">
            <Seg
              place
              label={t("inbox.view.inbox")}
              value={mode}
              onChange={setListMode}
              items={[
                ["inbox", sectionName(tt, "review"), waitingCount],
                ["automations", t("inbox.view.automations"), results.unread ? <NewDot role="img" aria-label={t("automations:results.unreadMark")} /> : undefined],
                ["other", t("inbox.otherHeading"), otherCount],
              ]}
              className="gap-1"
            />
          </div>
          <div
            key={mode}
            data-inbox-view={mode}
            data-view-enter={modeSwitched.current ? "switch" : "initial"}
          >
            {mode === "automations" ? <ResultsView {...results} /> : mode === "other" ? (
              <OtherView
                sections={visibleOthers}
                bySection={bySection}
                openSections={openSections}
                closedCounts={closedCounts}
                finished={finished}
                finishedRead={finishedRead}
                dated={isDatedRead(finishedRead.assessment)}
                scrollRoot={scrollRoot}
                onToggle={toggleSection}
              />
            ) : (
              <InboxView
                stacked={stacked}
                waitingCount={waitingCount}
                days={reviewDays}
                openRows={openRows}
                onToggleRow={toggleRow}
              />
            )}
          </div>
        </div>
      </ListScroll>
    </div>
  );
}

/**
 * Collapsible In progress telemetry drawer with `data-fold-surface` so card border, rows, and tabs glide together. Its
 * heading stays in view over its rows, and only the first FIRST_DOING rows show until the rest is opened.
 */
function DoingSection({
  rows,
  arrival,
  workingTops,
  open,
  restOpen,
  onToggle,
  onToggleRest,
}: {
  rows: readonly Listed[];
  workingTops: readonly Task[];
  arrival: ReturnType<typeof useChatArrivals>;
  open: boolean;
  restOpen: boolean;
  onToggle: () => void;
  onToggleRest: () => void;
}) {
  const { t: tt } = useTranslation("tree");
  // The last row leaving takes the card with it: closing, the card still holds that row.
  const held = useRef(rows);
  if (rows.length) held.current = rows;
  const shown = held.current;
  return (
    <DisclosureBody open={rows.length > 0} release>
      <section data-inbox-section="doing" className="pb-4">
        <div data-inbox-doing-card data-fold-surface="" data-open={open || undefined}>
          <div
            data-section="doing"
            data-inbox-doing-head
            data-fold-stuck=""
            className="flex items-center"
          >
            <DisclosureButton
              data-inbox-doing-toggle
              name={sectionName(tt, "doing")}
              count={shown.length}
              open={open}
              onToggle={onToggle}
              quiet
              truncate
              className="min-w-0 flex-1 gap-3"
            >
              {!open && arrival && <HeadingArrival key={arrival.task.id} arrival={arrival} />}
              {workingTops.length > 0 && (
                <span className="ms-auto flex min-w-0 flex-none items-baseline gap-2">
                  <HeadingAgents tops={workingTops} />
                  {!open && <HeadingTokenSpeed tops={workingTops} folded />}
                </span>
              )}
            </DisclosureButton>
            {/* Expanded speed includes the interactive SpeedHelp button, so it sits beside rather than inside DisclosureButton. */}
            {open && workingTops.length > 0 && (
              <span data-inbox-doing-speed className="flex flex-none items-baseline empty:hidden">
                <HeadingTokenSpeed tops={workingTops} />
              </span>
            )}
          </div>
          <DisclosureBody open={open} swap={`${shown.length}`} release scrollBack={scrollBack}>
            <DoingRows rows={shown} restOpen={restOpen} onToggleRest={onToggleRest} />
          </DisclosureBody>
          <div data-surface-lining aria-hidden="true"><div data-fold-stuck="" /></div>
        </div>
      </section>
    </DisclosureBody>
  );
}

/** Folding what starts above the list's clear edge ends there, so the pressed control stays in sight, also below the phone's bar as it returns. */
function scrollBack(fold: HTMLElement) {
  const scroll = fold.closest("[data-inbox-list-scroll]");
  if (!scroll) return 0;
  const start = fold.getBoundingClientRect().top;
  const hidden = scroll.getBoundingClientRect().top + (parseFloat(getComputedStyle(scroll).scrollPaddingBlockStart) || 0) - start;
  if (hidden <= 1) return 0;
  scroll.scrollTop -= hidden;
  return fold.getBoundingClientRect().top - start;
}

/** The In progress rows, the first ones and the rest, moving as one list. */
function DoingRows({ rows, restOpen, onToggleRest }: {
  rows: readonly Listed[];
  restOpen: boolean;
  onToggleRest: () => void;
}) {
  const body = useRef<HTMLDivElement>(null);
  useTaskListMotion(body, [rows]);
  const rest = rows.slice(FIRST_DOING);
  const list = { section: "doing", dated: false } as const;
  return (
    <div ref={body} data-inbox-doing-body className="relative">
      <TaskRows rows={rows.slice(0, FIRST_DOING)} {...list} />
      {rest.length > 0 && <>
        <DisclosureBody open={restOpen} release scrollBack={scrollBack}>
          {/* The same step as between rows; inside the fold, so it closes with them. */}
          <div className="pt-0.5"><TaskRows rows={rest} {...list} /></div>
        </DisclosureBody>
        <RestToggle rest={rest} open={restOpen} onToggle={onToggleRest} />
      </>}
    </div>
  );
}

/** Under the In progress rows: opens the rest, or folds it again. Folded, it says how many of them are past their expected report. */
function RestToggle({ rest, open, onToggle }: { rest: readonly Listed[]; open: boolean; onToggle: () => void }) {
  const { t } = useTranslation("tree");
  const overdue = useOverdueCount(useMemo(() => rest.map(({ task }) => task.id), [rest]));
  return (
    <DisclosureButton
      data-inbox-doing-rest
      data-motion-key="doing/rest"
      name={open ? t("home.restFold", { count: FIRST_DOING }) : t("home.rest", { count: rest.length })}
      open={open}
      onToggle={onToggle}
      quiet
      className="w-full gap-2"
    >
      {!open && overdue > 0 && <span className="text-ink tabular-nums">{t("home.restOverdue", { count: overdue })}</span>}
    </DisclosureButton>
  );
}

/** Waiting-for-you view: every day that holds a row, under its heading. */
function InboxView({
  stacked,
  waitingCount,
  days,
  openRows,
  onToggleRow,
}: {
  stacked: boolean;
  waitingCount: number;
  days: readonly Day<Listed[]>[];
  openRows: ReadonlySet<string>;
  onToggleRow: (key: string) => void;
}) {
  const { t: tt } = useTranslation("tree");
  // A phone has no column beside the list: the next steps stand after its rows.
  const next = useNextSteps(), narrow = useNarrow();
  // A lone day's count would only repeat the mode bar's.
  const showDayCounts = days.length > 1;
  // One owner for every day: a row or a day leaving closes up all that stands below it, its headings too.
  const list = useRef<HTMLElement>(null);
  useTaskListMotion(list, [days]);
  return (
    <section ref={list} data-inbox-section="review" className="relative">
      <AutomationAttentionRows stacked={stacked} />
      {waitingCount === 0 ? (
        <p data-motion-key="none" className="m-0 px-pane py-3 text-xs text-soft">
          {tt("home.turnNone")}
        </p>
      ) : (
        days.map((day) => (
          <Fragment key={day.key}>
            <DayLine day={day} count={showDayCounts ? day.rows.flat().length : undefined} />
            <ul data-inbox-rows="review" className="flex list-none flex-col gap-0.5 p-0">
              {day.rows.map((tasks) => {
                const [{ task, row }] = tasks as [Listed, ...Listed[]];
                if (tasks.length === 1) return <TaskRow key={task.id} task={task} row={row} dated={false} section="review" />;
                const key = waitingKey(task);
                return <TaskGroupRow key={key} id={key} tasks={tasks} dated={day.at === null} open={openRows.has(key)} onToggle={onToggleRow}>
                  <TaskRows rows={tasks} section="review" dated={false} grouped />
                </TaskGroupRow>;
              })}
            </ul>
          </Fragment>
        ))
      )}
      {next && narrow && <div data-motion-key="next-steps" className="px-pane pt-3 pb-4"><NextSteps /></div>}
    </section>
  );
}

/** The automations' results, a row for each automation, by the day its latest one came. */
function ResultsView({ days, failed, retry }: { days: readonly Day<AutomationResult>[] | undefined; failed: unknown; retry: () => unknown }) {
  const { t } = useTranslation("automations");
  const list = useRef<HTMLElement>(null);
  useListMotion(list, [days]);
  if (!days) return failed ? <div className="px-pane py-2"><ReadFailure what={t("list.failed")} error={failed} retry={retry} /></div>
    : <RegionSkeleton shape="rows" />;
  return <section ref={list} data-inbox-section="automations" className="relative">
    {days.length === 0 && <p className="m-0 px-pane py-3 text-xs text-soft">{t("results.empty")}</p>}
    {days.map(day => <Fragment key={day.key}>
      <DayLine day={day} count={days.length > 1 ? day.rows.length : undefined} />
      <ul data-inbox-rows="automations" className="flex list-none flex-col gap-0.5 p-0">
        {day.rows.map(result => <ResultRow key={result.automation.id} result={result} dated={day.at === null} />)}
      </ul>
    </Fragment>)}
  </section>;
}

/** Secondary status sections (Waiting, Not started, Held, Finished) with smooth compositor folds. */
function OtherView({
  sections,
  bySection,
  openSections,
  closedCounts,
  finished,
  finishedRead,
  dated,
  scrollRoot,
  onToggle,
}: {
  sections: readonly OtherSection[];
  bySection: ReturnType<typeof useListedTasks>["bySection"];
  openSections: ReturnType<typeof useListedTasks>["openSections"];
  closedCounts: ReturnType<typeof useListedTasks>["closedCounts"];
  finished: ReturnType<typeof useListedTasks>["finished"];
  finishedRead: ReturnType<typeof useListedTasks>["finishedRead"];
  dated: boolean;
  scrollRoot: RefObject<HTMLDivElement | null>;
  onToggle: (section: OtherSection) => void;
}) {
  const { t } = useTranslation("ui");
  const { t: tt } = useTranslation("tree");
  // One owner for every section: a row crossing to another section moves there, and the headings and rows under either move with it.
  const list = useRef<HTMLDivElement>(null);
  useTaskListMotion(list, [bySection, closedCounts.finished, closedCounts.shelved]);
  return (
    <div ref={list} data-inbox-other-sections className="relative flex flex-col gap-6">
      {sections.length === 0 && !closedCounts.shelved ? (
        <p className="m-0 px-pane py-8 text-center text-base text-soft">
          {t("inbox.none")}
        </p>
      ) : (
        sections.map((sec) => {
          const items = bySection[sec];
          const isOpen = openSections[sec];
          const count = sec === "done" ? closedCounts.finished : items.length;
          return (
            <section key={sec} data-inbox-section={sec}>
              <SectionHead
                id={sec}
                variant="quiet"
                name={sectionName(tt, sec)}
                count={count}
                open={isOpen}
                onToggle={() => onToggle(sec)}
              >
                {sec === "done" && <span className="ms-auto flex flex-none items-center"><TodayMarks /></span>}
              </SectionHead>
              <DisclosureBody open={isOpen} release>
                <div className="pt-0.5">
                  <TaskRows rows={items} section={sec} dated={sec === "done" && dated} />
                  {sec === "done" && <PageTail page={finished} read={finishedRead} root={scrollRoot} />}
                </div>
              </DisclosureBody>
            </section>
          );
        })
      )}
      {closedCounts.shelved > 0 && <ShelvedRow />}
    </div>
  );
}

/** The list's moves; a task that goes because it was completed here is lit in the colour of done before the rows close up. */
function useTaskListMotion(box: RefObject<HTMLElement | null>, deps: DependencyList) {
  const { byId } = useTaskIndex();
  const root = useWorkspaceInfo(info => info.root);
  useListMotion(box, deps, undefined, undefined, { lights: key => !byId.has(key) && completionTaken(root, key) ? "var(--done)" : null });
}

type TaskRowsProps = {
  rows: readonly Listed[];
  section: TaskSection;
  dated: boolean;
  grouped?: boolean;
};

function TaskRows({ rows, section, dated, grouped }: TaskRowsProps) {
  return (
    <ul data-inbox-rows={section} className="flex list-none flex-col gap-0.5 p-0">
      {rows.map(({ task, row }) => (
        <TaskRow
          key={task.id}
          task={task}
          row={row}
          dated={!row && dated}
          section={section}
          grouped={grouped}
        />
      ))}
    </ul>
  );
}

/** A phone's pull to read the list again: it draws `sheet` down inside `scroll`, and its mark in the room it opens. */
function ListPull({ scroll, sheet }: { scroll: RefObject<HTMLDivElement | null>; sheet: RefObject<HTMLDivElement | null> }) {
  const mark = useRef<HTMLDivElement>(null);
  const offline = useOfflineShown();
  usePullToRefresh(scroll, sheet, mark, !offline, () => useConnection.getState().refresh());
  return <div className="relative h-0"><PullMark mark={mark} /></div>;
}

/** A day's heading, flush-left on the shared rail with a quiet editorial hairline shelf. */
function DayLine({ day, count }: { day: Day<unknown>; count?: number }) {
  const { name, date } = useDayWords(day);
  return (
    <div data-inbox-day-line data-motion-key={`day-${day.key}`} className="mx-pane mb-0.5 flex items-center gap-2 border-b border-line/75 pb-1 text-xs font-normal text-soft">
      <h3 className="m-0 flex min-w-0 flex-1 items-baseline gap-2 font-normal">
        <DisclosureLabel name={name} count={count} quiet />
        {date && (
          <span data-inbox-day-date className="ms-auto shrink-0 whitespace-nowrap tabular-nums">
            {date}
          </span>
        )}
      </h3>
    </div>
  );
}
