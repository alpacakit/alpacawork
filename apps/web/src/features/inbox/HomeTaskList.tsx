import { isFinished } from "@alpacawork/contract/branch";
import { Fragment, memo, useId, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { Seg } from "@/components/ui/tabs";
import { TaskId } from "@/components/ui/task-id";
import { TextMark } from "@/components/ui/text-mark";
import { stateWord, useTaskLook } from "@/components/ui/tone";
import { useConnection } from "@/data/connection";
import { useTaskExists } from "@/data/queries";
import { useOfflineShown } from "@/data/reach";
import { isDatedRead } from "@/data/read-model";
import type { Task } from "@/data/types";
import type { TaskSection } from "@/domain/tasks";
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
import { SectionHead } from "@/features/tree/SectionHead";
import { SentArc, SentWord } from "@/features/tree/SentArc";
import { ShelvedRow } from "@/features/tree/ShelvedRow";
import {
  HeadingAgents,
  HeadingFoldedSpeed,
  HeadingSpeedUnit,
  HeadingTokenSpeed,
  RowTokenSpeed,
} from "@/features/tree/token-speed";
import { useWidthBucket } from "@/lib/element-width";
import { useListMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { type TaskList, useViewStore } from "@/state/view-store";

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
 * Waiting-first, icon-free, single-rail task list for desktop and phone:
 * - Top collapsible In progress live telemetry bar (agents + tok/s + 60s waveform when folded; unfolds cleanly into a tray).
 * - Shared Seg mode switcher directly above the list it controls (Waiting for you | Others).
 * - Zero horizontal section indentation: every heading, day divider, and task row aligns on one flush-left rail.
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
  const activeReviewDays = useMemo(
    () => reviewDays.days.filter((day) => day.rows.length > 0),
    [reviewDays.days],
  );
  const earlierDays = earlierOpen ? reviewDays.earlier?.days : undefined;
  const navigation = useMemo(() => {
    const nodes: Listed[] = [];
    if (openSections.doing) nodes.push(...bySection.doing);
    if (mode === "other") {
      for (const section of visibleOthers) if (openSections[section]) nodes.push(...bySection[section]);
    } else {
      for (const day of [...activeReviewDays, ...(earlierDays ?? [])]) nodes.push(...day.rows);
    }
    return { ids: drawnTaskIds({ nodes }), open: openListedTask };
  }, [mode, visibleOthers, openSections, bySection, activeReviewDays, earlierDays]);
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
          compactSpeed={compactSpeed}
        />
      ))}
    </ul>
  );

  const other = mode === "other";
  const doingCount = bySection.doing.length;
  const doingShown = doingOpen && doingCount > 0;
  const showDayCounts = activeReviewDays.length > 1 || Boolean(reviewDays.earlier);

  const doingSection = (
    <section
      data-inbox-section="doing"
      data-doing-tray={doingCount === 0 ? "empty" : doingShown ? "open" : "folded"}
    >
      {doingCount === 0 ? (
        <div data-section="doing" data-inbox-doing-empty className="flex items-baseline gap-(--inbox-sp-1)">
          <span>{sectionName(tt, "doing")}</span>
          <span data-inbox-count className="tabular-nums">0</span>
        </div>
      ) : doingShown ? (
        <div data-inbox-doing-card data-open>
          <div data-section="doing" data-inbox-doing-head className="flex items-center gap-(--inbox-sp-2)">
            <button
              type="button"
              data-inbox-doing-toggle
              aria-expanded={true}
              onClick={() => toggleSection("doing")}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-(--inbox-sp-2) text-left"
            >
              <span className="flex min-w-0 items-baseline gap-(--inbox-sp-1)">
                <span data-inbox-doing-title className="truncate">{sectionName(tt, "doing")}</span>
                <span data-inbox-count className="flex-none tabular-nums">{doingCount}</span>
                <TextMark>
                  <span data-inbox-chevron className="block size-(--inbox-sp-3) rotate-90">
                    <Icon name="right" className="block size-full" />
                  </span>
                </TextMark>
              </span>
              {workingTops.length > 0 && (
                <span className="ms-auto flex flex-none items-baseline">
                  <HeadingAgents tops={workingTops} />
                </span>
              )}
            </button>
            {workingTops.length > 0 && (
              <span data-inbox-doing-speed className="flex flex-none items-baseline gap-(--inbox-sp-1)">
                <HeadingTokenSpeed tops={workingTops} compact={compactSpeed} />
                {compactSpeed && <HeadingSpeedUnit tops={workingTops} />}
              </span>
            )}
          </div>
          <div data-inbox-doing-body>
            {rowsOf(bySection.doing, "doing")}
          </div>
        </div>
      ) : (
        <div data-inbox-doing-card>
          <div data-section="doing" data-inbox-doing-head className="flex items-center">
            <button
              type="button"
              data-inbox-doing-toggle
              aria-expanded={false}
              onClick={() => toggleSection("doing")}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-(--inbox-sp-3) text-left"
            >
              <span className="flex min-w-0 items-baseline gap-(--inbox-sp-1)">
                <span data-inbox-doing-title className="truncate">{sectionName(tt, "doing")}</span>
                <span data-inbox-count className="flex-none tabular-nums">{doingCount}</span>
                <TextMark>
                  <span data-inbox-chevron className="block size-(--inbox-sp-3)">
                    <Icon name="right" className="block size-full" />
                  </span>
                </TextMark>
              </span>
              {workingTops.length > 0 && (
                <span data-inbox-doing-summary className="ms-auto flex min-w-0 flex-none items-baseline gap-(--inbox-sp-3)">
                  <HeadingAgents tops={workingTops} />
                  <HeadingFoldedSpeed tops={workingTops} compact={compactSpeed} />
                </span>
              )}
            </button>
          </div>
        </div>
      )}
    </section>
  );

  const modeTabs = (
    <div data-inbox-mode-bar className="flex flex-none items-center">
      <Seg
        size="sm"
        label={t("inbox.views.inbox")}
        value={mode}
        onChange={setListMode}
        items={[
          ["inbox", sectionName(tt, "review"), waitingCount],
          ["other", t("inbox.otherHeading"), otherCount],
        ]}
        className="gap-(--inbox-sp-1)"
      />
    </div>
  );

  const content = other ? (
    <div data-inbox-other-sections>
      {visibleOthers.length === 0 && !closedCounts.shelved ? (
        <p className="m-0 px-(--inbox-sp-4) py-(--inbox-sp-8) text-center text-(length:--inbox-fs-body)/[var(--inbox-lh-body)] text-soft">
          {t("inbox.none")}
        </p>
      ) : (
        visibleOthers.map((sec, at) => {
          const items = bySection[sec];
          const isOpen = openSections[sec];
          const count = sec === "done" ? closedCounts.finished : items.length;
          return (
            <section key={sec} data-inbox-section={sec}>
              <SectionHead
                id={sec}
                first={at === 0}
                compact
                name={sectionName(tt, sec)}
                count={count}
                open={isOpen}
                onToggle={() => toggleSection(sec)}
                className="flex-1 bg-transparent pl-0"
              >
                {sec === "done" && <span className="ms-auto flex flex-none items-center"><TodayMarks /></span>}
              </SectionHead>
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
    <section data-inbox-section="review">
      <AutomationAttentionRows stacked={stacked} />
      {waitingCount === 0 ? (
        <p data-inbox-empty-review className="m-0 text-(length:--inbox-fs-meta)/[var(--inbox-lh-meta)] text-soft">
          {tt("home.turnNone")}
        </p>
      ) : (
        <>
          {activeReviewDays.map((day) => (
            <Fragment key={day.key}>
              <DayLine day={day} count={showDayCounts ? day.rows.length : undefined} />
              {rowsOf(day.rows, "review")}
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
  );

  return (
    <div data-inbox-task-list={mode} data-inbox-controls className="flex min-h-0 flex-1 flex-col">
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
          {doingSection}
          {modeTabs}
          {content}
        </div>
      </ListScroll>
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
 * A day's heading on the waiting canvas, flush-left on the shared rail with a quiet editorial hairline shelf.
 * The Earlier fold shares the exact same trailing-chevron grammar as SectionHead and In progress.
 */
function DayLine({ day, count, fold }: { day?: Day<Listed>; count?: number; fold?: { open: boolean; onToggle: () => void } }) {
  const { name, date } = useDayWords(day);
  const words = (
    <>
      <span data-inbox-day-name className="shrink-0 whitespace-nowrap">{name}</span>
      {count !== undefined && count > 0 && <span data-inbox-count className="shrink-0 tabular-nums">{count}</span>}
    </>
  );
  return (
    <div data-inbox-day-line data-day-fold={fold ? "true" : undefined} className="flex items-center gap-(--inbox-sp-2)">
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

/**
 * Unified two-line editorial task row across desktop and phone:
 * - Zero leading status icon and zero section indentation: title and line-2 metadata align flush with headings.
 * - Unread dot sits quietly inside the row's left padding with 0px title shift; pending arc sits beside the time.
 * - Line 1: readable full-width task title + right-aligned time.
 * - Line 2: aligned semantic status word (only colored text on the row), quiet ID, subtle project swatch + name, and live work figures.
 */
const InboxTaskRow = memo(function InboxTaskRow({
  task: rawTask,
  row,
  dated,
  section,
  compactSpeed,
}: {
  task: Task;
  row: HomeRow | null;
  dated: boolean;
  section: TaskSection;
  compactSpeed: boolean;
}) {
  const { t } = useTranslation(["ui", "people"]);
  const { task, selected, progress, unread: changed, rowProps, titleProps } = useListedRow({ task: rawTask, row, dated });
  const look = useTaskLook(task);
  const waited = useWaitedWord(task);
  const sent = useSentMark(task);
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
        className="relative min-w-0 flex-1 cursor-pointer"
      >
        {changed && !sent && <i data-unread aria-hidden="true" />}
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
            <span id={timeId} data-inbox-row-time className="relative z-1 flex flex-none items-center gap-(--inbox-sp-1) text-xs tabular-nums">
              {sent && <SentArc task={task} say={false} inline />}
              <StatusTime task={task} />
            </span>
          </div>

          <div
            id={metaId}
            data-inbox-row-meta
            className="flex min-w-0 flex-nowrap items-baseline gap-x-(--inbox-sp-2) text-xs"
          >
            {isError && (
              <span data-inbox-status-word="error" className="inline-flex flex-none items-baseline gap-(--inbox-sp-1) font-medium text-error">
                <RowKindWord task={task} agentAfter />
              </span>
            )}
            {isTurn && (
              <span data-inbox-status-word="turn" className="inline-flex flex-none items-baseline gap-(--inbox-sp-1) font-medium text-turn">
                <RowKindWord task={task} />
              </span>
            )}
            {section === "awaited" && <AwaitedNote task={task} plain />}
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
              <span data-inbox-doing-meta className="relative z-1 ms-auto flex flex-none items-baseline gap-x-(--inbox-sp-2)">
                <ReportTime task={task} />
                <RunningRuns task={task} stacked={false} />
                <RowTokenSpeed task={task} compact={compactSpeed} inline={compactSpeed} />
              </span>
            )}
          </div>
        </div>
      </div>
    </li>
  );
});
