import { isDatedRead } from "@/data/read-model";
import { isFinished } from "@alpacawork/contract/branch";
import { countPageOpened } from "@/features/telemetry/count";
import { useTitleKeys } from "@/features/forms/title-keys";
import { turnKind } from "@/features/guide/guide-definition";
import { ShelvedRow } from "@/features/tree/ShelvedRow";
import { type Listed, type HomeRow, listedTask, progressOf, PageTail, sectionTops, sectionName, TASK_SECTION_MARK, useListedTasks } from "@/features/tree/listed-tasks";
import { Fragment, memo, useEffect, useId, useMemo, useRef, useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { homeRowAt } from "@alpacawork/contract";
import { Icon } from "@/components/ui/icon";
import { CapCentred, TextMark } from "@/components/ui/text-mark";
import { useClosedCounts, useHomeList, useIsTaskRead, useReaderTask, useTaskIndex, useWorkspaceInfo } from "@/data/queries";
import type { Task } from "@/data/types";
import { dayAge, dayHeading } from "@/domain/day-clock";
import { type TaskIndex } from "@/domain/tasks";
import { TodayMarks } from "@/features/analysis/TodayMarks";
import { AutomationAttentionRows, useHomeAttention } from "@/features/automations/AttentionRows";
import { drawnTaskIds, useListNavigationSource } from "@/features/tree/list-navigation";
import { MadeByMark } from "@/features/tree/MadeByMark";
import { ROW_CONTROLS } from "@/features/tree/row-press";
import { RowProjectTile } from "@/features/tree/RowProjectTile";
import { RowEnd, RowTime, RowTimeRoom } from "@/features/tree/RowStatus";
import { SECTION_MARK, SectionHead } from "@/features/tree/SectionHead";
import { OLD_DAYS, isEarlier, sectionDays, useSections, type Day } from "@/features/tree/section-fold";
import { SentArc } from "@/features/tree/SentArc";
import { HeadingAgents, HeadingSpeedUnit, HeadingTokenSpeed, RowTokenSpeed, SpeedLane } from "@/features/tree/token-speed";
import { cn } from "@/lib/utils";
import { useToday } from "@/state/clock";
import { SPEED_LANE } from "@/state/screen-settings";
import { shownInReader, useViewStore } from "@/state/view-store";
import { useRunning } from "./use-running";
import { openInboxTask, type InboxListMode, useInboxStore } from "./state";
import { TaskLine } from "./TaskLine";
import { IconTip } from "./ui/tooltip";
import { latestFirst } from "./waiting";

/** When a row came to wait for the person: the time its home section orders and dates it by. */
const waitingAt = ({ task, row }: Listed) => homeRowAt(row?.section ?? "review", task.ball, task.movedAt);

/** How many things wait for the person: the count on the group's heading and on the view's button. */
export function useWaitingCount() {
  const { counts } = useHomeList();
  return counts.error + counts.review + useHomeAttention();
}

/** A section's heading: main's SectionHead as one line. The space and the rule between sections are the stylesheet's. */
function InboxSectionHeading(props: Omit<ComponentProps<typeof SectionHead>, "className" | "first" | "compact">) {
  return <SectionHead {...props} first compact className="w-full" />;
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
export function HomeTaskList({ mode }: { mode: InboxListMode }) {
  const { t } = useTranslation("ui");
  const { t: tt } = useTranslation("tree");
  const home = useHomeList();
  useEffect(() => { if (home.rows.length) countPageOpened(); }, [home.rows.length]);
  const index = useTaskIndex();
  const closedCounts = useClosedCounts();
  const waitingCount = useWaitingCount();
  const root = useWorkspaceInfo((info) => info.root);
  const project = useViewStore((state) => state.project);
  const today = new Date(useToday()).setHours(23, 59, 59, 999);

  const setListMode = useInboxStore((state) => state.setListMode);

  // Measure the list width so the speed column uses full 12-bar sparklines whenever width permits (>= 430px),
  // and switches to compact numbers when the left column narrows.
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(520);
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w) setContainerWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const compactSpeed = containerWidth < 430;
  const speedLaneWidth = compactSpeed ? 44 : SPEED_LANE;

  const selected = useViewStore(shownInReader);
  const task = useReaderTask(selected);
  const current = home.rows.find(row => row.taskId === selected);
  const section = current?.section === "error" ? "review" : current?.section ?? (task && isFinished(task.state) ? "done" : undefined);
  const earlier = section === "review" && !!task && !!current && isEarlier(waitingAt({ task, row: current }), today);
  const { openSections, toggleSection } = useSections(selected, section, earlier, setListMode);
  const { doing: doingOpen, earlier: earlierOpen } = openSections;
  const scrollRoot = useRef<HTMLDivElement>(null);
  const { bySection, finished, finishedRead } = useListedTasks(root, project, mode === "other" && openSections.done, home, index);

  const workingTops = useMemo(() => sectionTops(bySection.doing, index), [bySection.doing, index]);
  const waiting = useMemo(() => latestFirst([bySection.error, bySection.review], waitingAt), [bySection.error, bySection.review]);
  const waitingDays = useMemo(() => sectionDays(waiting, waitingAt, today), [waiting, today]);

  const visibleOthers = useMemo(() => (["awaited", "todo", "held", "done"] as const)
    .filter((sec) => sec === "done" ? closedCounts.finished > 0 : bySection[sec].length > 0),
    [bySection, closedCounts.finished]);
  const earlierDays = earlierOpen ? waitingDays?.earlier?.days : undefined;
  const navigation = useMemo(() => {
    const nodes: Listed[] = [];
    if (mode === "other") {
      for (const section of visibleOthers) if (openSections[section]) nodes.push(...bySection[section]);
    } else {
      if (openSections.doing) nodes.push(...bySection.doing);
      if (openSections.review) {
        if (waitingDays) {
          for (const day of [...waitingDays.days, ...(earlierDays ?? [])]) nodes.push(...day.rows);
        } else nodes.push(...waiting);
      }
    }
    return { ids: drawnTaskIds({ nodes }), open: openInboxTask };
  }, [mode, visibleOthers, openSections, bySection, waitingDays, earlierDays, waiting]);
  useListNavigationSource(navigation);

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
          index={index}
          timeApart={timeApart}
          speedLaneWidth={speedLaneWidth}
          compactSpeed={compactSpeed}
        />
      ))}
    </ul>
  );

  if (mode === "other") {
    return (
      <div ref={containerRef} data-inbox-task-list="other" className="flex min-h-0 flex-1 flex-col">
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

        <div ref={scrollRoot} data-inbox-list-scroll className="min-h-0 flex-1 overflow-auto pb-(--inbox-sp-4)">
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
        </div>
      </div>
    );
  }

  // Inbox mode
  const doingCount = bySection.doing.length;
  const doingShown = doingOpen && doingCount > 0;

  return (
    <div ref={containerRef} data-inbox-task-list="inbox" className="flex min-h-0 flex-1 flex-col">
      <div data-inbox-list-scroll className="min-h-0 flex-1 overflow-auto">
        {/* In progress: one heading whether folded or opened, so the list keeps its place when it opens. */}
        <section data-inbox-section="doing">
          <InboxSectionHeading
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
                  <HeadingAgents tops={workingTops} narrow={false} timeApart />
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
            id="review"
            name={sectionName(tt, "review")}
            count={waitingCount}
            mark={TASK_SECTION_MARK.review}
            open={openSections.review}
            onToggle={() => toggleSection("review")}
          />
          {openSections.review && (
            <>
              <AutomationAttentionRows width={{ width: "100%" }} edge={false} />
              {waitingCount === 0 ? (
                <p className="m-0 py-(--inbox-sp-3) pl-list-text text-(length:--inbox-fs-meta)/[var(--inbox-lh-meta)] text-muted">
                  {tt("home.turnNone")}
                </p>
              ) : waitingDays ? (
                <>
                  {waitingDays.days.map((day) => (
                    <Fragment key={day.key}>
                      <DayLine day={day} count={day.rows.length} />
                      {day.rows.length > 0 && rowsOf(day.rows)}
                    </Fragment>
                  ))}
                  {waitingDays.earlier && (
                    <>
                      <DayLine
                        count={waitingDays.earlier.count}
                        fold={{ open: earlierOpen, onToggle: () => toggleSection("earlier") }}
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
              ) : (
                rowsOf(waiting)
              )}
            </>
          )}
        </section>

        {/* The way to the tasks that wait for nothing from the person: the list's last line, kept in view. */}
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
      </div>
    </div>
  );
}

/**
 * The folded In progress heading's figure: one blue square per working agent, at the end of the line where the opened
 * heading has its totals. Pressing them opens the section, as its heading does; a square names its task in the tip.
 */
function RunningMarks({ count, onOpen }: { count: number; onOpen: () => void }) {
  const { t } = useTranslation("ui");
  const running = useRunning();
  const [pointed, setPointed] = useState<string | null>(null);
  if (running.length === 0) return null;
  // Centred on the heading's capitals, as its own square is; not read out (the heading's count says how many).
  const marks = (
    <CapCentred
      aria-hidden="true"
      data-inbox-running-marks
      onClick={count > 0 ? onOpen : undefined}
      onPointerLeave={() => setPointed(null)}
      className={cn("ml-auto", count > 0 && "cursor-pointer")}
    >
      {running.slice(0, 12).map(({ run, task }) => (
        <span
          key={run.id}
          data-inbox-running-mark={run.state === "queued" ? "queued" : "running"}
          onPointerEnter={() => setPointed(`${run.taskId} ${task?.title ?? ""}`)}
          className={cn("flex-none", run.state !== "queued" && "motion-safe:animate-pulse")}
        />
      ))}
      {running.length > 12 && <span data-inbox-count className="tabular-nums">+{running.length - 12}</span>}
    </CapCentred>
  );
  const tip = pointed ?? (count > 0 ? t("inbox.runningFolded", { count }) : null);
  return tip ? <IconTip label={tip}>{marks}</IconTip> : marks;
}

/**
 * A day's line inside a section: its name and how many rows it holds, as a section's heading has them, and its date at
 * the end of the line, in the column of the rows' times. Without a day it is the fold of the days before the shown
 * ones, and the line is its press.
 */
function DayLine({ day, count, fold }: { day?: Day<Listed>; count?: number; fold?: { open: boolean; onToggle: () => void } }) {
  const { t, i18n } = useTranslation("people");
  const { t: tt } = useTranslation("tree");
  const today = useToday();
  const name = !day ? t("day.earlier") : day.at === null ? t("day.agoOrMore", { count: OLD_DAYS }) : dayAge(day.age, t);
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
          {day?.at != null && (
            <span data-inbox-day-date className="ms-auto shrink-0 whitespace-nowrap tabular-nums">
              {dayHeading(day.at, today, t, i18n.language).date}
            </span>
          )}
        </h3>
      )}
    </div>
  );
}

/**
 * Desktop task row: the unread dot, the task's line (TaskLine: state icon with the
 * SentArc on it, optional project tile / MadeByMark, number, single-line title) ending in RowEnd (error cause /
 * awaited badge / child progress / AgentCounts / time), and for In progress rows SpeedLane (RowTokenSpeed with 12-bar
 * sparkline) + blue RowTime. Memoised: the list draws again for its own reasons (its width, a fold), a row only when its
 * task, its place in the list or its being the open task changes.
 */
const TodayTaskRow = memo(function TodayTaskRow({
  task: rawTask,
  row,
  dated,
  index,
  timeApart,
  speedLaneWidth,
  compactSpeed,
}: {
  task: Task;
  row: HomeRow | null;
  dated: boolean;
  index: TaskIndex;
  timeApart: boolean;
  speedLaneWidth: number;
  compactSpeed: boolean;
}) {
  const task = listedTask({ task: rawTask, row });
  // The row itself reads whether it is the open task, so opening another draws the two rows that change and no other.
  const selected = useViewStore((state) => shownInReader(state) === rawTask.id);
  const readHere = useIsTaskRead(task.id);
  const titleKeys = useTitleKeys(task);
  const endId = useId();
  const timeId = useId();
  const titleRef = useRef<HTMLButtonElement>(null);

  const progress = progressOf({ task, row }, index);
  const unread = !dated && !readHere && (
    <i
      aria-hidden="true"
      data-unread
      className="absolute top-1/2 left-list-mark -translate-x-1/2 -translate-y-1/2"
    />
  );

  return (
    <li
      data-row={task.id}
      data-dated={dated || undefined}
      data-row-section={row?.section}
      data-row-turn={row?.section === "review" ? turnKind(task) : undefined}
      data-picked={selected || undefined}
      className="relative flex items-stretch"
    >
      <div
        data-row-label
        onClick={(event) => {
          const target = event.target as HTMLElement | null;
          if (!target?.closest(ROW_CONTROLS)) {
            titleRef.current?.focus({ preventScroll: true });
            openInboxTask(task.id);
          }
        }}
        className="flex min-w-0 flex-1 cursor-pointer items-stretch overflow-hidden"
      >
        <div data-inbox-row-body className="relative flex min-w-0 flex-1 items-center gap-(--inbox-sp-1) pl-list-lead">
          {unread}
          <TaskLine
            task={task}
            over={<SentArc task={task} />}
            marks={
              <>
                <RowProjectTile project={task.projectId} />
                <MadeByMark task={task} />
              </>
            }
            end={
              <RowEnd
                id={endId}
                task={task}
                childCount={progress ? `${progress.done}/${progress.total}` : null}
                timeApart={timeApart}
              />
            }
            ref={titleRef}
            data-read={task.id}
            aria-current={selected || undefined}
            aria-describedby={timeApart ? `${endId} ${timeId}` : endId}
            onKeyDown={titleKeys}
            onClick={() => openInboxTask(task.id)}
          />
        </div>
        {timeApart && (
          <>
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
