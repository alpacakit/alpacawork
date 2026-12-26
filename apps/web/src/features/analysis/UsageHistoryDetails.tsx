import { useTranslation } from "react-i18next";
import { analysisRecordStart, analysisTokenTotal, isAnalysisTallyBy } from "@alpacawork/contract/analysis";
import { tokenStep } from "@/domain/tokens";
import { MoreLine } from "@/components/ui/disclosure";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { Seg } from "@/components/ui/tabs";
import type { Bucket, CostTasksView, CostUsageView, TasksView, UsageCounts, UsageHistoryBreakdownView, UsageView } from "./contract";
import { useTasksView, useUsageBreakdownHistory, useTasksCost, useUsageChoices, useUsageCost, useUsageView } from "./data";
import { DetailBinControl, DetailTrend, useBucket, type AnalysisDetailProps, type DetailSeries } from "./DetailFigures";
import { dayLabel, daysBetween, delta, format, share, shareDelta, type Kind } from "./format";
import { useKept } from "./kept";
import { choicePage, EFFORT_ORDER, LaunchChips, type ChoiceGroup, type ChoicePage, type SeriesBy } from "./launch-choices";
import { DrawnDays, Explained, Figure, HEADING, InfoCard, Meanings } from "./OverviewParts";
import { Compare, ReadPart, useReadSet, Value } from "./parts";
import type { ListPlace, ListSet, ListValue, Span } from "./place";
import { BarChart, barPeak, ChartGroup, DayAxis, LineLanes, Parts, Row, useScale, type Bin, type DayList, type Lane, type RowSay } from "./rows";
import { EFFORT_NONE, MODEL_COLORS, modelColors, OTHERS_COLOR, type LaunchFilter } from "./series";

type CallsBy = "skill" | "tool" | "mcp";
type Amount = "tokens" | "runMs" | "launches";
const NO_FILTER: LaunchFilter = { model: null, effort: null };
const HOUR = 3_600_000;
const WASTED_TREND = "var(--wasted-trend)";
const EFFORT_COLORS = ["bg-step-1", "bg-step-2", "bg-step-3", "bg-step-4", "bg-step-5", "bg-step-6"];
const OTHER_EFFORT_COLORS = ["bg-series-2", "bg-series-4", "bg-series-5", "bg-series-3"];
const NONE = "bg-effort-none";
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

/** Each effort's colour, by its place among all that were ever launched with. */
function effortBook(groups: readonly ChoiceGroup[]) {
  const book = new Map<string, string>();
  let other = 0;
  for (const group of groups) {
    book.set(group.key, group.value === null ? NONE
      : EFFORT_ORDER.includes(group.value) ? EFFORT_COLORS[EFFORT_ORDER.indexOf(group.value)]!
      : OTHER_EFFORT_COLORS[other++] ?? OTHERS_COLOR);
  }
  return {
    colorOf: (key: string, value: string | null) => book.get(key) ?? (value === null ? NONE : OTHERS_COLOR),
    order: new Map([...book.keys()].map((key, at) => [key, at])),
  };
}

/**
 * Tokens, launches and run time for the selected span, with the span before and the whole record on the
 * same row, and their whole-record trend by day, week or month. Per-finished values show the tasks finished in each
 * interval as their denominator; the wasted share is the part of tokens spent by stopped tasks and tasks awaiting
 * review or on hold. Launches are stacked by model or effort under a filter that every opened task list keeps; the models
 * with a colour are those of the trend's other charts (`modelColors`), and the others are one part whose models a press lists. Skills, tools and MCP have their own section, read only for the selected kind.
 */
export function UsageHistoryDetails({ project, span, openList }: AnalysisDetailProps) {
  const { t } = useTranslation("analysis");
  const [bucket, setBucket] = useBucket();
  const usage = useUsageView(project, span, bucket, null, true, "history");
  const tasks = useTasksView(project, span, bucket, null);
  const [launchBy, setLaunchBy] = useKept<SeriesBy>("launchBy", "model");
  const [filter, setFilter] = useKept<LaunchFilter>("launchFilter", NO_FILTER);
  const launches = useUsageBreakdownHistory(project, span, bucket, launchBy, filter);
  const modelChoices = useUsageChoices(project, "model");
  const effortChoices = useUsageChoices(project, "effort");
  const cost = useUsageCost(project, span, null, true).usage;
  const accepted = useTasksCost(project, span);
  const set = useReadSet("usage-history", [usage, tasks, launches, modelChoices, effortChoices, cost, accepted]);
  return <div className="space-y-4 pb-5" data-analysis-detail="usage-history">
    <div className="flex items-center gap-1.5"><DetailBinControl bucket={bucket} onChange={setBucket} />
      <InfoCard name={t("overview.row.launches")}><p>{t("details.usageBasis")}</p>
        <Meanings of={["perFinished", "wastedShare"].map(key => ({ key, name: t(`details.${key}`) }))} /></InfoCard></div>
    <ReadPart set={set} skeleton={<RegionSkeleton shape="analysisOverview" />}>
      {([usageData, taskData, launchData, models, efforts, costData, acceptedData]) => <UsageHistory
        view={usageData as UsageView} tasks={taskData as TasksView} launchView={launchData as UsageHistoryBreakdownView} spent={(costData as CostUsageView).models} trend={(acceptedData as CostTasksView).perTask}
        modelChoices={choicePage("model", models, modelChoices)} effortChoices={choicePage("effort", efforts, effortChoices)}
        bucket={bucket} launchBy={launchBy} setLaunchBy={setLaunchBy}
        filter={filter} setFilter={setFilter} project={project} span={span} openList={openList} />}
    </ReadPart>
  </div>;
}

function UsageHistory({ view, tasks, launchView, spent, trend, modelChoices, effortChoices, bucket, launchBy, setLaunchBy,
  filter, setFilter, project, span, openList }: {
  view: UsageView; tasks: TasksView; launchView: UsageHistoryBreakdownView; spent: CostUsageView["models"]; trend: CostTasksView["perTask"]; modelChoices: ChoicePage; effortChoices: ChoicePage;
  bucket: Bucket; launchBy: SeriesBy; setLaunchBy: (by: SeriesBy) => void;
  filter: LaunchFilter; setFilter: (filter: LaunchFilter) => void;
  project: string | null; span: Span; openList: AnalysisDetailProps["openList"];
}) {
  const { t } = useTranslation("analysis");
  const head = view.head;
  const points = view.series?.points ?? [];
  if (head.firstDay === null || !points.length) return <p className="text-sm text-muted">{t("overview.empty")}</p>;
  const bins: Bin[] = points.map(({ from, to, complete }) => ({ from, to, complete }));
  return <div className="space-y-5">
    <UsageCharts view={view} tasks={tasks} launchView={launchView} spent={spent} trend={trend} modelChoices={modelChoices} effortChoices={effortChoices}
      bins={bins} bucket={bucket} launchBy={launchBy} setLaunchBy={setLaunchBy} filter={filter} setFilter={setFilter}
      openList={openList} />
    <CallsHistory project={project} span={span} bucket={bucket} bins={bins} openList={openList} />
  </div>;
}

function UsageValue({ label, kind, value, previous, ever, length, onOpen }: {
  label: string; kind: Kind; value: number; previous: number | null; ever?: number | null; length: number; onOpen: () => void;
}) {
  const { t } = useTranslation("analysis");
  return <div className="min-w-0">
    <div className="mb-1 text-base text-muted">{label}</div>
    <Value kind={kind} value={value} onOpen={onOpen} />
    <Compare kind={kind} value={value} previous={previous} length={length} />
    {ever != null && <p className="mt-1 text-xs text-soft">{t("lead.ever", { value: format(kind, ever) })}</p>}
  </div>;
}

function lineValue(written: string) {
  return <b className="font-semibold tabular-nums">{written}</b>;
}

function UsageCharts({ view, tasks, launchView, spent, trend, modelChoices, effortChoices, bins, bucket, launchBy, setLaunchBy,
  filter, setFilter, openList }: {
  view: UsageView; tasks: TasksView; launchView: UsageHistoryBreakdownView; spent: CostUsageView["models"]; trend: CostTasksView["perTask"]; modelChoices: ChoicePage; effortChoices: ChoicePage;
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
  const whole = analysisRecordStart(head) === days.from && days.to === today;
  const lifetime = whole ? null : view.ever;
  const taskSeries = tasks.series?.points;
  const taskPoints = taskSeries && taskSeries.length === points.length
    && taskSeries.every((point, at) => point.from === points[at]!.from && point.to === points[at]!.to) ? taskSeries : null;
  const finishedOn = (at: number) => taskPoints?.[at]?.counts.finished ?? 0;

  const breakdown = launchView.breakdown, groups = breakdown.groups ?? [];
  const activeBy: SeriesBy = breakdown.by === "effort" ? "effort" : "model";
  // What the bars are made of: every effort, or the coloured models and the others as one. `of`: its groups' places.
  const placed = groups.map((group, at) => ({ ...group, value: group.value ?? null, at }));
  const byTotal = (a: typeof placed[number], b: typeof placed[number]) => b.total - a.total || a.label.localeCompare(b.label);
  const { launchParts, others } = (() => {
    const partOf = (group: typeof placed[number], color: string) => ({ key: group.key as string | null,
      name: activeBy === "effort" && group.value === null ? t("usage.effortNone") : group.label, color, of: [group.at] });
    if (activeBy === "effort") {
      const book = effortBook(effortChoices.groups), last = Number.MAX_SAFE_INTEGER;
      return { others: [], launchParts: [...placed].sort((a, b) => (book.order.get(a.key) ?? last) - (book.order.get(b.key) ?? last) || byTotal(a, b))
        .map(group => partOf(group, book.colorOf(group.key, group.value))) };
    }
    const colours = modelColors(spent, trend, placed.filter(group => group.period > 0).sort(byTotal).map(group => group.label));
    const order = [...colours.keys()], isOther = (group: typeof placed[number]) => !colours.has(group.label);
    const rest = placed.filter(isOther).sort((a, b) => b.period - a.period || byTotal(a, b)).map(group => partOf(group, ""));
    return { others: rest, launchParts: [
      ...placed.filter(group => !isOther(group)).sort((a, b) => order.indexOf(a.label) - order.indexOf(b.label)).map(group => partOf(group, colours.get(group.label)!)),
      ...rest.length ? [{ key: null, name: t("details.others"), color: OTHERS_COLOR, of: rest.flatMap(part => part.of) }] : [],
    ] };
  })();
  type LaunchPart = typeof launchParts[number];
  const launchSeries = breakdown.series && breakdown.series.length === points.length ? breakdown.series : null;
  const binCounts = points.map((_, at) => {
    const sums = new Map<number, number>();
    for (const [group, count] of launchSeries?.[at]?.counts ?? []) sums.set(group, (sums.get(group) ?? 0) + count);
    return sums;
  });
  const inBin = (part: LaunchPart, at: number) => part.of.reduce((sum, group) => sum + (binCounts[at]!.get(group) ?? 0), 0);
  const inSpan = (part: LaunchPart) => part.of.reduce((sum, group) => sum + groups[group]!.period, 0);
  const [othersOpen, setOthersOpen] = useKept("launchOthers", false);
  const shownOthers = others.filter(inSpan);
  const launchBinTotals = launchParts.length ? points.map((_, at) => launchParts.reduce((sum, part) => sum + inBin(part, at), 0)) : [];
  const launchBinTotal = (at: number) => launchBinTotals[at] ?? 0;
  const spanLaunchTotal = groups.reduce((sum, group) => sum + group.period, 0);
  const everLaunchTotal = groups.reduce((sum, group) => sum + group.total, 0);
  const appliedFilter: LaunchFilter = {
    model: breakdown.filters.model,
    effort: breakdown.filters.effortMissing ? EFFORT_NONE : breakdown.filters.effort,
  };
  const isFiltered = appliedFilter.model !== null || appliedFilter.effort !== null;
  const launchList = (part: LaunchPart) => part.key === null ? undefined
    : listOf("used", "launches", { group: activeBy, member: part.key, ...(isFiltered ? { filter: appliedFilter } : {}) });

  const kinds: Record<Amount, Kind> = { tokens: "tokens", runMs: "hours", launches: "times" };
  const amount: Record<Amount, (at: number) => number> = {
    tokens: at => tokens(points[at]!.counts),
    runMs: at => points[at]!.counts.runMs,
    launches: launchBinTotal,
  };
  const countUnit = t("unit.countWords") === "no" ? "" : t("unit.times_other", { count: 2 });
  const unitOf = (kind: Kind, top: number): [number, string, boolean] => {
    const step = kind === "tokens" ? tokenStep(top) : null;
    if (kind === "hours") return [HOUR, t("unit.hours"), false];
    if (step) return [step.at, step.unit, false];
    return [1, kind === "times" ? countUnit : "", true];
  };
  const scaleArgs = (key: Amount) => {
    const most = barPeak(bins.map((_, at) => amount[key](at)));
    const [unit, name, wholeOnly] = unitOf(kinds[key], most);
    return [most, unit, name, wholeOnly] as const;
  };
  const scales = {
    tokens: useScale(...scaleArgs("tokens")),
    runMs: useScale(...scaleArgs("runMs")),
    launches: useScale(...scaleArgs("launches")),
  };
  const perFinished = (key: Amount) => points.map((_, at) => taskPoints && finishedOn(at) ? amount[key](at) / finishedOn(at) : null);
  const per: Record<Amount, (number | null)[]> = {
    tokens: perFinished("tokens"), runMs: perFinished("runMs"), launches: perFinished("launches"),
  };
  const scaleOf = { tokens: "tokens", runMs: "hours", launches: "times" } as const;
  const perLanes = (key: Amount): Lane[] => taskPoints
    ? [{ scale: scaleOf[key], lines: [{ label: t("details.perFinished"), values: per[key], faint: at => finishedOn(at) < 10 }] }] : [];
  const shares = points.map(point => wastedShare(point.counts));
  const shareLine = { name: t("details.wastedShare"), color: WASTED_TREND };
  const shareLane: Lane = { scale: "percent", lines: [{ label: shareLine.name, color: shareLine.color, values: shares }] };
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

  const tokenSpanParts = tokenParts.map(({ color, name, value, read }) => {
    const amount = read(now);
    return { color, name, value: <Value small kind="tokens" value={amount} />,
      onOpen: amount ? () => openList(listOf("used", value)) : undefined };
  });
  const spanShare = { ...shareLine, value: lineValue(currentShare === null ? "—" : share(currentShare)),
    gap: <span className="text-muted">{shareDelta(currentShare, before ? wastedShare(before) : null)}</span> };
  const spanPerTokens = perEntry("tokens");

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
  const spanParts = (parts: LaunchPart[]) => parts.flatMap(part => {
    const value = inSpan(part), list = launchList(part);
    return value ? [{ color: part.color, name: part.name, value: <Value small kind="times" value={value} />,
      share: shareOf(value, spanLaunchTotal), onOpen: list && (() => openList(list)) }] : [];
  });
  const binParts = (parts: LaunchPart[], at: number) => parts.flatMap(part => {
    const value = inBin(part, at), list = launchList(part);
    return value ? [{ color: part.color, name: part.name, value: format("times", value), share: shareOf(value, launchBinTotal(at)),
      count: value, list: list && onBin(list) }] : [];
  });
  const newConversationsPart = { color: "", name: t("usage.newConversations"),
    ...partOf("times", now.newConversations, "used", "newConversations"), share: shareOf(now.newConversations, now.launches) };
  const launchesSay: RowSay = {
    name: t("usage.launches"),
    total: at => format("times", launchBinTotal(at)),
    list: bin => dayList(bin, listOf("used", "launches", isFiltered ? { filter: appliedFilter } : undefined)),
    line: isFiltered ? undefined : perLine("launches"),
    parts: at => [
      ...binParts(launchParts, at),
      ...(!isFiltered ? [{
        color: "", name: t("usage.newConversations"), value: format("times", points[at]!.counts.newConversations),
        share: shareOf(points[at]!.counts.newConversations, launchBinTotal(at)),
        list: points[at]!.counts.newConversations ? onBin(listOf("used", "newConversations")) : undefined,
      }] : []),
      ...(othersOpen ? binParts(shownOthers, at) : []),
    ],
  };

  const rows = [tokenSay, runMsSay, launchesSay];
  const openDay = (entry: DayList) => {
    if ("drill" in entry) return;
    const { from, to, set, value, group = null, member = null, filter } = entry;
    openList({ set, value, group, member, filter, days: { from, to } });
  };

  return <div className="space-y-2">
    <DrawnDays bins={bins} span={days} />
    <ChartGroup bins={bins} span={days} today={today} bucket={dataBucket} rows={rows} open={openDay}>
      <div key={`${bins.length}:${bins[0]?.from ?? ""}:${bins.at(-1)?.to ?? ""}`}>
        <Row row={0} className="border-t-0" left={<>
          <UsageValue label={t("usage.tokens")} kind="tokens" value={tokens(now)} previous={before ? tokens(before) : null}
            ever={lifetime ? tokens(lifetime) : null} length={length}
            onOpen={() => openList(listOf("used", "tokens"))} />
          {now.tokensUnknown > 0 && <p className="mt-1 text-xs text-soft">{t("details.tokensUnknown", { count: now.tokensUnknown })}</p>}
          <Parts items={tokenSpanParts} line={[spanShare, ...(spanPerTokens ? [spanPerTokens] : [])]} />
        </>}>
          <LineLanes row={0} height="h-16" lanes={[shareLane, ...perLanes("tokens")]} />
          <BarChart row={0} follow height="h-40 narrow:h-22" scale={scales.tokens} tone="working" grow
            values={at => {
              const counts = points[at]!.counts;
              const waste: [string, number, number][] = wasteParts.map(({ color, read }, index) =>
                [color, read(counts), tokenParts.length + index]);
              return [...waste, ["", tokens(counts) - wasted(counts)] as [string, number]];
            }} />
        </Row>
        <Row row={1} left={<>
          <UsageValue label={t("usage.runMs")} kind="hours" value={now.runMs} previous={before?.runMs ?? null}
            ever={lifetime?.runMs} length={length}
            onOpen={() => openList(listOf("used", "runMs"))} />
          <Parts line={perEntry("runMs")} />
        </>}>
          <LineLanes row={1} height="h-16" lanes={perLanes("runMs")} />
          <BarChart row={1} follow={!!taskPoints} height="h-20 narrow:h-16" scale={scales.runMs} tone="working" grow
            values={at => [["", amount.runMs(at)]]} />
        </Row>
        <Row row={2} left={<>
          <UsageValue label={t("usage.launches")} kind="times" value={isFiltered ? spanLaunchTotal : now.launches}
            previous={isFiltered ? null : before?.launches ?? null}
            ever={whole ? null : isFiltered ? everLaunchTotal : lifetime?.launches} length={length}
            onOpen={() => openList(listOf("used", "launches", isFiltered ? { filter: appliedFilter } : undefined))} />
          <LaunchControls launchBy={launchBy} setLaunchBy={setLaunchBy} filter={filter} setFilter={setFilter}
            modelChoices={modelChoices} effortChoices={effortChoices} />
          <Parts items={[...spanParts(launchParts), ...(!isFiltered ? [newConversationsPart] : [])]}
            line={!isFiltered ? perEntry("launches") : undefined} />
          {shownOthers.length > 0 && <div className="mt-1 [--hang:0px]">
            <MoreLine open={othersOpen} label={t("work.more", { count: shownOthers.length })} onClick={() => setOthersOpen(!othersOpen)} />
            {othersOpen && <div className="-mt-2"><Parts items={spanParts(shownOthers)} /></div>}
          </div>}
        </>}>
          <LineLanes row={2} height="h-16" lanes={isFiltered ? [] : perLanes("launches")} />
          <BarChart row={2} follow={!isFiltered && !!taskPoints} height="h-30 narrow:h-24" scale={scales.launches} grow
            values={at => binParts(launchParts, at).map(({ color, count }, index) => [color, count, index])} />
          <DayAxis />
        </Row>
      </div>
    </ChartGroup>
  </div>;
}

function LaunchControls({ launchBy, setLaunchBy, filter, setFilter, modelChoices, effortChoices }: {
  launchBy: SeriesBy; setLaunchBy: (by: SeriesBy) => void; filter: LaunchFilter; setFilter: (filter: LaunchFilter) => void;
  modelChoices: ChoicePage; effortChoices: ChoicePage;
}) {
  const { t } = useTranslation("analysis");
  return <div className="mt-3 flex flex-col gap-2">
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="text-xs text-muted">{t("details.launchColor")}</span>
      <Seg label={t("details.launchColor")} value={launchBy} onChange={setLaunchBy}
        items={[["model", t("usage.by.model")], ["effort", t("usage.by.effort")]]} />
    </div>
    <div className="flex flex-wrap gap-2">
      <LaunchChips filter={filter} pages={{ model: modelChoices, effort: effortChoices }} onChange={(by, value) => setFilter({ ...filter, [by]: value })} />
    </div>
  </div>;
}

function CallsHistory({ project, span, bucket, bins, openList }: {
  project: string | null; span: Span; bucket: Bucket; bins: Bin[]; openList: AnalysisDetailProps["openList"];
}) {
  const { t } = useTranslation("analysis");
  const [callsBy, setCallsBy] = useKept<CallsBy>("callsBy", "skill");
  const read = useUsageBreakdownHistory(project, span, bucket, callsBy, null);
  const set = useReadSet("usage-calls", [read]);
  return <section className="border-t border-line pt-5">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <div className={HEADING.small}><Explained name={t("usage.calls")} shown={<h3 className="inline">{t("usage.calls")}</h3>}>
        <p>{t("details.callsBasis")}</p></Explained></div>
      <Seg label={t("usage.calls")} value={callsBy} onChange={setCallsBy}
        items={[["skill", t("usage.by.skill")], ["tool", t("usage.by.tool")], ["mcp", t("usage.by.mcp")]]} />
    </div>
    <ReadPart set={set} skeleton={<RegionSkeleton shape="analysisSection" />}>
      {([data]) => <CallsContent view={data as UsageHistoryBreakdownView} bucket={bucket} bins={bins} openList={openList} />}
    </ReadPart>
  </section>;
}

function CallsContent({ view, bucket, bins, openList }: {
  view: UsageHistoryBreakdownView; bucket: Bucket; bins: readonly Bin[]; openList: AnalysisDetailProps["openList"];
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
    .map((group, at) => ({ key: group.key, label: group.label, color: MODEL_COLORS[at] ?? OTHERS_COLOR }));
  if (hasRest) parts.push({ key: null, label: t("details.others"), color: OTHERS_COLOR });
  const partIndex = new Map(groups.map((group, at) => [group.key, Math.min(at, named)]));
  const spanSums = parts.map(() => 0);
  for (const group of groups) {
    const at = partIndex.get(group.key);
    if (at === undefined) continue;
    spanSums[at] = (spanSums[at] ?? 0) + group.period;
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
      <p className="text-xs text-soft">{t("chart.since", { date: dayLabel(since) })}</p>
    </div>
    {series && detailSeries.length > 0 && <DetailTrend title={t("details.callsTrend")} head={head} bucket={bucket}
      bins={bins} series={detailSeries} kind="times" openList={openList} />}
  </div>;
}
