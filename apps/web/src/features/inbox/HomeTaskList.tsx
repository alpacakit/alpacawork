import { useConnection } from "@/data/connection";
import { useOfflineShown } from "@/data/reach";
import { ListScroll } from "@/features/shell/ListScroll";
import { PullMark, usePullToRefresh } from "@/features/tree/pull-refresh";
import { isDatedRead } from "@/data/read-model";
import { ShelvedRow } from "@/features/tree/ShelvedRow";
import { type Listed, type HomeRow, openListedTask, useListedRow, PageTail, sectionTops, sectionName, TASK_SECTION_MARK, useListedTasks, useWaitingCount } from "@/features/tree/listed-tasks";
import { Fragment, memo, useId, useLayoutEffect, useMemo, useRef, type ComponentProps, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { CapCentred, TextMark } from "@/components/ui/text-mark";
import { useTaskExists } from "@/data/queries";
import type { Task } from "@/data/types";
import { TodayMarks } from "@/features/analysis/TodayMarks";
import { AutomationAttentionRows } from "@/features/automations/AttentionRows";
import { drawnTaskIds, useListNavigationSource } from "@/features/tree/list-navigation";
import { MadeByMark } from "@/features/tree/MadeByMark";
import { ROW_CONTROLS } from "@/features/tree/row-press";
import { RowProjectTile } from "@/features/tree/RowProjectTile";
import { ReportTime, RowEnd, RowTime, RowTimeRoom } from "@/features/tree/RowStatus";
import { SECTION_MARK, SectionHead } from "@/features/tree/SectionHead";
import { useDayWords, type Day } from "@/features/tree/section-fold";
import { SentArc, SentWord } from "@/features/tree/SentArc";
import { HeadingAgents, HeadingSpeedUnit, HeadingTokenSpeed, RowTokenSpeed, SpeedLane } from "@/features/tree/token-speed";
import { cn } from "@/lib/utils";
import { useListMotion } from "@/lib/motion";
import { useWidthBucket } from "@/lib/element-width";
import { SPEED_LANE } from "@/state/screen-settings";
import { COUNT_HEADING, useCountHeadingsWatch } from "./list-counts";
import { useRunning } from "./use-running";
import { type InboxListMode, useInboxStore } from "./state";
import { TaskLine } from "./TaskLine";
import { inboxTip } from "./ui/tooltip";

/** A section's heading: main's SectionHead as one line. The space and the rule between sections are the stylesheet's. */
function InboxSectionHeading(props: Omit<ComponentProps<typeof SectionHead>, "className" | "first">) {
  return <SectionHead {...props} first compact className="w-full" />;
}

/** Layout tier derived from the list's own width: row layout and speed-column room. */
export type ListWidthTier = "stacked" | "compact" | "wide";

export const DEFAULT_LIST_WIDTH = 520;

export function listWidthTier(width: number): ListWidthTier {
  return width < 400 ? "stacked" : width < 430 ? "compact" : "wide";
}

/**
 * Observe a container's content width via the shared width-bucket owner and map it to one ListWidthTier.
 * Pass `active: false` when an ancestor already owns the tier so only one ResizeObserver runs for the list.
 */
export function useListWidthTier(
  ref: RefObject<HTMLElement | null>,
  { active = true, initialWidth = DEFAULT_LIST_WIDTH }: { active?: boolean; initialWidth?: number } = {},
): ListWidthTier {
  return useWidthBucket(ref, listWidthTier, { active, initialWidth, ignoreZero: true });
}

/**
 * The task list of the left column, the same one whichever view the middle shows. It stands on main's home-list
 * parts (SectionHead, the one-line row, the day lines):
 * - Inbox mode: In progress (folded: its heading with one blue square per working agent; opened: main's figures and rows),
 *   then one group of what waits for the person. A run that stopped and a result to judge stand there together by the
 *   day they came, latest first; each row's leading icon tells which it is. The list ends with the way to the others.
 * - Other mode: Waiting, Not started, On hold and Done.
 *
 * Every level is written one way: a section is its square, name and count, with its figures at the end of the line; a
 * day is its name and count, with its date at the end, in the column of the rows' times.
 */
export function HomeTaskList({ mode, overlaid = false, widthTier: givenTier }: {
  mode: InboxListMode;
  overlaid?: boolean;
  widthTier?: ListWidthTier;
}) {
  const { t } = useTranslation("ui");
  const { t: tt } = useTranslation("tree");
  const waitingCount = useWaitingCount();
  const setListMode = useInboxStore((state) => state.setListMode);
  useCountHeadingsWatch();

  // The list's own width decides the row layout and how much room the speed column gets.
  // When an ancestor (ListPane on desktop, PhoneWorkbench on phone) already measured the pane, reuse its tier.
  const containerRef = useRef<HTMLDivElement>(null);
  const measuredTier = useListWidthTier(containerRef, { active: givenTier === undefined });
  const tier = givenTier ?? measuredTier;
  const stacked = tier === "stacked";
  const compactSpeed = tier !== "wide";
  const speedLaneWidth = compactSpeed ? 44 : SPEED_LANE;

  const { home, index, closedCounts, reviewDays, openSections, toggleSection, bySection, finished, finishedRead } =
    useListedTasks(mode, setListMode);
  const { doing: doingOpen, "review/earlier": earlierOpen } = openSections;
  const scrollRoot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (scrollRoot.current) scrollRoot.current.scrollTop = 0; }, [mode]);
  const workingTops = useMemo(() => sectionTops(bySection.doing, index), [bySection.doing, index]);

  const visibleOthers = useMemo(() => (["awaited", "todo", "held", "done"] as const)
    .filter((sec) => sec === "done" ? closedCounts.finished > 0 : bySection[sec].length > 0),
    [bySection, closedCounts.finished]);
  const earlierDays = earlierOpen ? reviewDays.earlier?.days : undefined;
  const navigation = useMemo(() => {
    const nodes: Listed[] = [];
    if (mode === "other") {
      for (const section of visibleOthers) if (openSections[section]) nodes.push(...bySection[section]);
    } else {
      if (openSections.doing) nodes.push(...bySection.doing);
      if (openSections.review) {
        for (const day of [...reviewDays.days, ...(earlierDays ?? [])]) nodes.push(...day.rows);
      }
    }
    return { ids: drawnTaskIds({ nodes }), open: openListedTask };
  }, [mode, visibleOthers, openSections, bySection, reviewDays, earlierDays]);
  useListNavigationSource(navigation);
  useListMotion(scrollRoot, [navigation]);

  const otherCount =
    home.counts.awaited + home.counts.todo + home.counts.held + closedCounts.finished + closedCounts.shelved;

  const dated = isDatedRead(finishedRead.assessment);
  const rowsOf = (rows: readonly Listed[], timeApart = false) => (
    <ul className="m-0 list-none p-0">
      {rows.map(({ task, row }) => (
        <TodayTaskRow
          key={task.id}
          task={task}
          row={row}
          dated={!row && dated}
          stacked={stacked}
          timeApart={timeApart && !stacked}
          speedLaneWidth={speedLaneWidth}
          compactSpeed={compactSpeed}
        />
      ))}
    </ul>
  );

  const other = mode === "other";
  const back = other && (
    <div data-inbox-other-bar className="flex flex-none items-center gap-(--inbox-sp-2)">
      <button
        type="button"
        data-inbox-back-inbox
        onClick={() => setListMode("inbox")}
        className="flex cursor-pointer items-center gap-(--inbox-sp-1)"
      >
        <Icon name="left" className="size-(--inbox-list-icon)" />
        <span>{t("inbox.backToInbox")}</span>
      </button>
      <span data-inbox-list-name className="ms-auto flex min-w-0 items-baseline gap-(--inbox-sp-1)">
        <span className="truncate">{t("inbox.otherHeading")}</span>
        <span data-inbox-count className="tabular-nums">{otherCount}</span>
      </span>
    </div>
  );

  // Inbox mode
  const doingCount = bySection.doing.length;
  const doingShown = doingOpen && doingCount > 0;

  const content = other ? (
    <>
      {visibleOthers.length === 0 && !closedCounts.shelved ? (
        <p className="m-0 px-(--inbox-sp-4) py-(--inbox-sp-8) text-center text-(length:--inbox-fs-body)/[var(--inbox-lh-body)] text-soft">{t("inbox.none")}</p>
      ) : (
        visibleOthers.map((sec) => {
          const items = bySection[sec];
          const isOpen = openSections[sec];
          const count = sec === "done" ? closedCounts.finished : items.length;
          return (
            <section key={sec} data-inbox-section={sec}>
              <InboxSectionHeading
                id={sec}
                name={sectionName(tt, sec)}
                count={count}
                mark={TASK_SECTION_MARK[sec]}
                open={isOpen}
                onToggle={() => toggleSection(sec)}
              >
                {sec === "done" && <TodayMarks />}
              </InboxSectionHeading>
              {isOpen && rowsOf(items)}
              {isOpen && sec === "done" && <PageTail page={finished} read={finishedRead} root={scrollRoot} />}
            </section>
          );
        })
      )}
      {closedCounts.shelved > 0 && <ul className="m-0 list-none p-0"><ShelvedRow /></ul>}
    </>
  ) : (
    <>
      {/* In progress: one heading whether folded or opened, so the list keeps its place when it opens. */}
      <section data-inbox-section="doing">
        <InboxSectionHeading
          ref={COUNT_HEADING.working}
          id="doing"
          name={sectionName(tt, "doing")}
          count={doingCount}
          mark={doingCount > 0 ? TASK_SECTION_MARK.doing : SECTION_MARK.muted}
          {...(doingCount > 0 && { open: doingOpen, onToggle: () => toggleSection("doing") })}
          aside={
            doingShown && workingTops.length > 0 && (
              <>
                <SpeedLane width={speedLaneWidth} className={cn(compactSpeed && "pr-(--inbox-sp-3)")}>
                  <HeadingTokenSpeed tops={workingTops} compact={compactSpeed} />
                </SpeedLane>
                <RowTimeRoom>{compactSpeed && <HeadingSpeedUnit tops={workingTops} />}</RowTimeRoom>
              </>
            )
          }
        >
          {doingShown ? (
            workingTops.length > 0 && (
              <span className="ml-auto flex min-w-0 shrink items-baseline">
                <HeadingAgents tops={workingTops} />
              </span>
            )
          ) : (
            <RunningMarks count={doingCount} onOpen={() => toggleSection("doing")} />
          )}
        </InboxSectionHeading>
        {doingShown && rowsOf(bySection.doing, true)}
      </section>

      {/* What waits for the person, in one group: stopped runs, failed automations and results to judge, by day. */}
      <section data-inbox-section="review">
        <InboxSectionHeading
          ref={COUNT_HEADING.waiting}
          id="review"
          name={sectionName(tt, "review")}
          count={waitingCount}
          mark={TASK_SECTION_MARK.review}
          open={openSections.review}
          onToggle={() => toggleSection("review")}
        />
        {openSections.review && (
          <>
            <AutomationAttentionRows />
            {waitingCount === 0 ? (
              <p className="m-0 py-(--inbox-sp-3) pl-list-text text-(length:--inbox-fs-meta)/[var(--inbox-lh-meta)] text-muted">
                {tt("home.turnNone")}
              </p>
            ) : (
              <>
                {reviewDays.days.map((day) => (
                  <Fragment key={day.key}>
                    <DayLine day={day} count={day.rows.length} />
                    {day.rows.length > 0 && rowsOf(day.rows)}
                  </Fragment>
                ))}
                {reviewDays.earlier && (
                  <>
                    <DayLine
                      count={reviewDays.earlier.count}
                      fold={{ open: earlierOpen, onToggle: () => toggleSection("review/earlier") }}
                    />
                    {earlierDays?.map((day) => (
                      <Fragment key={day.key}>
                        <DayLine day={day} />
                        {rowsOf(day.rows)}
                      </Fragment>
                    ))}
                  </>
                )}
              </>
            )}
          </>
        )}
      </section>

      {/* The way to the tasks that wait for nothing from the person: the list's last line, scrolling with its rows. */}
      <div data-inbox-other-footer className="flex">
        <button
          type="button"
          data-inbox-open-other
          onClick={() => setListMode("other")}
          className="flex cursor-pointer items-center gap-(--inbox-sp-1)"
        >
          <span className="tabular-nums">{t("inbox.others", { count: otherCount })}</span>
          <Icon name="right" className="size-(--inbox-sp-3)" />
        </button>
      </div>
    </>
  );
  return (
    <div ref={containerRef} data-inbox-task-list={mode} data-inbox-controls className="flex min-h-0 flex-1 flex-col">
      {!overlaid && back}
      <ListScroll ref={scrollRoot} overlaid={overlaid} data-inbox-list-scroll tabIndex={overlaid ? 0 : undefined}
        className={overlaid ? "isolate me-0 overscroll-y-none pe-0" : "pb-(--inbox-sp-4)"}>
        {overlaid ? <PullableList scroll={scrollRoot}>{back}{content}</PullableList> : content}
      </ListScroll>
    </div>
  );
}

function PullableList({ scroll, children }: { scroll: RefObject<HTMLDivElement | null>; children: ReactNode }) {
  const sheet = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLDivElement>(null);
  const offline = useOfflineShown();
  usePullToRefresh(scroll, sheet, mark, !offline, () => useConnection.getState().refresh());
  return <div ref={sheet} className="relative">
    <div className="relative h-0"><PullMark mark={mark} /></div>
    {children}
  </div>;
}

/**
 * The folded In progress heading's figure: one blue square per working agent, at the end of the line where the opened
 * heading has its totals. Pressing them opens the section, as its heading does; a square names its task in the tip.
 */
function RunningMarks({ count, onOpen }: { count: number; onOpen: () => void }) {
  const { t } = useTranslation("ui");
  const running = useRunning();
  if (running.length === 0) return null;
  // Centred on the heading's capitals, as its own square is; not read out (the heading's count says how many).
  return (
    <CapCentred
      aria-hidden="true"
      data-inbox-running-marks
      onClick={count > 0 ? onOpen : undefined}
      {...inboxTip(count > 0 ? t("inbox.runningFolded", { count }) : null)}
      className={cn("ml-auto", count > 0 && "cursor-pointer")}
    >
      {running.slice(0, 12).map(({ run, task }) => (
        <span
          key={run.id}
          data-inbox-running-mark={run.state === "queued" ? "queued" : "running"}
          {...inboxTip(`${run.taskId} ${task?.title ?? ""}`)}
          className={cn("flex-none", run.state !== "queued" && "motion-safe:animate-pulse")}
        />
      ))}
      {running.length > 12 && <span data-inbox-count className="tabular-nums">+{running.length - 12}</span>}
    </CapCentred>
  );
}

/**
 * A day's line inside a section: its name and how many rows it holds, as a section's heading has them, and its date at
 * the end of the line, in the column of the rows' times. Without a day it is the fold of the days before the shown
 * ones, and the line is its press.
 */
function DayLine({ day, count, fold }: { day?: Day<Listed>; count?: number; fold?: { open: boolean; onToggle: () => void } }) {
  const { name, date } = useDayWords(day);
  const { t: tt } = useTranslation("tree");
  const words = (
    <>
      <span data-inbox-day-name className="shrink-0 whitespace-nowrap">{name}</span>
      {count !== undefined && count > 0 && <span data-inbox-count className="shrink-0 tabular-nums">{count}</span>}
      {count === 0 && <span className="min-w-0 truncate">{tt("home.turnNone")}</span>}
    </>
  );
  return (
    <div data-inbox-day-line className="flex items-center gap-(--inbox-sp-2) pl-list-text">
      {fold ? (
        <button
          type="button"
          data-list-fold="review/earlier"
          aria-expanded={fold.open}
          onClick={fold.onToggle}
          className="flex cursor-pointer items-center text-left"
        >
          <span className="flex items-baseline gap-(--inbox-sp-1)">
            {words}
            <TextMark>
              <span className={cn("block size-(--inbox-sp-3)", fold.open && "rotate-90")}>
                <Icon name="right" className="block size-full" />
              </span>
            </TextMark>
          </span>
        </button>
      ) : (
        <h3 className="m-0 flex min-w-0 flex-1 items-baseline gap-(--inbox-sp-1)">
          {words}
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
 * One task press, with time and status controls beside it. Wide working rows have separate speed and time columns.
 */
const TodayTaskRow = memo(function TodayTaskRow({
  task: rawTask,
  row,
  dated,
  stacked,
  timeApart,
  speedLaneWidth,
  compactSpeed,
}: {
  task: Task;
  row: HomeRow | null;
  dated: boolean;
  stacked: boolean;
  timeApart: boolean;
  speedLaneWidth: number;
  compactSpeed: boolean;
}) {
  const { task, selected, progress, unread: changed, rowProps, titleProps } = useListedRow({ task: rawTask, row, dated });
  const parentInView = useTaskExists(stacked && !dated ? task.parent : null, true);
  const endId = useId();
  const timeId = useId();
  const titleRef = useRef<HTMLButtonElement>(null);

  const unread = changed && (
    <i
      aria-hidden="true"
      data-unread
      className={cn("-translate-x-1/2", stacked ? "block" : "absolute top-1/2 left-list-mark -translate-y-1/2")}
    />
  );
  const line = (
    <TaskLine
      task={task}
      over={<SentArc task={task} say={!stacked} />}
      marks={<><RowProjectTile project={task.projectId} /><MadeByMark task={task} /></>}
      end={<RowEnd id={endId} task={task} progress={progress} stacked={stacked} timeApart={timeApart} />}
      stacked={stacked ? {
        unread,
        label: <SentWord task={task} />,
        parent: parentInView ? task.parent : null,
      } : undefined}
      ref={titleRef}
      {...titleProps}
      aria-describedby={timeApart ? `${endId} ${timeId}` : endId}
    />
  );

  return (
    <li
      {...rowProps}
      data-motion-key={task.id}
      data-picked={selected || undefined}
      data-inbox-stacked-row={stacked || undefined}
      className="relative flex items-stretch"
    >
      <div
        data-row-label
        onClick={(event) => {
          const target = event.target as HTMLElement | null;
          if (!target?.closest(ROW_CONTROLS)) {
            titleRef.current?.focus({ preventScroll: true });
            openListedTask(task.id);
          }
        }}
        className={cn("flex min-w-0 flex-1 cursor-pointer items-stretch overflow-hidden",
          stacked && selected && "ring-1 ring-muted ring-inset")}
      >
        {stacked ? line : (
          <div data-inbox-row-body className="relative flex min-w-0 flex-1 items-center gap-(--inbox-sp-1) pl-list-lead">
            {unread}
            {line}
          </div>
        )}
        {timeApart && (
          <>
            <ReportTime task={task} className="self-center pr-(--inbox-sp-2) text-(length:--inbox-fs-meta)/[var(--inbox-lh-meta)]" />
            <SpeedLane width={speedLaneWidth} className={cn("items-center", compactSpeed && "pr-(--inbox-sp-3)")}>
              <RowTokenSpeed task={task} compact={compactSpeed} />
            </SpeedLane>
            <RowTime id={timeId} task={task} />
          </>
        )}
      </div>
    </li>
  );
});
