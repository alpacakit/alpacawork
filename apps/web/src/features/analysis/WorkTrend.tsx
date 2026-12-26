import { useTranslation } from "react-i18next";
import { Seg } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { CostGaps } from "./CompareParts";
import type { Bucket, CostTasksView, CostUsageView } from "./contract";
import { useUsageCost } from "./data";
import { DetailBinControl, type AnalysisDetailProps } from "./DetailFigures";
import { daysBetween, format } from "./format";
import { useKept } from "./kept";
import { colors, HEADING, SectionSkeleton, type OpenList } from "./OverviewParts";
import { ReadPart, useReadSet } from "./parts";
import { PerTaskCharts } from "./PerTaskTrend";
import type { ListValue } from "./place";
import { TrendCharts, type TrendMetric } from "./TrendCharts";

type Scope = "all" | "task";
type Point = CostUsageView["totals"]["day"][number];

/** How the work moves by day, week and month: what every Run came to, or what one accepted task took. */
export function WorkTrend({ cost, project, span, open, openList, root }: AnalysisDetailProps & { cost: CostTasksView; root: HTMLElement | null }) {
  const { t } = useTranslation("analysis");
  const [scope, setScope] = useKept<Scope>("trendScope", "all");
  const [bucket, setBucket] = useKept<Bucket>("trendBucket", "week");
  const read = useUsageCost(project, span, root, true);
  const set = useReadSet("workTrend", [read.usage]);
  const note = { all: ["trend.allNote", "trend.allNoteDay"], task: ["trend.perTaskNote", "trend.perTaskNoteDay"] }[scope][bucket === "day" ? 1 : 0]!;
  return <section ref={read.ref} aria-label={t("trend.title")}>
    <div className="mt-8 mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <h2 className={cn(HEADING.large, "min-w-0 grow basis-80")}>{t("trend.title")}<span className="ms-2 text-xs font-normal text-soft">{t(note)}</span></h2>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <Seg label={t("trend.scope")} value={scope} onChange={setScope} items={[["all", t("trend.all")], ["task", t("trend.perTask")]]} />
        <DetailBinControl bucket={bucket} onChange={setBucket} />
      </div>
    </div>
    <ReadPart set={set} skeleton={<SectionSkeleton shape="analysisRow" />}>{([data]) => {
      const usage = data as CostUsageView;
      return scope === "all" ? <TotalCharts usage={usage} bucket={bucket} openList={openList} />
        : <PerTaskCharts cost={cost} costliest={usage.models} bucket={bucket} open={open} />;
    }}</ReadPart>
  </section>;
}

/** A week's day on average, over the days since the record began (`firstDay`): what is one amount over another stays the week's. */
function dayOf({ cost, runMs, tokens, output, outputMs, ...days }: Point, firstDay: string | null): Point {
  const count = Math.max(1, daysBetween(firstDay !== null && firstDay > days.from ? firstDay : days.from, days.to));
  return { ...days, cost: cost === null ? null : cost / count, runMs: runMs / count, tokens: tokens / count, output: output / count, outputMs: outputMs / count };
}

function TotalCharts({ usage: { head, totals }, bucket, openList }: { usage: CostUsageView; bucket: Bucket; openList: OpenList }) {
  const { t } = useTranslation("analysis");
  const points = totals[bucket];
  // One day says little of how much is done: beside the days stands the last week's day on average, against the week before.
  const [before, now] = (bucket === "day" ? totals.week.map(week => dayOf(week, head.firstDay)) : points).slice(-2) as [Point, Point];
  // What is drawn and the two compared both end on the last day, so the longer of them holds the Runs of the other.
  const missed = (key: "unpriced" | "unrecorded") =>
    Math.max(...[points, [before, now]].map(shown => shown.reduce((sum, point) => sum + point[key], 0)));
  const unpriced = missed("unpriced"), unrecorded = missed("unrecorded");
  const metric = (kind: TrendMetric<Point>["kind"], name: string, value: ListValue, read: TrendMetric<Point>["read"], more?: Partial<TrendMetric<Point>>): TrendMetric<Point> =>
    ({ kind, name, read, color: colors.total, bars: true, write: amount => format(kind, amount),
      list: at => read(points[at]!) ? { set: "used", value, from: points[at]!.from, to: points[at]!.to } : null, ...more });
  return <TrendCharts head={head} bucket={bucket} points={points} now={now} before={before} comparable={before.complete && now.complete}
    under={({ complete }) => complete ? "" : t("chart.partial")}
    open={entry => { if ("set" in entry) openList({ set: entry.set, value: entry.value, group: null, member: null, days: { from: entry.from, to: entry.to } }); }}
    metrics={[
      metric("money", t("overview.layer.cost"), "cost", point => point.cost,
        { info: (unpriced > 0 || unrecorded > 0) && <CostGaps runs unpriced={unpriced} unrecorded={unrecorded} /> }),
      metric("hours", t("card.runMs"), "runMs", point => point.runMs, { note: t("trend.runMsNote") }),
      metric("tokens", t("usage.tokens"), "tokens", point => point.tokens),
      metric("speed", t("trend.speed"), "outputSpeed", point => point.outputMs ? point.output / point.outputMs * 1000 : null, { note: t("trend.speedNote"), color: colors.good, bars: false }),
    ]} />;
}
