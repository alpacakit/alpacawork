import { Fragment, useEffect, type ReactNode } from "react";
import { EFFORT_NONE } from "./series";
import { useTranslation } from "react-i18next";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useReadAppearance } from "@/components/ui/loadable";
import { useTasksBreakdown, useUnitList, useUsageBreakdown } from "./data";
import { Note } from "./CompareParts";
import { spanLabel } from "./format";
import { costColumn, heading, listCount, listMeasure, listTitle, showsDays, waitingListTime } from "./lists";
import { ReadPart, rowName, Square } from "./parts";
import type { ListRow } from "./contract";
import type { AnalysisPlace, ListPlace, Span } from "./place";
import { Swap, WaitFor } from "./swap";
import { TaskList, useArranged } from "./TaskList";

export { CheckPane } from "./CheckPane";
export { DrillPane } from "./DrillPane";
export { CardPane } from "./ShareCard";

/** A task's outcome: its colour and its word. */
const OUTCOME = { passed: "bg-done", reworked: "bg-reworked", stopped: "bg-stopped" } as const;
const outcomeWord = (row: ListRow, say: (key: string) => string) => say(`outcome.${row.outcome ?? "none"}`);

type ListProps = { place: AnalysisPlace; project: string | null; days: { from: string; to: string } | null };

/** The tasks of one number: how many, for which days, and each task with its own value for it, most first. */
export function ListPane({ place, project, days }: ListProps) {
  return <Swap choice={{ project, span: place.span, filters: {}, list: place.list }}>{({ project, span, list }) =>
    <ListBody place={{ ...place, span, list }} project={project} days={days} />}</Swap>;
}

function ListBody({ place, project, days }: ListProps) {
  const { t } = useTranslation("analysis");
  const list = place.list!;
  const arranged = useArranged();
  const query = useUnitList(project, place.span, list, arranged);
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
  if (!first) return <ReadPart whole reads={[query]} skeleton={<RegionSkeleton shape="analysisList" />}>{() => null}</ReadPart>;
  // A list of a chart's bin says its days and what it lists on one line; a number's list says its span under it.
  // A waiting list describes its snapshot in the subtitle, whether opened from a number or a bin.
  const waiting = list.set === "waitingForUser";
  const headingDays = waiting ? null : list.days;
  const span = first.head.period ?? days;
  const spanWords = waiting ? waitingListTime(first.head.period.to, first.head.today)
    : !headingDays && span ? spanLabel(span.from, span.to) : null;
  const title = heading(listTitle(list), listCount(first.total)), at = headingDays && spanLabel(headingDays.from, headingDays.to);
  const about = [member, filter, spanWords].filter(Boolean);
  const measure = listMeasure(list);
  return <div className={appearance.className}>
    {/* A phone's sheet names the list over it: only its days and its count are left to say, on the line under the name. */}
    <h3 className="text-xl font-semibold narrow:hidden">{[at, title].filter(Boolean).join(t("sep"))}</h3>
    <p className="mt-0.5 text-xs text-soft">
      <span className="hidden narrow:inline"><Joined parts={[at, listCount(first.total), ...about]} /></span>
      <span className="narrow:hidden"><Joined parts={about} /></span>
    </p>
    {/* An AI's use is counted on the day it ran, whenever its task ends. */}
    {list.set === "used" && <Note className="mt-1 text-xs">{t("list.usedNote")}</Note>}
    <TaskList query={query} rows={rows} total={first.total} zone={zone} days={showsDays(list, list.days ?? span)} arranged={arranged}
      cost={list.value === "cost" ? null : costColumn(list.set === "used")}
      amount={{ label: measure?.column ?? t("list.outcome"), sorted: !!measure, cell: row => measure ? row.value === null ? "—" : measure.write(row.value)
        : <span className="inline-flex items-center font-normal text-muted">{row.outcome && <Square className={OUTCOME[row.outcome]} />}{outcomeWord(row, t)}</span> }} />
    <WaitFor reads={[query]} />
  </div>;
}

/** What is said on one line, with the separator between; a part may be drawn (a model with its mark). */
function Joined({ parts }: { parts: ReactNode[] }) {
  const { t } = useTranslation("analysis");
  return <>{parts.filter(Boolean).map((part, at) => <Fragment key={at}>{at > 0 && t("sep")}{part}</Fragment>)}</>;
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
