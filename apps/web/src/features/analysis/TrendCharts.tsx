import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { AnalysisDays, AnalysisHead } from "@alpacawork/contract/analysis";
import { cn } from "@/lib/utils";
import { ANALYSIS_GRID_BODY } from "@/components/ui/skeleton";
import type { Bucket } from "./contract";
import { delta, monthLabel, previousName, shortSpan, type Kind } from "./format";
import { Explained, HEADING } from "./OverviewParts";
import { BarChart, ChartGroup, DayAxis, GRID, LineLanes, Row, scaleLabel, Total, useScale, type DayList, type LineScale, type RowSay } from "./rows";

export type TrendPoint = AnalysisDays & { complete: boolean };
/** One number of a trend. `bars`: many points stand as bars too, as amounts do; the others are a line. */
export type TrendMetric<P> = { name: string; note?: string; info?: ReactNode; kind: Kind & LineScale; color: string; bars?: boolean;
  read: (point: P) => number | null; write: (value: number) => string; parts?: RowSay["parts"]; list: (at: number) => DayList | null };

/** Up to this many points stand as bars, each with its amount and its days over it. */
const BARS = 8;
export const fewPoints = (points: readonly unknown[]) => points.length <= BARS;
export function useBeforeName(bucket: Bucket) {
  const { t } = useTranslation("analysis");
  return { day: previousName(7), week: t("trend.previousWeek"), month: t("trend.previousMonth") }[bucket];
}

/**
 * Numbers of the same days, one under another. On the left each has `now` against `before`, the gap left out where the
 * two are not `comparable`; `under`: what stands under the days of a few points. `rows`: what the charts in `children` say.
 */
export function TrendCharts<P extends TrendPoint>({ head, bucket, points, metrics, now, before, comparable = true, under, open, rows = [], children }: {
  head: AnalysisHead; bucket: Bucket; points: readonly P[]; metrics: TrendMetric<P>[]; now: P; before: P; comparable?: boolean;
  under: (point: P) => ReactNode; open: (list: DayList) => void; rows?: RowSay[]; children?: ReactNode;
}) {
  const few = fewPoints(points), beforeName = useBeforeName(bucket);
  const said = ({ read, write }: TrendMetric<P>, point: P) => { const value = read(point); return value === null ? "—" : write(value); };
  return <ChartGroup bins={points.map(({ from, to, complete }) => ({ from, to, complete }))} span={head.period} today={head.today} bucket={bucket}
    rows={[...metrics.map((metric): RowSay => ({ name: metric.name, total: at => said(metric, points[at]!), parts: metric.parts, list: (_, at) => metric.list(at) })), ...rows]} open={open}>
    {few && <div aria-hidden className={cn(GRID, "border-t border-line pt-3 text-xs text-soft")}>
      <div className={cn(ANALYSIS_GRID_BODY, "mt-0 grid auto-cols-[minmax(0,1fr)] grid-flow-col text-center tabular-nums")}>
        {points.map(point => <span key={point.to} className="min-w-0 px-0.5"><span className="block text-balance">
          {bucket === "month" ? monthLabel(point.from) : shortSpan(point.from, point.to)}</span>{under(point)}</span>)}
      </div>
    </div>}
    {metrics.map((metric, row) => {
      const value = metric.read(now), earlier = metric.read(before);
      return <Row key={metric.name} row={row} className={cn("py-3 narrow:py-3", few && row === 0 && "border-t-0")} left={<>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">{metric.info ? <Explained name={metric.name} shown={<h3 className={cn(HEADING.small, "inline")}>{metric.name}</h3>}>{metric.info}</Explained>
          : <h3 className={HEADING.small}>{metric.name}</h3>}<Total written={said(metric, now)} /></div>
        {metric.note && <p className="text-xs text-soft">{metric.note}</p>}
        <p className="mt-0.5 flex flex-wrap justify-between gap-x-3 text-xs text-soft tabular-nums"><span>{beforeName} {said(metric, before)}</span>
          {comparable && value !== null && earlier !== null && <span>{delta(metric.kind, value, earlier)}</span>}</p>
      </>}>
        <MetricChart metric={metric} row={row} points={points} few={few} />
        {!few && !children && row === metrics.length - 1 && <DayAxis />}
      </Row>;
    })}
    {children}
  </ChartGroup>;
}

function MetricChart<P>({ metric: { kind, color, read, bars }, row, points, few }: { metric: TrendMetric<P>; row: number; points: readonly P[]; few: boolean }) {
  const { t } = useTranslation("analysis");
  const values = points.map(read), most = Math.max(...values.map(value => value ?? 0));
  const scale = useScale(most, kind === "hours" ? 3_600_000 : 1, kind === "hours" ? t("unit.hours") : "", false);
  if (!few && !bars) return <LineLanes row={row} height="h-16" lanes={[{ scale: kind, top: kind === "percent" ? 1 : undefined,
    lines: [{ label: "", color: `var(--${color.replace(/^bg-/, "")})`, values }] }]} />;
  return <BarChart row={row} height={few ? "h-14" : "h-16"} values={at => [[color, values[at] ?? 0]]}
    scale={kind === "percent" ? { top: 1, label: "100%" } : kind === "hours" ? scale : { ...scale, label: scaleLabel(kind, scale.top) }} />;
}
