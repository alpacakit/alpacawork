import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { analysisRecordStart, analysisTokenTotal, isAnalysisTallyBy } from "@alpacawork/contract/analysis";
import { tokenStep } from "@/domain/tokens";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { Seg } from "@/components/ui/tabs";
import { useWorkspaceInfo } from "@/data/queries";
import { resources } from "@/data/resources";
import { cn } from "@/lib/utils";
import type { Bucket, TasksView, UsageBreakdownView, UsageCounts, UsageView } from "./contract";
import { useTasksView, useUsageBreakdown, useUsageView } from "./data";
import { DetailBinControl, DetailTrend, type AnalysisDetailProps, type DetailSeries } from "./DetailFigures";
import { dayLabel, daysBetween, delta, format, inUnit, numberText, share, shareDelta, ticks, type Kind } from "./format";
import { Figure } from "./OverviewParts";
import { Compare, ReadPart, useReadSet, Value } from "./parts";
import { spanQuery, type ListPlace, type ListSet, type ListValue, type Span } from "./place";
import { BarChart, ChartGroup, DayAxis, Lead, Leads, Parts, Row, useScale, type Bin, type DayList, type RowSay } from "./rows";
import { EFFORT_NONE, filterQuery, type LaunchFilter } from "./series";

type SeriesBy = "model" | "effort";
type CallsBy = "skill" | "tool" | "mcp";
type Amount = "tokens" | "runMs" | "launches";
type ChoiceGroup = { key: string; value: string | null; label: string; total: number };

const NO_FILTER: LaunchFilter = { model: null, effort: null };
const HOUR = 3_600_000;
const WASTED_TREND = "var(--wasted-trend)";
const MODEL_COLORS = ["bg-series-1", "bg-series-2", "bg-series-3", "bg-series-4", "bg-series-5"];
const EFFORT_ORDER = ["minimal", "low", "medium", "high", "xhigh", "max"];
const EFFORT_COLORS = ["bg-effort-1", "bg-effort-2", "bg-effort-3", "bg-effort-4", "bg-effort-5", "bg-effort-6"];
const OTHER_EFFORT_COLORS = ["bg-series-2", "bg-series-4", "bg-series-5", "bg-series-3"];
const REST = "bg-series-other";
const NONE = "bg-effort-none";
const OPEN_SELECT = "h-7 max-w-full min-w-0 truncate rounded-md border border-line bg-lit ps-2 pe-6 text-sm text-ink hover:bg-hover focus-visible:outline-2 focus-visible:outline-ink";

const tokens = (counts: UsageCounts) => analysisTokenTotal(counts.tokens);
const wasted = ({ wasted: { stopped, stalled } }: UsageCounts) => stopped + stalled;
const wastedShare = (counts: UsageCounts) => tokens(counts) ? wasted(counts) / tokens(counts) : null;
const shareOf = (part: number, whole: number) => whole ? share(part / whole) : "";

function listOf(set: ListSet, value: ListValue | null,
  extra?: Partial<Pick<ListPlace, "group" | "member" | "filter">>): ListPlace {
  return { set, value, group: extra?.group ?? null, member: extra?.member ?? null,
    ...(extra?.filter ? { filter: extra.filter } : {}) };
}

function dayList(bin: Bin, list: ListPlace): DayList {
  return { set: list.set, value: list.value, group: list.group, member: list.member, from: bin.from, to: bin.to, filter: list.filter ?? null };
}

/** The scale top of a per-finished line: the span's steady bins lead, and the 90th percentile of the whole record keeps its course. */
function lineTop(values: (number | null)[], steady: (at: number) => boolean, inSpan: (at: number) => boolean = () => true): number {
  const has = (at: number) => values[at] !== null && values[at] !== undefined;
  const pick = (keep: (at: number) => boolean) => values.filter((_, at) => has(at) && keep(at)) as number[];
  const spanSteady = pick(at => inSpan(at) && steady(at));
  const span = spanSteady.length ? spanSteady : pick(inSpan);
  const shown = pick(steady).sort((a, b) => a - b);
  const p90 = shown.length ? shown[Math.ceil(shown.length * 0.9) - 1]! : 0;
  const marks = ticks(Math.max(0, p90, ...span), 1, false);
  return marks[marks.length - 1] || 1;
}

function choiceGroups(by: SeriesBy, rows: UsageBreakdownView["breakdown"]["rows"]): ChoiceGroup[] {
  const groups: ChoiceGroup[] = rows.map(row => ({
    key: row.key,
    value: by === "model" ? row.model?.name ?? row.label : row.effort ?? null,
    label: row.label,
    total: row.counts.launches,
  })).filter(group => group.total > 0);
  const rank = (value: string | null) => value === null ? EFFORT_ORDER.length + 1
    : EFFORT_ORDER.includes(value) ? EFFORT_ORDER.indexOf(value) : EFFORT_ORDER.length;
  return by === "model"
    ? groups.sort((a, b) => b.total - a.total || a.label.localeCompare(b.label))
    : groups.sort((a, b) => rank(a.value) - rank(b.value) || a.label.localeCompare(b.label));
}

function colourBook(by: SeriesBy, groups: readonly ChoiceGroup[]) {
  const book = new Map<string, string>();
  let other = 0;
  for (const group of groups) {
    book.set(group.key, by === "model" ? MODEL_COLORS[book.size] ?? REST
      : group.value === null ? NONE
      : EFFORT_ORDER.includes(group.value) ? EFFORT_COLORS[EFFORT_ORDER.indexOf(group.value)]!
      : OTHER_EFFORT_COLORS[other++] ?? REST);
  }
  return {
    colorOf: (key: string, value: string | null) => book.get(key) ?? (by === "effort" && value === null ? NONE : REST),
    order: new Map([...book.keys()].map((key, at) => [key, at])),
  };
}

/** Launches by model or effort over the whole record under the applied filter, with the selected span's rows. */
function useLaunchBreakdown(project: string | null, span: Span, bucket: Bucket, by: SeriesBy, filter: LaunchFilter) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({
    ...resources.analysisView<UsageBreakdownView>(root, "usage", {
      project, ...spanQuery(span), bucket, by, view: "history-breakdown", ...filterQuery(filter),
    }),
  });
}

/** Whole-record model and effort lists, read without a bucket only to name and colour launch groups and fill the filters. */
function useLaunchChoices(project: string | null, by: SeriesBy) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({
    ...resources.analysisView<UsageBreakdownView>(root, "usage", {
      project, ...spanQuery({ period: "all" }), by, view: "breakdown",
    }),
  });
}

/**
 * Tokens, launches, run time and finished tasks for the selected span, with the span before and the whole record on the
 * same row, and their whole-record trend by day, week or month. Per-finished values show the tasks finished in each
 * interval as their denominator; the wasted share is the part of tokens spent by stopped tasks and tasks awaiting
 * review or on hold. Launches are stacked by model or effort under a filter that every opened task list keeps. Skills,
 * tools and MCP have their own section, read only for the selected kind.
 */
export function UsageHistoryDetails({ project, span, openList }: AnalysisDetailProps) {
  const [bucket, setBucket] = useState<Bucket>("day");
  const usage = useUsageView(project, span, bucket, null, true, "history");
  const tasks = useTasksView(project, span, bucket, null);
  const [launchBy, setLaunchBy] = useState<SeriesBy>("model");
  const [filter, setFilter] = useState<LaunchFilter>(NO_FILTER);
  const launches = useLaunchBreakdown(project, span, bucket, launchBy, filter);
  const modelChoices = useLaunchChoices(project, "model");
  const effortChoices = useLaunchChoices(project, "effort");
  const set = useReadSet("usage-history", [usage, tasks, launches, modelChoices, effortChoices]);
  return <div className="space-y-4 pb-5" data-analysis-detail="usage-history">
    <DetailBinControl bucket={bucket} onChange={setBucket} />
    <ReadPart set={set} skeleton={<RegionSkeleton shape="analysisOverview" />}>
      {([usageData, taskData, launchData, models, efforts]) => <UsageHistory
        view={usageData as UsageView} tasks={taskData as TasksView} launchView={launchData as UsageBreakdownView}
        modelChoices={models as UsageBreakdownView} effortChoices={efforts as UsageBreakdownView}
        bucket={bucket} launchBy={launchBy} setLaunchBy={setLaunchBy}
        filter={filter} setFilter={setFilter} project={project} span={span} openList={openList} />}
    </ReadPart>
  </div>;
}

function UsageHistory({ view, tasks, launchView, modelChoices, effortChoices, bucket, launchBy, setLaunchBy,
  filter, setFilter, project, span, openList }: {
  view: UsageView; tasks: TasksView; launchView: UsageBreakdownView; modelChoices: UsageBreakdownView; effortChoices: UsageBreakdownView;
  bucket: Bucket; launchBy: SeriesBy; setLaunchBy: (by: SeriesBy) => void;
  filter: LaunchFilter; setFilter: (filter: LaunchFilter) => void;
  project: string | null; span: Span; openList: AnalysisDetailProps["openList"];
}) {
  const { t } = useTranslation("analysis");
  const head = view.head, days = head.period;
  const points = view.series?.points ?? [];
  if (head.firstDay === null || !points.length) return <p className="text-sm text-muted">{t("overview.empty")}</p>;
  const bins: Bin[] = points.map(({ from, to, complete }) => ({ from, to, complete }));
  const length = daysBetween(days.from, days.to);
  const now = view.counts.value, before = view.counts.previous;
  const finished = tasks.counts.value, finishedBefore = tasks.counts.previous;
  const whole = analysisRecordStart(head) === days.from && head.today === days.to;
  const ever = whole ? null : view.ever;
  const taskEver = whole ? null : tasks.ever ?? null;
  const open = (set: ListSet, value: ListValue | null) => () => openList(listOf(set, value));
  return <div className="space-y-5">
    <Leads>
      <Lead name={t("usage.tokens")} value={<Value big kind="tokens" value={tokens(now)} onOpen={open("used", "tokens")} />}
        compare={<Compare kind="tokens" value={tokens(now)} previous={before ? tokens(before) : null} length={length} />}
        ever={ever ? format("tokens", tokens(ever)) : null} />
      <Lead name={t("usage.runMs")} value={<Value big kind="hours" value={now.runMs} onOpen={open("used", "runMs")} />}
        compare={<Compare kind="hours" value={now.runMs} previous={before?.runMs ?? null} length={length} />}
        ever={ever ? format("hours", ever.runMs) : null} />
      <Lead name={t("usage.launches")} value={<Value big kind="times" value={now.launches} onOpen={open("used", "launches")} />}
        compare={<Compare kind="times" value={now.launches} previous={before?.launches ?? null} length={length} />}
        ever={ever ? format("times", ever.launches) : null} />
      <Lead name={t("tasks.finished")} value={<Value big kind="tasks" value={finished.finished} onOpen={open("finished", null)} />}
        compare={<Compare kind="tasks" value={finished.finished} previous={finishedBefore?.finished ?? null} length={length} />}
        ever={taskEver ? format("tasks", taskEver.counts.finished) : null} />
    </Leads>
    <p className="text-xs leading-relaxed text-soft">{t("details.usageBasis")}</p>
    <UsageCharts view={view} tasks={tasks} launchView={launchView} modelChoices={modelChoices} effortChoices={effortChoices}
      bins={bins} bucket={bucket} launchBy={launchBy} setLaunchBy={setLaunchBy} filter={filter} setFilter={setFilter}
      openList={openList} />
    <CallsHistory project={project} span={span} bucket={bucket} bins={bins} openList={openList} />
  </div>;
}

function Num({ label, kind, value, previous, length, onOpen, beside, after, className }: {
  label: string; kind: Kind; value: number | null; previous: number | null; length: number; onOpen?: () => void;
  beside?: ReactNode; after?: ReactNode; className?: string;
}) {
  return <div className={cn("min-w-0", className ?? "w-43 narrow:w-auto")}>
    <div className="mb-1 flex items-baseline text-base whitespace-nowrap text-muted">{label}</div>
    <Value kind={kind} value={value} onOpen={value ? onOpen : undefined} />
    {beside}
    {value !== null && <Compare kind={kind} value={value} previous={previous} length={length} />}
    {after}
  </div>;
}

function lineValue(written: string) {
  return <><b className="font-semibold tabular-nums">{written}</b><i aria-hidden className="inline-block size-3 flex-none" /></>;
}

function UsageCharts({ view, tasks, launchView, modelChoices, effortChoices, bins, bucket, launchBy, setLaunchBy,
  filter, setFilter, openList }: {
  view: UsageView; tasks: TasksView; launchView: UsageBreakdownView; modelChoices: UsageBreakdownView; effortChoices: UsageBreakdownView;
  bins: Bin[]; bucket: Bucket; launchBy: SeriesBy; setLaunchBy: (by: SeriesBy) => void;
  filter: LaunchFilter; setFilter: (filter: LaunchFilter) => void; openList: AnalysisDetailProps["openList"];
}) {
  const { t } = useTranslation("analysis");
  const head = view.head, days = head.period, today = head.today;
  const points = view.series?.points ?? [];
  const dataBucket = view.series?.bucket ?? bucket;
  const length = daysBetween(days.from, days.to);
  const now = view.counts.value, before = view.counts.previous;
  const finished = tasks.counts.value, finishedBefore = tasks.counts.previous;
  const taskSeries = tasks.series?.points;
  const taskPoints = taskSeries && taskSeries.length === points.length
    && taskSeries.every((point, at) => point.from === points[at]!.from && point.to === points[at]!.to) ? taskSeries : null;
  const finishedOn = (at: number) => taskPoints?.[at]?.counts.finished ?? 0;
  const steady = (at: number) => finishedOn(at) >= 10;

  const modelGroups = choiceGroups("model", modelChoices.breakdown.rows);
  const effortGroups = choiceGroups("effort", effortChoices.breakdown.rows);
  const activeBy: SeriesBy = launchView.breakdown.by === "effort" ? "effort" : "model";
  const chosenBook = colourBook(activeBy, activeBy === "model" ? modelGroups : effortGroups);
  const breakdown = launchView.breakdown;
  const rawGroups = (breakdown.groups ?? []).map(group => ({
    key: group.key, value: group.value ?? null, label: group.label, total: group.total,
  }));
  const launchParts = rawGroups
    .map(group => ({ ...group, color: chosenBook.colorOf(group.key, group.value) }))
    .sort((a, b) => (chosenBook.order.get(a.key) ?? Number.MAX_SAFE_INTEGER) - (chosenBook.order.get(b.key) ?? Number.MAX_SAFE_INTEGER)
      || b.total - a.total || a.label.localeCompare(b.label));
  const positionOf = new Map(rawGroups.map((group, at) => [at, launchParts.findIndex(part => part.key === group.key)]));
  const launchSeries = breakdown.series && breakdown.series.length === points.length ? breakdown.series : null;
  const launchBinCounts: [number, number][][] = points.map((_, at) => {
    const bin = launchSeries?.[at];
    if (!bin) return [];
    const sums = new Map<number, number>();
    for (const [groupAt, count] of bin.counts) {
      const index = positionOf.get(groupAt);
      if (index !== undefined && index >= 0) sums.set(index, (sums.get(index) ?? 0) + count);
    }
    return [...sums].sort((a, b) => a[0] - b[0]);
  });
  const launchBinTotal = (at: number) => launchBinCounts[at]!.reduce((sum, [, count]) => sum + count, 0);
  const spanPartCounts = launchParts.map(() => 0);
  for (const row of breakdown.rows) {
    const index = launchParts.findIndex(part => part.key === row.key);
    if (index >= 0) spanPartCounts[index] = (spanPartCounts[index] ?? 0) + row.counts.launches;
  }
  const spanLaunchTotal = spanPartCounts.reduce((sum, value) => sum + value, 0);
  const everLaunchTotal = rawGroups.reduce((sum, group) => sum + group.total, 0);
  const appliedFilter: LaunchFilter = {
    model: breakdown.filters.model,
    effort: breakdown.filters.effortMissing ? EFFORT_NONE : breakdown.filters.effort,
  };
  const isFiltered = appliedFilter.model !== null || appliedFilter.effort !== null;
  const launchName = (part: { value: string | null; label: string }) =>
    activeBy === "effort" && part.value === null ? t("usage.effortNone") : part.label;

  const kinds: Record<Amount, Kind> = { tokens: "tokens", runMs: "hours", launches: "times" };
  const amount: Record<Amount, (at: number) => number> = {
    tokens: at => tokens(points[at]!.counts),
    runMs: at => points[at]!.counts.runMs,
    launches: launchBinTotal,
  };
  const startsInSpan = (at: number) => !!bins[at] && bins[at]!.from <= days.to && bins[at]!.to >= days.from;
  const inSpan = (at: number) => startsInSpan(at);
  const spanMost = (read: (at: number) => number) =>
    Math.max(0, ...bins.map((_, at) => startsInSpan(at) ? read(at) : 0));
  const countUnit = (kind: "times" | "tasks") => t("unit.countWords") === "no" ? ""
    : t(kind === "times" ? "unit.times_other" : "unit.tasks_other", { count: 2 });
  const unitOf = (kind: Kind, top: number): [number, string, boolean] => {
    const step = kind === "tokens" ? tokenStep(top) : null;
    if (kind === "hours") return [HOUR, t("unit.hours"), false];
    if (step) return [step.at, step.unit, false];
    return [1, kind === "times" ? countUnit("times") : kind === "tasks" ? countUnit("tasks") : "", true];
  };
  const scaleArgs = (key: Amount) => {
    const most = spanMost(amount[key]);
    const [unit, name, wholeOnly] = unitOf(kinds[key], most);
    return [most, unit, name, wholeOnly] as const;
  };
  const scales = {
    finished: useScale(spanMost(finishedOn), 1, countUnit("tasks"), true),
    tokens: useScale(...scaleArgs("tokens")),
    runMs: useScale(...scaleArgs("runMs")),
    launches: useScale(...scaleArgs("launches")),
  };
  const perFinished = (key: Amount) => points.map((_, at) => taskPoints && finishedOn(at) ? amount[key](at) / finishedOn(at) : null);
  const per: Record<Amount, (number | null)[]> = {
    tokens: perFinished("tokens"), runMs: perFinished("runMs"), launches: perFinished("launches"),
  };
  const lineLabel = (kind: Amount, top: number) => kind === "tokens" ? format("tokens", top)
    : kind === "runMs" ? format("hours", top)
    : inUnit(numberText(Math.round(top * 100) / 100), countUnit("times"));
  const overlay = (key: Amount) => {
    const values = per[key], top = lineTop(values, steady, inSpan);
    return { values, top, label: lineLabel(key, top), faint: (at: number) => !steady(at) };
  };
  const overlays = taskPoints ? {
    tokens: overlay("tokens"),
    runMs: overlay("runMs"),
    launches: isFiltered ? undefined : overlay("launches"),
  } : null;
  const shares = points.map(point => wastedShare(point.counts));
  const percentages = shares.map(value => value === null ? null : value * 100);
  const shareTop = Math.max(1, Math.min(100, lineTop(percentages, () => true, inSpan)));
  const shareLine = { name: t("details.wastedShare"), color: WASTED_TREND };
  const shareOverlay = { values: percentages, top: shareTop, label: `${numberText(shareTop)}%`, color: WASTED_TREND };
  const currentShare = wastedShare(now);
  const finishedBase = (at: number) => t("details.finishedBase", { count: finishedOn(at) });
  const perLine = (key: Amount) => taskPoints ? {
    name: t("details.perFinished"),
    base: finishedBase,
    value: (at: number) => {
      const value = per[key][at];
      return value === null || value === undefined ? "—" : format(kinds[key], value);
    },
  } : undefined;
  const tokenPerLine = perLine("tokens");
  const perNow = (key: Amount) => {
    if (!finished.finished) return null;
    return (key === "tokens" ? tokens(now) : key === "runMs" ? now.runMs : now.launches) / finished.finished;
  };
  const perBefore = (key: Amount) => {
    if (!finishedBefore?.finished || !before) return null;
    return (key === "tokens" ? tokens(before) : key === "runMs" ? before.runMs : before.launches) / finishedBefore.finished;
  };
  const perEntry = (key: Amount) => {
    if (!taskPoints) return undefined;
    const value = perNow(key), previous = perBefore(key);
    return {
      name: t("details.perFinished"),
      value: lineValue(value === null ? "—" : format(kinds[key], value)),
      gap: value !== null && previous !== null ? <span className="text-muted">{delta(kinds[key], value, previous)}</span> : null,
      base: t("details.finishedBase", { count: finished.finished }),
    };
  };

  const tokenParts = [
    { color: "", name: t("usage.output"), value: "output" as const, read: (counts: UsageCounts) => counts.tokens.output },
    { color: "", name: t("usage.input"), value: "input" as const, read: (counts: UsageCounts) => counts.tokens.input },
    { color: "", name: t("usage.cache"), value: "cache" as const, read: (counts: UsageCounts) => counts.tokens.cache },
  ];
  const wasteParts = [
    { color: "bg-stopped-part", name: t("details.wastedStopped"), value: "wastedStopped" as const, read: (counts: UsageCounts) => counts.wasted.stopped },
    { color: "bg-stalled-part", name: t("details.wastedStalled"), value: "wastedStalled" as const, read: (counts: UsageCounts) => counts.wasted.stalled },
  ];
  const allTokenParts = [...tokenParts, ...wasteParts];
  const partOf = (kind: Kind, value: number, set: ListSet, valueKey: ListValue | null,
    extra?: Partial<Pick<ListPlace, "group" | "member" | "filter">>) => ({
    value: <Value small kind={kind} value={value} />,
    onOpen: value ? () => openList(listOf(set, valueKey, extra)) : undefined,
  });
  const onBin = (list: ListPlace) => (bin: Bin): DayList => dayList(bin, list);

  const tokenSpanParts = allTokenParts.map(({ color, name, value, read }) => {
    const amount = read(now);
    return { color, name, value: <Value small kind="tokens" value={amount} />,
      onOpen: amount ? () => openList(listOf("used", value)) : undefined };
  });
  const spanShare = { ...shareLine, value: lineValue(currentShare === null ? "—" : share(currentShare)),
    gap: <span className="text-muted">{shareDelta(currentShare, before ? wastedShare(before) : null)}</span> };
  const spanPerTokens = perEntry("tokens");

  const finishedParts = (counts: { passed: number; reworked: number; stopped: number }) => [
    { color: "bg-done", name: t("outcome.passed"), value: format("tasks", counts.passed),
      list: counts.passed ? onBin(listOf("passed", "lead")) : undefined },
    { color: "bg-reworked", name: t("outcome.reworked"), value: format("tasks", counts.reworked),
      list: counts.reworked ? onBin(listOf("reworked", "lead")) : undefined },
    { color: "bg-stopped-part", name: t("outcome.stopped"), value: format("tasks", counts.stopped),
      list: counts.stopped ? onBin(listOf("stopped", null)) : undefined },
  ];

  const finishedSay: RowSay | null = taskPoints ? {
    name: t("tasks.finished"),
    total: at => format("tasks", finishedOn(at)),
    list: bin => dayList(bin, listOf("finished", null)),
    parts: at => finishedParts(taskPoints[at]!.counts),
  } : null;
  const tokenSay: RowSay = {
    name: t("usage.tokens"),
    total: at => format("tokens", amount.tokens(at)),
    list: onBin(listOf("used", "tokens")),
    line: [{ ...shareLine, value: at => shares[at] === null ? "—" : share(shares[at]!) },
      ...(tokenPerLine ? [tokenPerLine] : [])],
    parts: at => allTokenParts.map(({ color, name, value, read }) => {
      const total = read(points[at]!.counts);
      return { color, name, value: format("tokens", total),
        list: total ? onBin(listOf("used", value)) : undefined };
    }),
  };
  const runMsSay: RowSay = {
    name: t("usage.runMs"),
    total: at => format("hours", amount.runMs(at)),
    list: onBin(listOf("used", "runMs")),
    line: perLine("runMs"),
  };
  const launchSpanParts = launchParts.flatMap((part, index) => {
    const value = spanPartCounts[index] ?? 0;
    if (!value) return [];
    return [{ color: part.color, name: launchName(part), value: <Value small kind="times" value={value} />,
      share: shareOf(value, spanLaunchTotal),
      onOpen: () => openList(listOf("used", "launches", {
        group: activeBy, member: part.key, ...(isFiltered ? { filter: appliedFilter } : {}),
      })) }];
  });
  const newConversationsPart = { color: "", name: t("usage.newConversations"),
    ...partOf("times", now.newConversations, "used", "newConversations"), share: shareOf(now.newConversations, now.launches) };
  const launchesSay: RowSay = {
    name: t("usage.launches"),
    total: at => format("times", launchBinTotal(at)),
    list: bin => dayList(bin, listOf("used", "launches", isFiltered ? { filter: appliedFilter } : undefined)),
    line: isFiltered ? undefined : perLine("launches"),
    parts: at => [
      ...launchParts.flatMap((part, index) => {
        const value = launchBinCounts[at]!.find(([position]) => position === index)?.[1] ?? 0;
        if (!value) return [];
        return [{
          color: part.color, name: launchName(part), value: format("times", value), share: shareOf(value, launchBinTotal(at)),
          list: (bin: Bin) => dayList(bin, listOf("used", "launches", {
            group: activeBy, member: part.key, ...(isFiltered ? { filter: appliedFilter } : {}),
          })),
        }];
      }),
      ...(!isFiltered ? [{
        color: "", name: t("usage.newConversations"), value: format("times", points[at]!.counts.newConversations),
        share: shareOf(points[at]!.counts.newConversations, launchBinTotal(at)),
        list: points[at]!.counts.newConversations ? onBin(listOf("used", "newConversations")) : undefined,
      }] : []),
    ],
  };

  const first = taskPoints ? 1 : 0;
  const rows: RowSay[] = [...(finishedSay ? [finishedSay] : []), tokenSay, runMsSay, launchesSay];
  const openDay = (entry: DayList) => {
    if ("drill" in entry) return;
    const { from, to, set, value, group = null, member = null, filter } = entry;
    openList({ set, value, group, member, filter, days: { from, to } });
  };

  return <div className="space-y-2">
    <ChartGroup bins={bins} span={days} today={today} bucket={dataBucket} rows={rows} open={openDay}>
      <div key={`${bins.length}:${bins[0]?.from ?? ""}:${bins.at(-1)?.to ?? ""}`}>
        {taskPoints && finishedSay && <Row row={0} className="border-t-0" left={<>
          <Num label={t("tasks.finished")} kind="tasks" value={finished.finished} previous={null} length={length}
            onOpen={() => openList(listOf("finished", null))} />
          <Parts items={[
            { color: "bg-done", name: t("outcome.passed"), ...partOf("tasks", finished.passed, "passed", "lead") },
            { color: "bg-reworked", name: t("outcome.reworked"), ...partOf("tasks", finished.reworked, "reworked", "lead") },
            { color: "bg-stopped-part", name: t("outcome.stopped"), ...partOf("tasks", finished.stopped, "stopped", null) },
          ]} />
        </>}>
          <BarChart row={0} height="h-22 narrow:h-18" scale={scales.finished} grow
            values={at => {
              const counts = taskPoints[at]!.counts;
              return [["bg-done", counts.passed, 0], ["bg-reworked", counts.reworked, 1], ["bg-stopped-part", counts.stopped, 2]];
            }} />
        </Row>}
        <Row row={first} className={taskPoints ? undefined : "border-t-0"} left={<>
          <Num label={t("usage.tokens")} kind="tokens" value={tokens(now)} previous={null} length={length}
            onOpen={() => openList(listOf("used", "tokens"))} />
          {now.tokensUnknown > 0 && <p className="mt-1 text-xs text-soft">{t("details.tokensUnknown", { count: now.tokensUnknown })}</p>}
          <Parts items={tokenSpanParts} line={[spanShare, ...(spanPerTokens ? [spanPerTokens] : [])]} />
        </>}>
          <BarChart row={first} height="h-56 narrow:h-22" scale={scales.tokens} tone="working" grow
            overlay={[shareOverlay, ...(overlays ? [overlays.tokens] : [])]}
            values={at => {
              const counts = points[at]!.counts;
              const waste: [string, number, number][] = wasteParts.map(({ color, read }, index) =>
                [color, read(counts), tokenParts.length + index]);
              return [...waste, ["", tokens(counts) - wasted(counts)] as [string, number]];
            }} />
        </Row>
        <Row row={first + 1} left={<>
          <Num label={t("usage.runMs")} kind="hours" value={now.runMs} previous={null} length={length}
            onOpen={() => openList(listOf("used", "runMs"))} />
          <Parts line={perEntry("runMs")} />
        </>}>
          <BarChart row={first + 1} height="h-20 narrow:h-16" scale={scales.runMs} tone="working" grow
            overlay={overlays?.runMs} values={at => [["", amount.runMs(at)]]} />
        </Row>
        <Row row={first + 2} left={<>
          <Num label={t("usage.launches")} kind="times" value={isFiltered ? spanLaunchTotal : now.launches} previous={null} length={length}
            onOpen={() => openList(listOf("used", "launches", isFiltered ? { filter: appliedFilter } : undefined))}
            after={isFiltered ? <p className="mt-1 text-xs text-soft">{t("lead.ever", { value: format("times", everLaunchTotal) })}</p> : undefined} />
          <LaunchControls launchBy={launchBy} setLaunchBy={setLaunchBy} filter={filter} setFilter={setFilter}
            modelGroups={modelGroups} effortGroups={effortGroups} />
          <Parts items={[...launchSpanParts, ...(!isFiltered ? [newConversationsPart] : [])]}
            line={!isFiltered ? perEntry("launches") : undefined} />
        </>}>
          <BarChart row={first + 2} height="h-30 narrow:h-24" scale={scales.launches} grow
            overlay={overlays?.launches}
            values={at => launchBinCounts[at]!.map(([index, value]) => {
              const part = launchParts[index]!;
              return [part.color, value, index] as [string, number, number];
            })} />
          <DayAxis />
        </Row>
      </div>
    </ChartGroup>
    <div className="space-y-1 pt-2 text-xs leading-relaxed text-soft">
      <p>{t("details.perFinishedBasis")}</p>
      <p>{t("details.wastedShareBasis")}</p>
    </div>
  </div>;
}

function LaunchControls({ launchBy, setLaunchBy, filter, setFilter, modelGroups, effortGroups }: {
  launchBy: SeriesBy; setLaunchBy: (by: SeriesBy) => void; filter: LaunchFilter; setFilter: (filter: LaunchFilter) => void;
  modelGroups: readonly ChoiceGroup[]; effortGroups: readonly ChoiceGroup[];
}) {
  const { t } = useTranslation("analysis");
  const options = (by: SeriesBy): [string, string][] => {
    if (by === "model") {
      const list: [string, string][] = modelGroups.map(group => [group.value ?? group.key, group.label]);
      if (filter.model !== null && !list.some(([value]) => value === filter.model)) list.push([filter.model, filter.model]);
      return list;
    }
    const list: [string, string][] = effortGroups.map(group => [
      group.value === null ? EFFORT_NONE : group.value,
      group.value === null ? t("usage.effortNone") : group.label,
    ]);
    if (filter.effort !== null && !list.some(([value]) => value === filter.effort)) {
      list.push([filter.effort, filter.effort === EFFORT_NONE ? t("usage.effortNone") : filter.effort]);
    }
    return list;
  };
  const set = (by: SeriesBy, value: string) => setFilter({ ...filter, [by]: value || null });
  return <div className="mt-3 flex flex-col gap-2">
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="text-xs text-muted">{t("details.launchColor")}</span>
      <Seg label={t("details.launchColor")} value={launchBy} onChange={setLaunchBy}
        items={[["model", t("usage.by.model")], ["effort", t("usage.by.effort")]]} />
    </div>
    <div className="flex flex-wrap gap-2">
      {(["model", "effort"] as const).map(by => {
        const value = by === "model" ? filter.model ?? "" : filter.effort ?? "";
        return <select key={by} aria-label={t(`usage.by.${by}`)} value={value} onChange={event => set(by, event.target.value)}
          className={cn(OPEN_SELECT, value && "border-ink font-semibold")}>
          <option value="">{t(by === "model" ? "overview.allModels" : "overview.allEfforts")}</option>
          {options(by).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>;
      })}
    </div>
  </div>;
}

function CallsHistory({ project, span, bucket, bins, openList }: {
  project: string | null; span: Span; bucket: Bucket; bins: Bin[]; openList: AnalysisDetailProps["openList"];
}) {
  const { t } = useTranslation("analysis");
  const [callsBy, setCallsBy] = useState<CallsBy>("skill");
  const read = useUsageBreakdown(project, span, bucket, callsBy);
  const set = useReadSet("usage-calls", [read]);
  return <section className="border-t border-rule pt-5">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <h3 className="text-base font-semibold">{t("usage.calls")}</h3>
      <Seg label={t("usage.calls")} value={callsBy} onChange={setCallsBy}
        items={[["skill", t("usage.by.skill")], ["tool", t("usage.by.tool")], ["mcp", t("usage.by.mcp")]]} />
    </div>
    <ReadPart set={set} skeleton={<RegionSkeleton shape="analysisSection" />}>
      {([data]) => <CallsContent view={data as UsageBreakdownView} bucket={bucket} bins={bins} openList={openList} />}
    </ReadPart>
  </section>;
}

function CallsContent({ view, bucket, bins, openList }: {
  view: UsageBreakdownView; bucket: Bucket; bins: readonly Bin[]; openList: AnalysisDetailProps["openList"];
}) {
  const { t } = useTranslation("analysis");
  const { head, breakdown } = view;
  const since = breakdown.since, counted = breakdown.counted;
  const shownBy = isAnalysisTallyBy(breakdown.by) ? breakdown.by : "skill";
  if (since === null || counted === null) return <p className="mt-3 text-sm text-muted">{t("usage.none")}</p>;
  const days = head.period, length = daysBetween(days.from, days.to);
  const groups = breakdown.groups ?? [];
  const periodEndedBeforeCount = days.to < since;
  const currentCalls = counted.value.calls, previousCalls = counted.previous?.calls ?? null;
  const allTime = groups.reduce((sum, group) => sum + group.total, 0);
  const named = groups.length <= MODEL_COLORS.length + 1 ? groups.length : MODEL_COLORS.length;
  const hasRest = groups.length > named;
  const parts: { key: string | null; label: string; color: string }[] = groups.slice(0, named)
    .map((group, at) => ({ key: group.key, label: group.label, color: MODEL_COLORS[at] ?? REST }));
  if (hasRest) parts.push({ key: null, label: t("details.others"), color: REST });
  const partIndex = new Map(groups.map((group, at) => [group.key, Math.min(at, named)]));
  const spanSums = parts.map(() => 0);
  for (const row of breakdown.rows) {
    if (!row.calls) continue;
    const at = partIndex.get(row.key);
    if (at === undefined) continue;
    spanSums[at] = (spanSums[at] ?? 0) + row.calls;
  }
  const series = breakdown.series && breakdown.series.length === bins.length ? breakdown.series : null;
  const detailSeries: DetailSeries[] = parts.map((part, at) => ({
    label: part.label,
    color: part.color,
    total: spanSums[at] ?? 0,
    values: bins.map((_, index) => {
      const bin = series?.[index];
      if (!bin) return null;
      let sum = 0;
      for (const [groupAt, count] of bin.counts) if (Math.min(groupAt, named) === at) sum += count;
      return sum;
    }),
    ...(part.key !== null ? { list: { set: "used" as const, value: "calls" as const, group: shownBy, member: part.key } } : {}),
  }));
  const openAll = () => openList(listOf("used", "calls", { group: shownBy }));
  return <div className="mt-3 space-y-2">
    <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
      <div>
        {periodEndedBeforeCount ? <p className="text-sm text-muted">{t("usage.none")}</p> : <>
          <Figure label={t("usage.calls")} value={format("times", currentCalls)} open={currentCalls ? openAll : undefined} />
          {currentCalls > 0 && <Compare kind="times" value={currentCalls} previous={previousCalls} length={length} />}
          {allTime > 0 && <p className="text-xs text-soft">{t("lead.ever", { value: format("times", allTime) })}</p>}
        </>}
      </div>
      <p className="text-xs leading-relaxed text-soft">{t("details.callsSince", { date: dayLabel(since) })}</p>
    </div>
    <p className="text-xs leading-relaxed text-soft">{t("details.callsBasis")}</p>
    {series && detailSeries.length > 0 && <DetailTrend title={t("details.callsTrend")} head={head} bucket={bucket}
      bins={bins} series={detailSeries} kind="times" openList={openList} />}
  </div>;
}
