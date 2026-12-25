import { useEffect } from "react";
import { EFFORT_NONE } from "./series";
import { useTranslation } from "react-i18next";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useReadAppearance } from "@/components/ui/loadable";
import { useViewStore } from "@/state/view-store";
import { cn } from "@/lib/utils";
import { useTasksBreakdown, useUnitList, useUsageBreakdown } from "./data";
import { Note } from "./CompareParts";
import { PageTail } from "./DetailRows";
import { instant, spanLabel } from "./format";
import { listCount, listHeading, listMeasure, showsDays, waitingListTime } from "./lists";
import { MarkRoom, OpenMark, PRESS_ROW, ReadPart, rowName, Square } from "./parts";
import type { ListRow } from "./contract";
import type { AnalysisPlace, ListPlace, Span } from "./place";

export { CheckPane } from "./CheckPane";
export { DrillPane } from "./DrillPane";
export { CardPane } from "./ShareCard";

/** A task's outcome: its colour and its word. */
const OUTCOME = { passed: "bg-done", reworked: "bg-reworked", stopped: "bg-stopped" } as const;
const outcomeWord = (row: ListRow, say: (key: string) => string) => say(`outcome.${row.outcome ?? "none"}`);

/** The tasks of one number: how many, for which days, and each task with its own value for it, most first. */
export function ListPane({ place, project, days }: { place: AnalysisPlace; project: string | null; days: { from: string; to: string } | null }) {
  const { t } = useTranslation("analysis");
  const list = place.list!;
  const query = useUnitList(project, place.span, list);
  const row = useRowOf(project, place.span, list);
  const pages = query.data?.pages ?? [];
  const first = pages[0];
  const appearance = useReadAppearance(first !== undefined);
  const rows = pages.flatMap(page => page.rows);
  const zone = first?.head.timeZone ?? "UTC";
  // A row is named as its breakdown names it (its key is not its name); a whole of skills, tools or MCP by the breakdown.
  // An effort none was recorded for is named in the reader's language, as the chart names it.
  const member = row ? list.group === "effort" && "effort" in row && row.effort === null ? t("usage.effortNone") : rowName(row, t("tasks.noAgent"), list.group === "agent")
    : list.member === null ? list.group && t(`usage.by.${list.group}`) : null;
  // The model and effort the launches were filtered to, so a list opened again from its address says what it holds.
  const filter = [list.filter?.model, list.filter?.effort && (list.filter.effort === EFFORT_NONE ? `${t("usage.launchEffort")} ${t("usage.effortNone")}` : `${t("usage.launchEffort")} ${list.filter.effort}`)]
    .filter(Boolean).join(t("sep"));
  // Until its first page has come, the list stands as every part does (ReadPart): its shape, its failure, or offline.
  if (!first) return <ReadPart set={{ data: null, current: false, reads: [query] }} skeleton={<RegionSkeleton shape="analysisList" />}>{() => null}</ReadPart>;
  // A list of a chart's bin says its days and what it lists on one line; a number's list says its span under it.
  // A waiting list describes its snapshot in the subtitle, whether opened from a number or a bin.
  const waiting = list.set === "waitingForUser";
  const headingDays = waiting ? null : list.days;
  const span = first.head.period ?? days;
  const spanWords = waiting ? waitingListTime(first.head.period.to, first.head.today)
    : !headingDays && span ? spanLabel(span.from, span.to) : null;
  const title = listHeading(list, first.total), at = headingDays && spanLabel(headingDays.from, headingDays.to);
  const about = [member, filter, spanWords].filter(Boolean);
  const dayOf = (row: ListRow) => row.finishedAt ? instant(row.finishedAt, zone).split(" ")[0]! : null;
  const noDays = !showsDays(list, list.days ?? span);
  const measure = listMeasure(list);
  // Every line stands on the list's own columns, so the longest outcome moves no line apart from the others. Where the
  // list is narrow, the title takes a line of its own over the rest.
  const columns = noDays ? "grid-cols-[44px_minmax(0,1fr)_minmax(64px,auto)] @max-[36rem]/list:grid-cols-[44px_minmax(0,1fr)]"
    : "grid-cols-[44px_minmax(0,1fr)_minmax(48px,auto)_minmax(64px,auto)] @max-[36rem]/list:grid-cols-[44px_minmax(0,1fr)_auto]";
  const line = "col-span-full grid grid-cols-subgrid";
  return <div className={cn("@container/list", appearance.className)}>
    {/* A phone's sheet names the list over it: only its days and its count are left to say, on the line under the name. */}
    <h3 className="text-xl font-semibold narrow:hidden">{[at, title].filter(Boolean).join(t("sep"))}</h3>
    <p className="mt-0.5 text-xs text-soft">
      <span className="hidden narrow:inline">{[at, listCount(first.total), ...about].filter(Boolean).join(t("sep"))}</span>
      <span className="narrow:hidden">{about.join(t("sep"))}</span>
    </p>
    {/* An AI's use is counted on the day it ran, whenever its task ends. */}
    {list.set === "used" && <Note className="mt-1 text-xs">{t("list.usedNote")}</Note>}
    {rows.length ? <>
      <div className={cn("mt-4 grid gap-x-3", columns)}>
        {/* A heading that wraps (a narrow window, a long language) makes the line taller, never runs into the first row. */}
        <div className={cn(line, "min-h-7 items-end border-b border-line pb-1.5 text-xs text-soft")}>
          <span>{t("list.task")}</span><span className="@max-[36rem]/list:hidden" />{!noDays && <span className="text-end [word-break:auto-phrase] @max-[36rem]/list:text-start">{t("list.day")}{!measure && "\u00a0▼"}</span>}
          <span className="text-end whitespace-nowrap">{measure?.column ?? t("list.outcome")}{measure && " ▼"}<MarkRoom /></span>
        </div>
        <ul className={line}>{rows.map(row => <li key={row.id} className={cn(line, "border-b border-line")}>
          <button type="button" data-unit-row={row.id}
            onClick={event => useViewStore.getState().openTask(row.id, { reader: true, returnTo: event.currentTarget })}
            className={cn(line, PRESS_ROW, "min-h-(--control) items-center text-base @max-[36rem]/list:py-1.5 @max-[36rem]/list:text-sm")}>
            <span className="text-muted">{row.id}</span>
            <span dir="auto" className="truncate @max-[36rem]/list:order-first @max-[36rem]/list:col-span-full @max-[36rem]/list:text-base">{row.title}</span>
            {!noDays && <span className="text-end text-soft @max-[36rem]/list:text-start">{dayOf(row) ?? ""}</span>}
            <span className="inline-flex items-baseline justify-end gap-0.5 text-end font-semibold whitespace-nowrap">
              {measure && row.value !== null ? measure.write(row.value)
                : <span className="inline-flex items-center font-normal text-muted">{row.outcome && <Square className={OUTCOME[row.outcome]} />}{outcomeWord(row, t)}</span>}<OpenMark />
            </span>
          </button>
        </li>)}</ul>
      </div>
      <PageTail query={query} total={first.total} shown={rows.length} />
    </> : <p className="mt-4 text-soft">{t("list.empty")}</p>}
  </div>;
}

/**
 * The breakdown's row a list was opened from, and its row by key: for a number of the span, the breakdown's own answer
 * (already read); for a chart's bin, that bin's days, where the row may be one the span does not hold.
 */
function useRowOf(project: string | null, span: Span, list: ListPlace) {
  const group = list.group ?? "model", row = list.group !== null && list.member !== null;
  const used = list.set === "used", days = list.days ?? span;
  const tasks = useTasksBreakdown(project, days, "day", group, row && !used), usage = useUsageBreakdown(project, days, null, group, row && used);
  const read = used ? usage : tasks;
  const rows: (Parameters<typeof rowName>[0] & { key: string; effort?: string | null })[] = used
    ? (usage.data?.pages ?? []).flatMap(page => page.breakdown.rows)
    : (tasks.data?.pages ?? []).flatMap(page => page.breakdown.rows);
  const found = row ? rows.find(each => each.key === list.member) ?? null : null;
  const missing = !!row && read.data !== undefined && !found && read.hasNextPage && !read.isFetchingNextPage && !read.isFetchNextPageError;
  useEffect(() => { if (missing) void read.fetchNextPage(); }, [missing, read.fetchNextPage]);
  return found;
}
