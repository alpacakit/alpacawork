import { useTranslation } from "react-i18next";
import { CostGaps } from "./CompareParts";
import type { Bucket, CostTasksView, CostUsageView } from "./contract";
import { duration, format, share, shareDelta } from "./format";
import { BlockTitle, colors, type OpenMetric } from "./OverviewParts";
import { BarChart, DayAxis, Parts, Row, TOLD_SHARE, type RowSay } from "./rows";
import { modelColors, modelParts, reachingColors } from "./series";
import { fewPoints, TrendCharts, useBeforeName, type TrendMetric } from "./TrendCharts";

type Point = CostTasksView["perTask"]["day"][number];

/**
 * Whether one task gets cheaper and faster without getting worse: its cost, AI time, tokens and quality, and the models its
 * cost went to, one under another on the same days. The models have the colours of what every Run cost (`costliest`).
 */
export function PerTaskCharts({ cost: { head, perTask, counts }, costliest, bucket, open }: { cost: CostTasksView; costliest: CostUsageView["models"]; bucket: Bucket; open: OpenMetric }) {
  const { t } = useTranslation("analysis");
  const points = perTask[bucket], beforeName = useBeforeName(bucket);
  // Each day stands for the seven days to it, as a week does, so the last is read against the week before.
  const [before, now] = perTask[bucket === "month" ? "month" : "week"].slice(-2) as [Point, Point];
  const tasksOf = (facet: string) => (at: number) => points[at]!.accepted
    ? { drill: { source: "acceptance" as const, facet }, from: points[at]!.from, to: points[at]!.to } : null;
  const accepted = (at: number) => [{ color: "", name: t("overview.metric.accepted"), value: format("tasks", points[at]!.accepted) }];
  const metric = (kind: TrendMetric<Point>["kind"], name: string, facet: string, read: TrendMetric<Point>["read"], write: (value: number) => string, color: string = colors.total): TrendMetric<Point> =>
    ({ kind, name, color, read, write, parts: accepted, list: tasksOf(facet) });
  const metrics = [
    metric("money", t("overview.layer.cost"), "cost", point => point.cost, value => format("money", value)),
    metric("hours", t("overview.metric.aiMs"), "aiMs", point => point.aiMs, duration),
    metric("tokens", t("overview.metric.tokens"), "tokens", point => point.tokens, value => format("tokens", value)),
    metric("percent", t("overview.metric.withoutCorrection"), "withoutCorrection",
      point => point.accepted ? point.withoutCorrection / point.accepted : null, share, colors.good),
  ];
  // The models that ever took the largest shares, the same whichever step of time is shown.
  const most = perTask.models.map((_, at) => Math.max(...[...perTask.week, ...perTask.month].map(({ models }) => models?.[at] ?? 0)));
  const first = perTask.models.map((model, at) => ({ model, share: most[at]! })).sort((a, b) => b.share - a.share).map(({ model }) => model);
  const parts = modelParts(perTask.models, reachingColors(first, modelColors(costliest)), t("details.others"));
  const shares = (point: Point) => parts.map(({ of }) => point.models && of.reduce((sum, at) => sum + point.models![at]!, 0));
  const drawn = parts.filter((_, part) => points.some(point => shares(point)[part]));
  const shareOfPart = (point: Point, part: typeof parts[number]) => shares(point)[parts.indexOf(part)] ?? null;
  const last = metrics.length;
  const models: RowSay = { name: t("overview.row.perTaskModels"), total: at => format("tasks", points[at]!.accepted), list: (_, at) => tasksOf("cost")(at),
    parts: at => drawn.map(part => ({ color: part.color, name: part.name, value: share(shareOfPart(points[at]!, part)) })) };
  return <TrendCharts head={head} bucket={bucket} points={points} metrics={metrics} now={now} before={before} rows={[models]}
    under={({ accepted }) => format("tasks", accepted)}
    open={entry => { if ("drill" in entry) open({ ...entry.drill, days: { from: entry.from, to: entry.to } }); }}>
    <Row row={last} className="py-4 narrow:py-4" left={<>
      <BlockTitle name="perTaskModels" info={<CostGaps unpriced={counts.value.unpriced} unrecorded={counts.value.unrecorded} />} />
      <Parts items={drawn.map(part => { const value = shareOfPart(now, part);
        return { color: part.color, name: part.name, value: share(value), share: shareDelta(value, shareOfPart(before, part)) }; })} />
      <p className="mt-1 text-end text-xs text-soft">{t("trend.gapFrom", { before: beforeName })}</p>
    </>}>
      <BarChart row={last} height="h-44 narrow:h-36" proportional scale={{ top: 1, label: "100%" }}
        values={at => drawn.map((part, index) => [part.color, shareOfPart(points[at]!, part) ?? 0, index])}
        partLabel={(at, part) => { const value = shareOfPart(points[at]!, drawn[part]!); return value !== null && value >= TOLD_SHARE ? share(value) : null; }} />
      {!fewPoints(points) && <DayAxis />}
    </Row>
  </TrendCharts>;
}
