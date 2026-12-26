import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { CostGaps } from "./CompareParts";
import type { CostTasksView, CostUsageView } from "./contract";
import { useUsageCost } from "./data";
import { DetailBinControl, type AnalysisDetailProps } from "./DetailFigures";
import { delta, duration, format, monthLabel, previousName, share, shareDelta, shortSpan, type Kind } from "./format";
import { useKept } from "./kept";
import { BlockTitle, colors, HEADING, SectionSkeleton, type OpenMetric } from "./OverviewParts";
import { ReadPart, useReadSet } from "./parts";
import { BarChart, ChartGroup, DayAxis, GRID, LineLanes, Parts, Row, Total, useScale, type Bin, type RowSay } from "./rows";
import { modelColors, OTHERS_COLOR } from "./series";
import type { Bucket } from "./contract";
import { ANALYSIS_GRID_BODY } from "@/components/ui/skeleton";

type Point = CostTasksView["perTask"]["day"][number];
type Metric = { name: string; kind: Kind & ("money" | "hours" | "tokens" | "percent"); color: string; line?: string; facet: string;
  read: (point: Point) => number | null; write: (value: number) => string };

/** Up to this many points stand as bars, each with its amount and its days over it; more of them as a line. */
const BARS = 8;
/** A model's share is written inside its part of a bar from here. */
const TOLD_SHARE = 0.09;

/**
 * Whether one task gets cheaper and faster without getting worse: its cost, AI time, tokens and quality, and the models its
 * cost went to, one under another on the same days. The models have the colours of what every Run cost, so that is read too.
 */
export function PerTaskTrend({ cost, project, span, open, root }: Pick<AnalysisDetailProps, "project" | "span" | "open"> & { cost: CostTasksView; root: HTMLElement | null }) {
  const { t } = useTranslation("analysis");
  const [bucket, setBucket] = useKept<Bucket>("perTask", "week");
  const read = useUsageCost(project, span, root, true);
  const set = useReadSet("perTask", [read.usage]);
  const name = t("overview.layer.perTask");
  return <section ref={read.ref} aria-label={name}>
    <div className="mt-8 mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <h2 className={HEADING.large}>{name}<span className="ms-2 text-xs font-normal text-soft">{t(bucket === "day" ? "trend.perTaskNoteDay" : "trend.perTaskNote")}</span></h2>
      <DetailBinControl bucket={bucket} onChange={setBucket} />
    </div>
    <ReadPart set={set} skeleton={<SectionSkeleton shape="analysisRow" />}>{([usage]) =>
      <PerTaskCharts cost={cost} costliest={(usage as CostUsageView).models} bucket={bucket} open={open} />}</ReadPart>
  </section>;
}

function PerTaskCharts({ cost: { head, perTask, counts }, costliest, bucket, open }: { cost: CostTasksView; costliest: CostUsageView["models"]; bucket: Bucket; open: OpenMetric }) {
  const { t } = useTranslation("analysis");
  const points = perTask[bucket], few = points.length <= BARS;
  // A day stands for the seven days to it, so it is whole on its own; what it is read against are the seven before those.
  const bins = points.map(({ from, to, complete }): Bin => bucket === "day" ? { from: to, to, complete: true } : { from, to, complete });
  const [before, now] = (bucket === "day" ? perTask.week : points).slice(-2) as [Point, Point];
  const beforeName = bucket === "day" ? previousName(7) : t(bucket === "week" ? "trend.previousWeek" : "trend.previousMonth");
  const metrics: Metric[] = [
    { name: t("overview.layer.cost"), kind: "money", color: colors.total, facet: "cost", read: point => point.cost, write: value => format("money", value) },
    { name: t("overview.metric.aiMs"), kind: "hours", color: colors.total, facet: "aiMs", read: point => point.aiMs, write: duration },
    { name: t("overview.metric.tokens"), kind: "tokens", color: colors.total, facet: "tokens", read: point => point.tokens, write: value => format("tokens", value) },
    { name: t("overview.metric.withoutCorrection"), kind: "percent", color: colors.good, line: "var(--color-done)", facet: "withoutCorrection",
      read: point => point.accepted ? point.withoutCorrection / point.accepted : null, write: share },
  ];
  const colours = modelColors(costliest);
  const parts = [...colours].flatMap(([model, color]) => { const at = perTask.models.indexOf(model); return at < 0 ? [] : [{ name: model, color: color as string, of: [at] }]; });
  const rest = perTask.models.flatMap((model, at) => colours.has(model) ? [] : [at]);
  if (rest.length) parts.push({ name: t("details.others"), color: OTHERS_COLOR, of: rest });
  const shares = (point: Point) => parts.map(({ of }) => point.models && of.reduce((sum, at) => sum + point.models![at]!, 0));
  const drawn = parts.filter((_, part) => points.some(point => shares(point)[part]));
  const shareOfPart = (point: Point, part: typeof parts[number]) => shares(point)[parts.indexOf(part)] ?? null;
  const days = (at: number) => ({ from: points[at]!.from, to: points[at]!.to });
  const tasksOf = (facet: string) => (_: Bin, at: number) => points[at]!.accepted ? { drill: { source: "acceptance" as const, facet }, ...days(at) } : null;
  const accepted = (at: number) => ({ color: "", name: t("overview.metric.accepted"), value: format("tasks", points[at]!.accepted) });
  const said = ({ read, write }: Metric, point: Point) => { const value = read(point); return value === null ? "—" : write(value); };
  const rows: RowSay[] = [
    ...metrics.map((metric): RowSay => ({ name: metric.name, total: at => said(metric, points[at]!), parts: at => [accepted(at)], list: tasksOf(metric.facet) })),
    { name: t("overview.row.perTaskModels"), total: at => format("tasks", points[at]!.accepted), list: tasksOf("cost"),
      parts: at => drawn.map(part => ({ color: part.color, name: part.name, value: share(shareOfPart(points[at]!, part)) })) },
  ];
  const last = metrics.length;
  return <ChartGroup bins={bins} span={head.period} today={head.today} bucket={bucket} rows={rows}
    open={entry => { if ("drill" in entry) open({ ...entry.drill, days: { from: entry.from, to: entry.to } }); }}>
    {few && <div aria-hidden className={cn(GRID, "border-t border-line pt-3 text-xs text-soft")}>
      <div className={cn(ANALYSIS_GRID_BODY, "mt-0 grid auto-cols-[minmax(0,1fr)] grid-flow-col text-center tabular-nums")}>
        {points.map((point, at) => <span key={point.to} className="min-w-0 px-0.5"><span className="block text-balance">
          {bucket === "month" ? monthLabel(point.from) : shortSpan(bins[at]!.from, bins[at]!.to)}</span>{format("tasks", point.accepted)}</span>)}
      </div>
    </div>}
    {metrics.map((metric, row) => {
      const value = metric.read(now), earlier = metric.read(before);
      return <Row key={metric.name} row={row} className={cn("py-3 narrow:py-3", few && row === 0 && "border-t-0")} left={<>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3"><h3 className={HEADING.small}>{metric.name}</h3><Total written={said(metric, now)} /></div>
        <p className="mt-0.5 flex flex-wrap justify-between gap-x-3 text-xs text-soft tabular-nums"><span>{beforeName} {said(metric, before)}</span>
          {value !== null && earlier !== null && <span>{metric.kind === "hours" ? hoursGap(value, earlier) : delta(metric.kind, value, earlier)}</span>}</p>
      </>}>
        <MetricChart metric={metric} row={row} points={points} few={few} />
      </Row>;
    })}
    <Row row={last} className="py-4 narrow:py-4" left={<>
      <BlockTitle name="perTaskModels" info={<CostGaps unpriced={counts.value.unpriced} unrecorded={counts.value.unrecorded} />} />
      <Parts items={drawn.map(part => { const value = shareOfPart(now, part);
        return { color: part.color, name: part.name, value: share(value), share: shareDelta(value, shareOfPart(before, part)) }; })} />
      <p className="mt-1 text-end text-xs text-soft">{t("trend.gapFrom", { before: beforeName })}</p>
    </>}>
      <BarChart row={last} height="h-44 narrow:h-36" proportional scale={{ top: 1, label: "100%" }}
        values={at => drawn.map((part, index) => [part.color, shareOfPart(points[at]!, part) ?? 0, index])}
        partLabel={(at, part) => { const value = shareOfPart(points[at]!, drawn[part]!); return value !== null && value >= TOLD_SHARE ? share(value) : null; }} />
      {!few && <DayAxis />}
    </Row>
  </ChartGroup>;
}

/** A gap of a time written as `duration` writes its values: in minutes until it is an hour. */
const hoursGap = (now: number, before: number) => Math.abs(now - before) < 59.5 * 60_000 && Math.round((now - before) / 60_000)
  ? `${now > before ? "+" : "−"}${duration(Math.abs(now - before))}` : delta("hours", now, before);

function MetricChart({ metric: { name, kind, color, line, read }, row, points, few }: { metric: Metric; row: number; points: readonly Point[]; few: boolean }) {
  const { t } = useTranslation("analysis");
  const values = points.map(read), most = Math.max(...values.map(value => value ?? 0));
  const scale = useScale(most, kind === "hours" ? 3_600_000 : 1, kind === "hours" ? t("unit.hours") : "", false);
  return few ? <BarChart row={row} height="h-14" values={at => [[color, values[at] ?? 0]]}
    scale={kind === "percent" ? { top: 1, label: "100%" } : kind === "hours" ? scale : { ...scale, label: format(kind, scale.top) }} />
    : <LineLanes row={row} height="h-16" lanes={[{ scale: kind, top: kind === "percent" ? 1 : undefined, lines: [{ label: name, color: line, values }] }]} />;
}
