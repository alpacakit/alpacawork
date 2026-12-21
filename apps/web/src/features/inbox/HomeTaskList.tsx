import { isFinished } from "@alpacawork/contract/branch";
import { Fragment, memo, useId, useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { TaskId } from "@/components/ui/task-id";
import { CapCentred, TextMark } from "@/components/ui/text-mark";
import { stateWord, useTaskLook } from "@/components/ui/tone";
import { useConnection } from "@/data/connection";
import { useTaskExists } from "@/data/queries";
import { useOfflineShown } from "@/data/reach";
import { isDatedRead } from "@/data/read-model";
import type { Task } from "@/data/types";
import type { TaskIndex, TaskSection } from "@/domain/tasks";
import { TodayMarks } from "@/features/analysis/TodayMarks";
import { AutomationAttentionRows } from "@/features/automations/AttentionRows";
import { useSentMark } from "@/features/coordinator/sent-mark";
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
import { type Day, useDayWords } from "@/features/tree/section-fold";
import { SentSpinner, SentWord } from "@/features/tree/SentArc";
import { ShelvedRow } from "@/features/tree/ShelvedRow";
import {
  HeadingAgents,
  HeadingSpeedUnit,
  HeadingTokenSpeed,
  RowTokenSpeed,
} from "@/features/tree/token-speed";
import { useWidthBucket } from "@/lib/element-width";
import { useListMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { type TaskList, useViewStore } from "@/state/view-store";
import { inboxTip } from "./ui/tooltip";
import { useRunning } from "./use-running";

/** Layout tier derived from the list's own width: telemetry density and touch spacing. */
export type ListWidthTier = "stacked" | "compact" | "wide";

export const DEFAULT_LIST_WIDTH = 520;

export function listWidthTier(width: number): ListWidthTier {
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
 * Waiting-first, icon-free task list for desktop and phone:
 * - Top mode bar identifies the active view (Waiting for you by default) and offers a direct switch to Others and back.
 * - Inbox mode: collapsible In progress tray at the top (folded by default), followed by an open, day-grouped canvas of
 *   only the tasks that need the user's attention.
 * - Other mode: clean typographic sections (Waiting, Not started, On hold, Done) with the same indented two-line rows.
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
  const { doing: doingOpen, "review/earlier": earlierOpen } = openSections;
  const scrollRoot = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (scrollRoot.current) scrollRoot.current.scrollTop = 0; }, [mode]);
  const workingTops = useMemo(() => sectionTops(bySection.doing, index), [bySection.doing, index]);

  const visibleOthers = useMemo(
    () => (["awaited", "todo", "held", "done"] as const).filter(
      (sec) => (sec === "done" ? closedCounts.finished > 0 : bySection[sec].length > 0),
    ),
    [bySection, closedCounts.finished],
  );
  const earlierDays = earlierOpen ? reviewDays.earlier?.days : undefined;
  const navigation = useMemo(() => {
    const nodes: Listed[] = [];
    if (mode === "other") {
      for (const section of visibleOthers) if (openSections[section]) nodes.push(...bySection[section]);
    } else {
      if (openSections.doing) nodes.push(...bySection.doing);
      for (const day of [...reviewDays.days, ...(earlierDays ?? [])]) nodes.push(...day.rows);
    }
    return { ids: drawnTaskIds({ nodes }), open: openListedTask };
  }, [mode, visibleOthers, openSections, bySection, reviewDays, earlierDays]);
  useListNavigationSource(navigation);
  useListMotion(sheet, [navigation]);

  const otherCount =
    home.counts.awaited + home.counts.todo + home.counts.held + closedCounts.finished + closedCounts.shelved;

  const dated = isDatedRead(finishedRead.assessment);
  const rowsOf = (rows: readonly Listed[], section: TaskSection) => (
    <ul data-inbox-rows={section} className="m-0 flex list-none flex-col p-0">
      {rows.map(({ task, row }) => (
        <InboxTaskRow
          key={task.id}
          task={task}
          row={row}
          dated={!row && dated}
          section={section}
          stacked={stacked}
          compactSpeed={compactSpeed}
        />
      ))}
    </ul>
  );

  const other = mode === "other";
  const doingCount = bySection.doing.length;
  const doingShown = doingOpen && doingCount > 0;

  const modeBar = (
    <div data-inbox-mode-bar className="flex flex-none items-center justify-between gap-(--inbox-sp-2)">
      {other ? (
        <>
          <button
            type="button"
            data-inbox-back-inbox
            onClick={() => setListMode("inbox")}
            className="flex min-w-0 cursor-pointer items-center gap-(--inbox-sp-1)"
          >
            <Icon name="left" className="size-(--inbox-sp-3) flex-none" />
            <span className="truncate">{sectionName(tt, "review")}</span>
            <span data-inbox-count className="flex-none tabular-nums">{waitingCount}</span>
          </button>
          <span data-inbox-other-bar data-inbox-mode-current data-inbox-list-name className="flex flex-none items-baseline gap-(--inbox-sp-1)">
            <span className="tabular-nums">{t("inbox.others", { count: otherCount })}</span>
          </span>
        </>
      ) : (
        <>
          <h2 data-inbox-mode-current className="m-0 flex min-w-0 items-baseline gap-(--inbox-sp-1)">
            <span data-inbox-mode-title className="truncate">{sectionName(tt, "review")}</span>
            <span data-inbox-count className="flex-none tabular-nums">{waitingCount}</span>
          </h2>
          <button
            type="button"
            data-inbox-open-other
            onClick={() => setListMode("other")}
            className="flex flex-none cursor-pointer items-center gap-(--inbox-sp-1)"
          >
            <span className="tabular-nums">{t("inbox.others", { count: otherCount })}</span>
            <Icon name="right" className="size-(--inbox-sp-3) flex-none" />
          </button>
        </>
      )}
    </div>
  );

  const content = other ? (
    <div data-inbox-other-sections>
      {visibleOthers.length === 0 && !closedCounts.shelved ? (
        <p className="m-0 px-(--inbox-sp-4) py-(--inbox-sp-8) text-center text-(length:--inbox-fs-body)/[var(--inbox-lh-body)] text-soft">
          {t("inbox.none")}
        </p>
      ) : (
        visibleOthers.map((sec) => {
          const items = bySection[sec];
          const isOpen = openSections[sec];
          const count = sec === "done" ? closedCounts.finished : items.length;
          return (
            <section key={sec} data-inbox-section={sec}>
              <OtherSectionHeading
                id={sec}
                name={sectionName(tt, sec)}
                count={count}
                open={isOpen}
                onToggle={() => toggleSection(sec)}
              >
                {sec === "done" && <TodayMarks />}
              </OtherSectionHeading>
              {isOpen && rowsOf(items, sec)}
              {isOpen && sec === "done" && <PageTail page={finished} read={finishedRead} root={scrollRoot} />}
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
  ) : (
    <>
      {/* In progress: recessed collapsible tray above the waiting inbox. Quiet one-line label when nothing runs. */}
      <section
        data-inbox-section="doing"
        data-doing-tray={doingCount === 0 ? "empty" : doingOpen ? "open" : "folded"}
      >
        {doingCount === 0 ? (
          <div data-inbox-doing-empty className="flex items-baseline gap-(--inbox-sp-1)">
            <span>{sectionName(tt, "doing")}</span>
            <span data-inbox-count className="tabular-nums">0</span>
          </div>
        ) : (
          <div data-inbox-doing-card>
            <div data-inbox-doing-head className="flex items-center gap-(--inbox-sp-2)">
              <button
                type="button"
                data-inbox-doing-toggle
                aria-expanded={doingOpen}
                onClick={() => toggleSection("doing")}
                className="flex min-w-0 cursor-pointer items-center gap-(--inbox-sp-1) text-left"
              >
                <span data-inbox-chevron className={cn("flex size-(--inbox-sp-3) flex-none items-center justify-center", doingOpen && "rotate-90")}>
                  <Icon name="right" className="block size-full" />
                </span>
                <span data-inbox-doing-title className="truncate">{sectionName(tt, "doing")}</span>
                <span data-inbox-count className="flex-none tabular-nums">{doingCount}</span>
              </button>
              <div data-inbox-doing-aside className="ms-auto flex min-w-0 items-center">
                {doingShown ? (
                  workingTops.length > 0 && (
                    <div data-inbox-doing-stats className="flex min-w-0 items-baseline gap-(--inbox-sp-3)">
                      <HeadingAgents tops={workingTops} />
                      <span className="flex flex-none items-baseline gap-(--inbox-sp-1)">
                        <HeadingTokenSpeed tops={workingTops} compact={compactSpeed} />
                        {compactSpeed && <HeadingSpeedUnit tops={workingTops} />}
                      </span>
                    </div>
                  )
                ) : (
                  <RunningMarks tops={workingTops} index={index} count={doingCount} onOpen={() => toggleSection("doing")} />
                )}
              </div>
            </div>
            {doingShown && (
              <div data-inbox-doing-body>
                {rowsOf(bySection.doing, "doing")}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Main waiting-for-you canvas: open, icon-free, grouped cleanly by day. */}
      <section data-inbox-section="review">
        <AutomationAttentionRows stacked={stacked} />
        {waitingCount === 0 ? (
          <p data-inbox-empty-review className="m-0 text-(length:--inbox-fs-meta)/[var(--inbox-lh-meta)] text-soft">
            {tt("home.turnNone")}
          </p>
        ) : (
          <>
            {reviewDays.days.map((day) => (
              <Fragment key={day.key}>
                <DayLine day={day} count={day.rows.length} />
                {day.rows.length > 0 && rowsOf(day.rows, "review")}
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
                    {rowsOf(day.rows, "review")}
                  </Fragment>
                ))}
              </>
            )}
          </>
        )}
      </section>
    </>
  );

  return (
    <div data-inbox-task-list={mode} data-inbox-controls className="flex min-h-0 flex-1 flex-col">
      {!overlaid && modeBar}
      <ListScroll
        ref={scrollRoot}
        overlaid={overlaid}
        fade={overlaid ? "start" : "both"}
        data-inbox-list-scroll
        tabIndex={overlaid ? 0 : undefined}
        className={overlaid ? "isolate overscroll-y-none" : "pb-(--inbox-sp-4)"}
      >
        <div ref={sheet} className="relative">
          {overlaid && <ListPull scroll={scrollRoot} sheet={sheet} />}
          {overlaid && modeBar}
          {content}
        </div>
      </ListScroll>
    </div>
  );
}

/** Clean typographic collapsible section heading for Other mode (no colored squares). */
function OtherSectionHeading({ id, name, count, open, onToggle, children }: {
  id: string;
  name: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  children?: ReactNode;
}) {
  return (
    <div data-section={id} data-inbox-other-head className="flex items-center gap-(--inbox-sp-2)">
      <h2 className="m-0 flex min-w-0 flex-1 items-center gap-(--inbox-sp-2)">
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="flex min-w-0 cursor-pointer items-center gap-(--inbox-sp-1) text-left"
        >
          <span data-inbox-chevron className={cn("flex size-(--inbox-sp-3) flex-none items-center justify-center", open && "rotate-90")}>
            <Icon name="right" className="block size-full" />
          </span>
          <span data-inbox-other-title className="truncate">{name}</span>
          <span data-inbox-count className="flex-none tabular-nums">{count}</span>
        </button>
        {children && <span className="ms-auto flex flex-none items-center">{children}</span>}
      </h2>
    </div>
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
 * The folded In progress tray's live activity indicator: one small mark per active agent.
 * Clicking opens the tray; hovering a mark names its task.
 */
function RunningMarks({ tops, index, count, onOpen }: { tops: readonly Task[]; index: TaskIndex; count: number; onOpen: () => void }) {
  const { t } = useTranslation("ui");
  const running = useRunning(tops, index);
  if (running.length === 0) return null;
  return (
    <CapCentred
      aria-hidden="true"
      data-inbox-running-marks
      onClick={onOpen}
      {...inboxTip(t("inbox.runningFolded", { count }))}
      className="cursor-pointer"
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
 * A day's heading on the waiting canvas, aligned to Axis 0.
 * Empty days render quietly; the Earlier fold keeps the exact same text axis.
 */
function DayLine({ day, count, fold }: { day?: Day<Listed>; count?: number; fold?: { open: boolean; onToggle: () => void } }) {
  const { name, date } = useDayWords(day);
  const { t: tt } = useTranslation("tree");
  const empty = count === 0;
  const words = (
    <>
      <span data-inbox-day-name data-empty={empty || undefined} className="shrink-0 whitespace-nowrap">{name}</span>
      {count !== undefined && count > 0 && <span data-inbox-count className="shrink-0 tabular-nums">{count}</span>}
      {empty && <span data-inbox-day-empty className="min-w-0 truncate">{tt("home.turnNone")}</span>}
    </>
  );
  return (
    <div data-inbox-day-line data-empty={empty || undefined} className="flex items-center gap-(--inbox-sp-2)">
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
              <span data-inbox-chevron className={cn("block size-(--inbox-sp-3)", fold.open && "rotate-90")}>
                <Icon name="right" className="block size-full" />
              </span>
            </TextMark>
          </span>
        </button>
      ) : (
        <h3 className="m-0 flex min-w-0 flex-1 items-baseline gap-(--inbox-sp-2)">
          <span className="flex min-w-0 items-baseline gap-(--inbox-sp-1)">{words}</span>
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

/** Leading gutter cell of a row: fixed width so unread / pending marks never shift the title axis. */
function RowGutter({ task, unread }: { task: Task; unread: boolean }) {
  const sent = useSentMark(task);
  return (
    <span data-inbox-row-gutter aria-hidden="true" className="flex items-center justify-center">
      {sent ? <SentSpinner task={task} /> : unread ? <i data-unread /> : null}
    </span>
  );
}

/**
 * Unified two-line editorial task row across desktop and phone:
 * - No leading status icon.
 * - Fixed left gutter creates crisp 12px indentation under day/section headings and holds the unread dot or pending arc.
 * - Line 1: readable full-width task title + right-aligned time.
 * - Line 2: aligned semantic status word (only colored text on the row), quiet ID, subtle project swatch + name, and live work figures.
 */
const InboxTaskRow = memo(function InboxTaskRow({
  task: rawTask,
  row,
  dated,
  section,
  stacked,
  compactSpeed,
}: {
  task: Task;
  row: HomeRow | null;
  dated: boolean;
  section: TaskSection;
  stacked: boolean;
  compactSpeed: boolean;
}) {
  const { t } = useTranslation(["ui", "people"]);
  const { task, selected, progress, unread: changed, rowProps, titleProps } = useListedRow({ task: rawTask, row, dated });
  const look = useTaskLook(task);
  const waited = useWaitedWord(task);
  const parentInView = useTaskExists(!dated ? task.parent : null, true);
  const metaId = useId();
  const timeId = useId();
  const titleRef = useRef<HTMLButtonElement>(null);

  const isError = section === "review" && (task.homeRow?.section === "error" || task.rowFacts.kind?.kind === "stopped");
  const isTurn = section === "review" && !isError && Boolean(task.rowFacts.kind);
  const isStoppedDone = section === "done" && task.state === "stopped";
  const quietTitle = isFinished(task.state) || task.state === "held";

  return (
    <li
      {...rowProps}
      data-motion-key={task.id}
      data-picked={selected || undefined}
      data-inbox-row-section={section}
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
        className="grid min-w-0 flex-1 cursor-pointer items-start"
      >
        <RowGutter task={task} unread={changed} />
        <div data-inbox-row-content className="min-w-0">
          <div data-inbox-row-top className="flex min-w-0 items-baseline gap-(--inbox-sp-3)">
            <button
              type="button"
              ref={titleRef}
              data-inbox-line-open
              {...titleProps}
              aria-describedby={`${metaId} ${timeId}`}
              className="min-w-0 flex-1 cursor-pointer truncate text-left after:absolute after:inset-0 after:content-['']"
            >
              <span className="sr-only">{look.word}</span>
              <SentWord task={task} />
              <span data-inbox-row-title data-quiet-title={quietTitle || undefined} dir="auto">
                {task.title}
              </span>
            </button>
            <span id={timeId} data-inbox-row-time className="relative z-1 flex-none text-xs tabular-nums">
              <StatusTime task={task} />
            </span>
          </div>

          <div id={metaId} data-inbox-row-meta className="flex min-w-0 items-baseline gap-x-2.5 text-xs">
            {isError && (
              <span data-inbox-status-word="error" className="inline-flex min-w-0 shrink-[0.1] items-baseline gap-1 font-medium text-error">
                <RowKindWord task={task} />
              </span>
            )}
            {isTurn && (
              <span data-inbox-status-word="turn" className="inline-flex min-w-0 shrink-[0.1] items-baseline gap-1 font-medium text-turn">
                <RowKindWord task={task} />
              </span>
            )}
            {section === "awaited" && <AwaitedNote task={task} />}
            {isStoppedDone && (
              <span data-inbox-status-word="stopped" className="flex-none font-medium text-stopped">
                {stateWord("stopped", t)}
              </span>
            )}
            <span data-inbox-row-id className="flex-none tabular-nums">
              {parentInView && `${task.parent} › `}<TaskId data-row-own-id id={task.id} />
            </span>
            <RowProjectTile project={task.projectId} />
            {progress && (
              <span data-row-progress className="flex-none tabular-nums">
                {t("people:line.children", progress)}
              </span>
            )}
            <WaitedNote waited={waited} />
            <StatusNotes task={task} />
            <MadeByMark task={task} />
            {section === "doing" && (
              <span data-inbox-doing-meta className="relative z-1 ms-auto flex flex-none items-baseline gap-x-2.5">
                <ReportTime task={task} />
                <RunningRuns task={task} stacked={false} className="ml-0" />
                <RowTokenSpeed task={task} compact={compactSpeed} inline={compactSpeed} />
              </span>
            )}
          </div>
        </div>
      </div>
    </li>
  );
});
