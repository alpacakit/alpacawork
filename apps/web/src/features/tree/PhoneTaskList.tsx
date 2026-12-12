import { Fragment, memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { shownInReader, useViewStore } from "@/state/view-store";
import { Icon } from "@/components/ui/icon";
import { useTaskLook } from "@/components/ui/tone";
import { useConnection } from "@/data/connection";
import { useOfflineShown } from "@/data/reach";
import { pathTo, type TaskIndex } from "@/domain/tasks";
import { TodayMarks } from "@/features/analysis/TodayMarks";
import { AutomationAttentionRows } from "@/features/automations/AttentionRows";
import { ListScroll } from "@/features/shell/ListScroll";
import { cn } from "@/lib/utils";
import { drawnTaskIds, useListNavigationSource } from "./list-navigation";
import { LIST_SECTIONS, useWaitingCount, PageTail, sectionName, sectionTops, TASK_SECTION_MARK, openListedTask, useListedRow, useListedTasks, waitingAt, type Listed } from "./listed-tasks";
import { PullMark, usePullToRefresh } from "./pull-refresh";
import { TaskRowLines } from "./RowLines";
import { sectionDays, useDayWords, type Day } from "./section-fold";
import { SectionHead } from "./SectionHead";
import { ShelvedRow } from "./ShelvedRow";
import { HeadingAgents } from "./token-speed";

const FIRST_WORKING = 4;

export function PhoneTaskList() {
  const { t } = useTranslation("tree");
  const { home, index, closedCounts, today, bySection, openSections, toggleSection, finished, finishedRead } = useListedTasks({ layout: "phone" });
  const scroll = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLDivElement>(null);
  const offline = useOfflineShown();
  usePullToRefresh(scroll, sheet, mark, !offline, () => useConnection.getState().refresh());

  const waiting = useWaitingCount();
  const [more, setMore] = useState(false);
  const working = bySection.doing;
  const tops = useMemo(() => sectionTops(working, index), [working, index]);
  const belowFold = useViewStore(state => {
    const id = shownInReader(state);
    return !!id && working.findIndex(({ task }) => task.id === id) >= FIRST_WORKING;
  });
  useLayoutEffect(() => { if (belowFold) setMore(true); }, [belowFold]);

  // The pager follows exactly the groups on screen, including the two independent folds inside sections.
  const days = useMemo(() => sectionDays(bySection.review, waitingAt, today), [bySection.review, today]);
  const sections = useMemo(() => {
    const counts = { ...home.counts, review: waiting, done: closedCounts.finished };
    return LIST_SECTIONS.flatMap(id => {
      const count = counts[id];
      if (!count && id !== "review" && !(id === "done" && closedCounts.shelved)) return [];
      const open = openSections[id];
      const rows = !open || id === "review" ? [] : id === "doing" && !more ? working.slice(0, FIRST_WORKING) : bySection[id];
      const groups = open && id === "review" ? days : null;
      const earlier = openSections["review/earlier"] ? groups?.earlier?.days : undefined;
      return [{ id, count, open, rows, groups, earlier }];
    });
  }, [home.counts, waiting, closedCounts, openSections, bySection, more, working, days]);
  const navigation = useMemo(() => {
    const nodes = sections.flatMap(({ rows, groups, earlier }) =>
      groups ? [...groups.days, ...(earlier ?? [])].flatMap(day => day.rows) : rows);
    return { ids: drawnTaskIds({ nodes }), open: openListedTask };
  }, [sections]);
  useListNavigationSource(navigation);

  const rowsOf = (rows: readonly Listed[]) => rows.length > 0 && <ul className="m-0 list-none p-0">
    {rows.map(row => <PhoneRow key={row.task.id} listed={row} index={index} />)}
  </ul>;
  return <ListScroll ref={scroll} data-inbox-task-list="phone" tabIndex={0}
    className="isolate me-0 scroll-pt-(--bar-in) overscroll-y-none pe-0 outline-none focus-visible:ring-1 focus-visible:ring-line">
    <div ref={sheet} className="relative">
      <div className="relative h-0"><PullMark mark={mark} /></div>
      {sections.map(({ id, count, open, rows, groups, earlier }, at) => <Fragment key={id}>
        <SectionHead id={id} first={at === 0} name={sectionName(t, id)} count={count} mark={TASK_SECTION_MARK[id]}
          open={open} onToggle={() => toggleSection(id)} className="w-full">
          {id === "done" && <TodayMarks />}
          {id === "doing" && <span className="ml-auto flex min-w-0 shrink items-baseline pr-1.5"><HeadingAgents tops={tops} narrow /></span>}
        </SectionHead>
        {open && <>
          {id === "review" && <AutomationAttentionRows width={{ width: "100%" }} edge={false} />}
          {rowsOf(rows)}
          {id === "doing" && count > FIRST_WORKING && <button type="button" data-group-more={id} aria-expanded={more}
            onClick={() => setMore(!more)} className="flex min-h-11 w-full items-center border-b border-rule pl-list-text text-sm text-muted">
            {more ? t("home.less") : t("home.more", { count: count - FIRST_WORKING })}
          </button>}
          {groups && !count && <p className="m-0 border-b border-rule py-2 pl-list-text text-xs text-muted">{t("home.turnNone")}</p>}
          {groups?.days.map(day => <Fragment key={day.key}>
            <DayHeading day={day} count={day.rows.length} />{rowsOf(day.rows)}
          </Fragment>)}
          {groups?.earlier && <>
            <button type="button" data-list-fold="review/earlier" aria-expanded={openSections["review/earlier"]}
              onClick={() => toggleSection("review/earlier")} className="flex min-h-11 w-full items-end border-b border-rule pl-list-text">
              <DayHeading count={groups.earlier.count} />
              <Icon name="right" className={cn("mb-2 ml-1 size-3", openSections["review/earlier"] && "rotate-90")} />
            </button>
            {earlier?.map(day => <Fragment key={day.key}>
              <DayHeading day={day} />{rowsOf(day.rows)}
            </Fragment>)}
          </>}
          {id === "done" && <>
            <PageTail page={finished} read={finishedRead} root={scroll} />
            <ul className="m-0 list-none p-0 py-1"><ShelvedRow /></ul>
          </>}
        </>}
      </Fragment>)}
    </div>
  </ListScroll>;
}

function DayHeading({ day, count }: { day?: Day<Listed>; count?: number }) {
  const { name, date } = useDayWords(day);
  const { t } = useTranslation("tree");
  const words = <span className="flex items-baseline gap-1.5 pt-3 pb-1.5 text-xs text-muted">
    <span className={cn("font-medium", count !== undefined && "text-ink")}>{name}</span>
    {date && <span className="tabular-nums">{date}</span>}
    {count !== undefined && <span className="tabular-nums">{count || t("home.turnNone")}</span>}
  </span>;
  return day ? <h3 className={cn("m-0 flex items-end border-b border-rule pl-list-text font-normal", !!count && "min-h-11")}>{words}</h3> : words;
}

const PhoneRow = memo(function PhoneRow({ listed, index }: { listed: Listed; index: TaskIndex }) {
  const { t } = useTranslation("people");
  const { task, selected, unread, progress, rowProps, titleProps } = useListedRow(listed, index);
  const look = useTaskLook(task);
  const parent = !listed.dated && task.parent ? pathTo(task.id, index).at(-2)?.id : null;
  return <li {...rowProps} className="border-b border-rule">
    <div data-row-label className={cn("relative flex overflow-hidden", selected && "ring-1 ring-muted ring-inset")}>
      <TaskRowLines task={task} look={look} lifted={parent ?? null}
        unread={unread && <i aria-hidden data-unread className="block size-1.5 -translate-x-1/2 rounded-full bg-changed" />}
        counts={progress && <span data-row-progress className="flex-none">{t("line.children", { done: progress.done, total: progress.total })}</span>}
        title={(content, layout, describedBy) => <button type="button" {...titleProps} aria-describedby={describedBy}
          className={cn(layout, "after:absolute after:inset-0 after:content-['']")}>{content}</button>} />
    </div>
  </li>;
});
