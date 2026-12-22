import { Fragment, memo, useId, useLayoutEffect, useMemo, useRef, type Ref, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { DisclosureBody } from "@/components/ui/disclosure";
import { Seg } from "@/components/ui/tabs";
import { TaskId } from "@/components/ui/task-id";
import { TONE, stateWord, taskLook } from "@/components/ui/tone";
import { useConnection } from "@/data/connection";
import { useTaskExists } from "@/data/queries";
import { useOfflineShown } from "@/data/reach";
import { isDatedRead } from "@/data/read-model";
import type { Task } from "@/data/types";
import type { TaskSection } from "@/domain/tasks";
import { TodayMarks } from "@/features/analysis/TodayMarks";
import { AutomationAttentionRows } from "@/features/automations/AttentionRows";
import { useOverdueCount } from "@/features/people/labels";
import { useWaitedWord } from "@/features/reader/StartOrder";
import { ListScroll } from "@/features/shell/ListScroll";
import { drawnTaskIds, useListNavigationSource } from "@/features/tree/list-navigation";
import {
  type HomeRow,
  type Listed,
  openListedTask,
  PageTail,
  sectionName,
  sectionTops,
  useListedRow,
  useListedTasks,
  useWaitingCount,
} from "@/features/tree/listed-tasks";
import { MadeByMark } from "@/features/tree/MadeByMark";
import { PullMark, usePullToRefresh } from "@/features/tree/pull-refresh";
import { ROW_CONTROLS } from "@/features/tree/row-press";
import { RowProjectTile } from "@/features/tree/RowProjectTile";
import {
  AwaitedNote,
  ReportTime,
  RowKindWord,
  RunningRuns,
  StatusNotes,
  StatusTime,
  WaitedNote,
} from "@/features/tree/RowStatus";
import { type Day, FIRST_DOING, useDayWords } from "@/features/tree/section-fold";
import { DisclosureButton, DisclosureLabel, SectionHead } from "@/features/tree/SectionHead";
import { SentArc, SentWord } from "@/features/tree/SentArc";
import { ShelvedRow } from "@/features/tree/ShelvedRow";
import { HeadingAgents, HeadingTokenSpeed, RowTokenSpeed } from "@/features/tree/token-speed";
import { useWidthBucket } from "@/lib/element-width";
import { useListMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { type TaskList, useViewStore } from "@/state/view-store";
import { ArrivalGlow, ArrivalStatus, type Joined, useListArrival } from "./ChatArrival";

/** Layout tier derived from the list's own width: telemetry density and touch spacing. */
export type ListWidthTier = "stacked" | "compact" | "wide";

export const DEFAULT_LIST_WIDTH = 520;

const OTHER_SECTIONS = ["awaited", "todo", "held", "done"] as const;
type OtherSection = (typeof OTHER_SECTIONS)[number];

function listWidthTier(width: number): ListWidthTier {
  return width < 400 ? "stacked" : width < 430 ? "compact" : "wide";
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
 * - Shared `Seg` mode switcher directly above the list it controls (`Waiting for you` | `Others`).
 * - Zero horizontal section indentation: headings, day shelves, and two-line micro-grid rows align on one rail.
 * - Compositor-only motion: `DisclosureBody` owns folds, CSS `motion-rise` owns mode switches, `AnimatedRows` owns live row moves.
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

  const stacked = widthTier === "stacked";
  const compactSpeed = widthTier !== "wide";

  const { home, index, closedCounts, reviewDays, openSections, toggleSection, bySection, finished, finishedRead } =
    useListedTasks(mode);
  const scrollRoot = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const initialMode = useRef(mode);
  const modeSwitched = useRef(false);
  if (mode !== initialMode.current) modeSwitched.current = true;
  useLayoutEffect(() => { if (scrollRoot.current) scrollRoot.current.scrollTop = 0; }, [mode]);

  const workingTops = useMemo(() => sectionTops(bySection.doing, index), [bySection.doing, index]);
  const visibleOthers = useMemo(
    () => OTHER_SECTIONS.filter((sec) => (sec === "done" ? closedCounts.finished > 0 : bySection[sec].length > 0)),
    [bySection, closedCounts.finished],
  );
  const activeReviewDays = useMemo(
    () => reviewDays.days.filter((day) => day.rows.length > 0),
    [reviewDays.days],
  );
  const earlierOpen = openSections["review/earlier"];
  const navigation = useMemo(() => {
    const nodes: Listed[] = [];
    if (openSections.doing) nodes.push(...openSections["doing/rest"] ? bySection.doing : bySection.doing.slice(0, FIRST_DOING));
    if (mode === "other") {
      for (const section of visibleOthers) if (openSections[section]) nodes.push(...bySection[section]);
    } else {
      const earlierDays = earlierOpen ? reviewDays.earlier?.days ?? [] : [];
      for (const day of [...activeReviewDays, ...earlierDays]) nodes.push(...day.rows);
    }
    return { ids: drawnTaskIds({ nodes }), open: openListedTask };
  }, [mode, visibleOthers, openSections, bySection, activeReviewDays, earlierOpen, reviewDays.earlier]);
  useListNavigationSource(navigation);

  const otherCount =
    home.counts.awaited + home.counts.todo + home.counts.held + closedCounts.finished + closedCounts.shelved;

  return (
    <div
      data-inbox-task-list={mode}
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
        className={overlaid ? "overscroll-y-none" : "pb-(--inbox-sp-4)"}
      >
        <div ref={sheet} className="relative">
          {overlaid && <ListPull scroll={scrollRoot} sheet={sheet} />}
          <DoingSection
            rows={bySection.doing}
            todo={bySection.todo}
            tasks={index.byId}
            workingTops={workingTops}
            open={openSections.doing}
            restOpen={openSections["doing/rest"]}
            compactSpeed={compactSpeed}
            onToggle={() => toggleSection("doing")}
            onToggleRest={() => toggleSection("doing/rest")}
          />
          <div data-inbox-mode-bar className="flex flex-none items-center">
            <Seg
              size="sm"
              label={t("inbox.view.inbox")}
              value={mode}
              onChange={setListMode}
              items={[
                ["inbox", sectionName(tt, "review"), waitingCount],
                ["other", t("inbox.otherHeading"), otherCount],
              ]}
              className="gap-(--inbox-sp-1)"
            />
          </div>
          <div
            key={mode}
            data-inbox-view={mode}
            data-view-enter={modeSwitched.current ? "switch" : "initial"}
          >
            {mode === "other" ? (
              <OtherView
                sections={visibleOthers}
                bySection={bySection}
                openSections={openSections}
                closedCounts={closedCounts}
                finished={finished}
                finishedRead={finishedRead}
                dated={isDatedRead(finishedRead.assessment)}
                scrollRoot={scrollRoot}
                compactSpeed={compactSpeed}
                onToggle={toggleSection}
              />
            ) : (
              <InboxView
                stacked={stacked}
                waitingCount={waitingCount}
                activeDays={activeReviewDays}
                earlier={reviewDays.earlier}
                earlierOpen={earlierOpen}
                compactSpeed={compactSpeed}
                onToggleEarlier={() => toggleSection("review/earlier")}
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
  todo,
  tasks,
  workingTops,
  open,
  restOpen,
  compactSpeed,
  onToggle,
  onToggleRest,
}: {
  rows: readonly Listed[];
  workingTops: readonly Task[];
  todo: readonly Listed[];
  tasks: ReadonlyMap<string, Task>;
  open: boolean;
  restOpen: boolean;
  compactSpeed: boolean;
  onToggle: () => void;
  onToggleRest: () => void;
}) {
  const { t: tt } = useTranslation("tree");
  const head = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useListMotion(body, [rows]);
  const { card, arrival } = useListArrival({ doing: rows, todo }, tasks, open);
  if (rows.length === 0) return null;
  const rest = rows.slice(FIRST_DOING);
  const list = { arrival: open ? arrival : null, section: "doing", dated: false, compactSpeed } as const;
  /** Folding what starts above the view would carry the pressed control away: the list goes back to the card's top first. */
  const foldInView = (start: number | undefined) => {
    if (start === undefined || !head.current || start >= head.current.getBoundingClientRect().bottom) return;
    const scroll = head.current.closest("[data-inbox-list-scroll]");
    if (scroll) scroll.scrollTop -= head.current.offsetTop;
  };
  return (
    <section data-inbox-section="doing">
      <div ref={card} data-inbox-doing-card data-fold-surface="" data-open={open || undefined}>
        <div
          ref={head}
          data-section="doing"
          data-inbox-doing-head
          className={cn("flex items-center", open && "gap-(--inbox-sp-1)")}
        >
          <DisclosureButton
            data-inbox-doing-toggle
            name={sectionName(tt, "doing")}
            count={rows.length}
            open={open}
            onToggle={() => { if (open) foldInView(body.current?.getBoundingClientRect().top); onToggle(); }}
            quiet
            truncate
            className="min-w-0 flex-1 gap-(--inbox-sp-3)"
          >
            {!open && arrival && <>
              <ArrivalStatus key={arrival.task.id} arrival={arrival} heading />
              <ArrivalGlow arrival={arrival} />
            </>}
            {workingTops.length > 0 && (
              <span className="ms-auto flex min-w-0 flex-none items-baseline gap-(--inbox-sp-3)">
                <HeadingAgents tops={workingTops} />
                {!open && <HeadingTokenSpeed tops={workingTops} compact={compactSpeed} folded />}
              </span>
            )}
          </DisclosureButton>
          {/* Expanded speed includes the interactive SpeedHelp button, so it sits beside rather than inside DisclosureButton. */}
          {open && workingTops.length > 0 && (
            <span data-inbox-doing-speed className="flex flex-none items-baseline">
              <HeadingTokenSpeed tops={workingTops} compact={compactSpeed} />
            </span>
          )}
        </div>
        <DisclosureBody open={open} release>
          <div ref={body} data-inbox-doing-body>
            <TaskRows rows={rows.slice(0, FIRST_DOING)} {...list} />
            {rest.length > 0 && <>
              <DisclosureBody open={restOpen} release>
                <TaskRows rows={rest} {...list} />
              </DisclosureBody>
              <RestToggle rest={rest} open={restOpen} onToggle={() => { if (restOpen) foldInView(body.current?.firstElementChild?.getBoundingClientRect().bottom); onToggleRest(); }} />
            </>}
          </div>
        </DisclosureBody>
      </div>
    </section>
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
      className="w-full gap-(--inbox-sp-2)"
    >
      {!open && overdue > 0 && <span className="text-ink tabular-nums">{t("home.restOverdue", { count: overdue })}</span>}
    </DisclosureButton>
  );
}

/** Waiting-for-you view: active days open by default, older days behind a compositor-animated disclosure. */
function InboxView({
  stacked,
  waitingCount,
  activeDays,
  earlier,
  earlierOpen,
  compactSpeed,
  onToggleEarlier,
}: {
  stacked: boolean;
  waitingCount: number;
  activeDays: readonly Day<Listed>[];
  earlier: { count: number; days: Day<Listed>[] } | null;
  earlierOpen: boolean;
  compactSpeed: boolean;
  onToggleEarlier: () => void;
}) {
  const { t: tt } = useTranslation("tree");
  const showDayCounts = activeDays.length > 1 || Boolean(earlier);
  return (
    <section data-inbox-section="review">
      <AutomationAttentionRows stacked={stacked} />
      {waitingCount === 0 ? (
        <p data-inbox-empty-review className="m-0 text-(length:--inbox-fs-meta)/[var(--inbox-lh-meta)] text-soft">
          {tt("home.turnNone")}
        </p>
      ) : (
        <>
          {activeDays.map((day) => (
            <Fragment key={day.key}>
              <DayLine day={day} count={showDayCounts ? day.rows.length : undefined} />
              <AnimatedRows rows={day.rows} section="review" dated={false} compactSpeed={compactSpeed} />
            </Fragment>
          ))}
          {earlier && (
            <div data-inbox-earlier>
              <DayLine count={earlier.count} fold={{ open: earlierOpen, onToggle: onToggleEarlier }} />
              <DisclosureBody open={earlierOpen} release>
                <div data-inbox-earlier-body>
                  {earlier.days.map((day) => (
                    <Fragment key={day.key}>
                      <DayLine day={day} />
                      <AnimatedRows rows={day.rows} section="review" dated={false} compactSpeed={compactSpeed} />
                    </Fragment>
                  ))}
                </div>
              </DisclosureBody>
            </div>
          )}
        </>
      )}
    </section>
  );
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
  compactSpeed,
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
  compactSpeed: boolean;
  onToggle: (section: OtherSection) => void;
}) {
  const { t } = useTranslation("ui");
  const { t: tt } = useTranslation("tree");
  return (
    <div data-inbox-other-sections>
      {sections.length === 0 && !closedCounts.shelved ? (
        <p className="m-0 px-(--inbox-sp-4) py-(--inbox-sp-8) text-center text-(length:--inbox-fs-body)/[var(--inbox-lh-body)] text-soft">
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
                <div data-inbox-section-body>
                  <AnimatedRows rows={items} section={sec} dated={sec === "done" && dated} compactSpeed={compactSpeed} />
                  {sec === "done" && <PageTail page={finished} read={finishedRead} root={scrollRoot} />}
                </div>
              </DisclosureBody>
            </section>
          );
        })
      )}
      {closedCounts.shelved > 0 && (
        <ul data-inbox-shelved-list className="m-0 list-none p-0">
          <ShelvedRow />
        </ul>
      )}
    </div>
  );
}

/** Open-section row list with its own `useListMotion` owner, separate from `DisclosureBody` folds and mode switches. */
function AnimatedRows(props: TaskRowsProps) {
  const listRef = useRef<HTMLUListElement>(null);
  useListMotion(listRef, [props.rows]);
  return <TaskRows ref={listRef} {...props} />;
}

type TaskRowsProps = {
  arrival?: Joined | null;
  rows: readonly Listed[];
  section: TaskSection;
  dated: boolean;
  compactSpeed: boolean;
};

function TaskRows({ ref, rows, section, dated, compactSpeed, arrival }: TaskRowsProps & { ref?: Ref<HTMLUListElement> }) {
  return (
    <ul ref={ref} data-inbox-rows={section} className="m-0 flex list-none flex-col p-0">
      {rows.map(({ task, row }) => (
        <InboxTaskRow
          key={task.id}
          arrival={arrival?.task.id === task.id ? arrival : undefined}
          task={task}
          row={row}
          dated={!row && dated}
          section={section}
          compactSpeed={compactSpeed}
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

/**
 * A day's heading on the waiting canvas, flush-left on the shared rail with a quiet editorial hairline shelf.
 * The Earlier fold reuses `DisclosureButton` so every collapsible heading in the list shares one component.
 */
function DayLine({ day, count, fold }: { day?: Day<Listed>; count?: number; fold?: { open: boolean; onToggle: () => void } }) {
  const { name, date } = useDayWords(day);
  const shownCount = count !== undefined && count > 0 ? count : undefined;
  return (
    <div data-inbox-day-line data-day-fold={fold ? "true" : undefined} className="flex items-center gap-(--inbox-sp-2)">
      {fold ? (
        <DisclosureButton
          data-list-fold="review/earlier"
          name={name}
          count={shownCount}
          open={fold.open}
          onToggle={fold.onToggle}
          quiet
        />
      ) : (
        <h3 className="m-0 flex min-w-0 flex-1 items-baseline gap-(--inbox-sp-2)">
          <DisclosureLabel name={name} count={shownCount} quiet />
          {date && (
            <span data-inbox-day-date className="ms-auto shrink-0 whitespace-nowrap tabular-nums">
              {date}
            </span>
          )}
        </h3>
      )}
    </div>
  );
}

/**
 * Unified two-line editorial task row across desktop and phone:
 * - Zero leading status icon and zero section indentation: title and line-2 metadata align flush with headings.
 * - An unread row's title is bold in the full ink until it is read, so nothing is added to the row; pending arc sits beside the time.
 * - Line 1: readable full-width task title + right-aligned time.
 * - Line 2: aligned micro-grid tracks for status word, quiet ID, project swatch + name, and right-aligned live telemetry.
 */
const InboxTaskRow = memo(function InboxTaskRow({
  task: rawTask,
  row,
  dated,
  section,
  compactSpeed,
  arrival,
}: {
  arrival?: Joined | null;
  task: Task;
  row: HomeRow | null;
  dated: boolean;
  section: TaskSection;
  compactSpeed: boolean;
}) {
  const { t } = useTranslation(["ui", "people"]);
  const { task, selected, progress, unread, rowProps, titleProps } = useListedRow({ task: rawTask, row, dated });
  const waited = useWaitedWord(task);
  const parentInView = useTaskExists(!dated ? task.parent : null, true);
  const metaId = useId();
  const timeId = useId();
  const titleRef = useRef<HTMLButtonElement>(null);

  const reviewTone = section === "review" && task.rowFacts.kind
    ? (taskLook(task).tone === "error" ? "error" : "turn")
    : null;
  const isStoppedDone = section === "done" && task.state === "stopped";

  return (
    <li
      {...rowProps}
      data-motion-key={task.id}
      data-picked={selected || undefined}
      className="relative isolate flex items-stretch"
    >
      {arrival && <ArrivalGlow arrival={arrival} />}
      <div
        data-row-label
        onClick={(event) => {
          const target = event.target as HTMLElement | null;
          if (!target?.closest(ROW_CONTROLS)) {
            titleRef.current?.focus({ preventScroll: true });
            openListedTask(task.id);
          }
        }}
        className="relative min-w-0 flex-1 cursor-pointer"
      >
        <div className="flex min-w-0 items-baseline gap-(--inbox-sp-3)">
          <button
            type="button"
            ref={titleRef}
            data-inbox-line-open
            {...titleProps}
            aria-describedby={`${metaId} ${timeId}`}
            className="min-w-0 flex-1 cursor-pointer truncate text-left after:absolute after:inset-0 after:content-['']"
          >
            <SentWord task={task} />
            <span data-inbox-row-title data-unread={unread || undefined} dir="auto">
              {task.title}
            </span>
          </button>
          <span id={timeId} data-inbox-row-time className="relative z-1 flex flex-none items-baseline gap-(--inbox-sp-1) text-xs tabular-nums">
            <SentArc task={task} />
            {arrival ? <ArrivalStatus arrival={arrival} /> : <StatusTime task={task} />}
          </span>
        </div>

        <div
          id={metaId}
          data-inbox-row-meta
          className="flex min-w-0 flex-nowrap items-baseline gap-x-(--inbox-sp-3) text-xs"
        >
          {reviewTone && (
            <span
              data-inbox-status-word={reviewTone}
              className={cn("inline-flex flex-none items-baseline gap-(--inbox-sp-1) font-medium", TONE[reviewTone])}
            >
              <RowKindWord task={task} />
            </span>
          )}
          {isStoppedDone && (
            <span data-inbox-status-word="stopped" className="flex-none font-medium text-stopped">
              {stateWord("stopped", t)}
            </span>
          )}
          <span data-inbox-row-id className="flex-none tabular-nums">
            {parentInView && `${task.parent} › `}<TaskId data-row-own-id id={task.id} />
          </span>
          <RowProjectTile project={task.projectId} />
          {section === "awaited" && <AwaitedNote task={task} />}
          {progress && (
            <span data-row-progress className="flex-none tabular-nums">
              {t("people:line.children", progress)}
            </span>
          )}
          <WaitedNote waited={waited} />
          <StatusNotes task={task} />
          <MadeByMark task={task} />
          {section === "doing" && (
            <span
              data-inbox-doing-meta
              className={cn(
                "relative z-1 ms-auto flex flex-none items-baseline",
                compactSpeed ? "gap-x-(--inbox-sp-2)" : "gap-x-(--inbox-sp-3)",
              )}
            >
              <ReportTime task={task} />
              {!arrival && <RunningRuns task={task} className="justify-end" />}
              <RowTokenSpeed task={task} inline={compactSpeed} />
            </span>
          )}
        </div>
      </div>
    </li>
  );
});
