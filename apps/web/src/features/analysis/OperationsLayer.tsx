import { memo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Seg } from "@/components/ui/tabs";
import { ANALYSIS_LAUNCH_STATES, analysisWaitAges, analysisWaitKinds } from "@alpacawork/contract/analysis-place";
import { AnalysisTable } from "./AnalysisTable";
import { AnalysisDisclosure } from "./AnalysisDisclosure";
import type { AnalysisDetailProps } from "./DetailFigures";
import { Grass } from "./charts";
import type { UsageDimensionsView, UsageOperationsView, WaitingTasksView } from "./contract";
import { format, percent } from "./format";
import { BlockTitle, colors, Figure, LayerTitle, MetricTrend, More, type ChartSeries, type OpenMetric } from "./OverviewParts";
import { DIMENSION_BYS, FAILURE_CAUSES, type DimensionBy, type DrilldownSelection, type ListValue } from "./place";
import { Row } from "./rows";

type Page = Pick<UsageDimensionsView, "rows" | "by">;
type LaunchMeasure = "launches" | "tokens" | "failed";
const used = (value: ListValue) => ({ set: "used", value, group: null, member: null }) as const;

export const OperationsLayer = memo(function OperationsLayer({ operations, waiting, dimensions, setAxis, open, details, hasMore, pending, more }: {
  operations: UsageOperationsView; waiting: WaitingTasksView; dimensions: Page; setAxis: (by: DimensionBy) => void;
  open: OpenMetric; details: AnalysisDetailProps; hasMore: boolean; pending: boolean; more: () => void;
}) {
  const { t } = useTranslation("analysis");
  const { openList } = details;
  const [measure, setMeasure] = useState<LaunchMeasure>("launches");
  const { head, daily, usage, failures, wasted } = operations;
  const metric = (name: string) => t(`overview.metric.${name}`);
  const select = (facet?: string) => ({ source: "launches", tab: "launches", facet }) as const;
  const failed = { source: "runFailures", tab: "runs" } as const;
  const waitingList = (value: ListValue) => openList({ set: "waitingForUser", value, group: null, member: null,
    days: { from: waiting.head.today, to: waiting.head.today } });
  const launchSeries: ChartSeries[] = ANALYSIS_LAUNCH_STATES.map((facet, at) => ({
    name: metric(facet), color: [colors.good, colors.stopped, colors.first][at]!, total: usage[facet],
    values: daily.map(point => point.usage[facet]), selection: select(facet),
  }));
  const failureSeries: ChartSeries[] = [{
    name: metric("failed"), color: colors.change, total: failures.failed, values: daily.map(point => point.failures.failed), selection: failed,
  }];
  const tokenSeries: ChartSeries[] = [{
    name: metric("tokens"), color: colors.first, total: usage.tokens, values: daily.map(point => point.usage.tokens), selection: select(),
  }];
  const series = measure === "launches" ? launchSeries : measure === "failed" ? failureSeries : tokenSeries;
  return <><LayerTitle name="operations" />
    <MetricTrend name="launches" head={head} daily={daily} series={series} kind={measure === "tokens" ? "tokens" : "plain"}
      selection={measure === "failed" ? failed : select()} open={open}
      headline={<Seg label={t("overview.row.launches")} value={measure} onChange={setMeasure}
        items={[["launches", metric("launches")], ["tokens", metric("tokens")], ["failed", metric("failed")]]} />}>
      <Figure label={metric("failureRate")} value={percent(failures.failureRate)}
        open={measure !== "failed" && failures.failed ? () => open(failed) : undefined} />
      {measure === "failed" && <>
        <Figure label={metric("measured")} value={`${format("plain", failures.measured)} · ${format("tokens", failures.tokens)}`} open={failures.measured ? () => open({ ...failed, facet: "measured" }) : undefined} />
        <Figure label={metric("tokensUnknown")} value={format("plain", failures.tokensUnknown)}
          open={failures.tokensUnknown ? () => open({ ...failed, facet: "tokensUnknown" }) : undefined} />
        {FAILURE_CAUSES.flatMap(cause => {
          const count = operations.causes[cause];
          return count ? [<Figure key={cause} label={t(`overview.failure.${cause}`)} value={format("plain", count)}
            open={() => open({ ...failed, cause })} />] : [];
        })}
      </>}
      <Figure label={metric("wastedStopped")} value={`${format("tokens", wasted.stopped)} · ${format("tasks", wasted.stoppedTasks)}`}
        open={wasted.stopped ? () => openList(used("wastedStopped")) : undefined} />
      <Figure label={metric("wastedStalled")} value={format("tokens", wasted.stalled)}
        open={wasted.stalled ? () => openList(used("wastedStalled")) : undefined} />
    </MetricTrend>
    <AnalysisDisclosure name="usageHistory" {...details} />
    <Row left={<>
      <BlockTitle name="waiting" />
      {analysisWaitKinds.map(kind => <Figure key={kind} label={t(`waiting.${kind}`)}
        value={format("tasks", waiting.waitingForUser[kind])}
        open={waiting.waitingForUser[kind] ? () => waitingList(kind) : undefined} />)}
      {analysisWaitAges.map(age => <Figure key={age} label={t(`waitAges.${age}`)} value={format("tasks", waiting.waitAges[age])}
        open={waiting.waitAges[age] ? () => waitingList(age) : undefined} />)}
    </>}>
      <h4 className="mb-2 text-sm font-medium text-muted">{t("overview.activity")}</h4>
      <Grass from={waiting.grass.from} counts={waiting.grass.finished} firstDay={head.firstDay} today={head.today} span={head.period} />
    </Row>
    <AnalysisDisclosure name="waitingHistory" {...details} />
    <Row left={<BlockTitle name="dimensions" />}>
      <Seg label={t("overview.row.dimensions")} value={dimensions.by} onChange={setAxis}
        items={DIMENSION_BYS.map(axis => [axis, t(`usage.by.${axis}`)])} />
      <DimensionTable dimensions={dimensions} open={open} />
      {!dimensions.rows.length && <p className="mt-2 text-sm text-muted">{t("overview.empty")}</p>}
      <More show={hasMore} pending={pending} next={more} />
    </Row>
    <AnalysisDisclosure name="dimensions" {...details} />
  </>;
});

const dimensionColumns = ["accepted", "withoutCorrection", "launches", "failureRate", "measurementRate", "tokens"] as const;

function DimensionTable({ dimensions, open }: { dimensions: Page; open: OpenMetric }) {
  const { t } = useTranslation("analysis");
  const columnLabel = (name: typeof dimensionColumns[number]) => t(`overview.metric.${name}`);
  const rows = dimensions.rows.map(row => {
    const axis = { by: dimensions.by, key: row.key };
    const label = row.status === "noRun" ? t("overview.metric.noRun") : row.status === "unrecorded" ? t("usage.effortNone") : row.label;
    const accepted = { source: "dimensionAcceptance", ...axis } as const;
    const launched = { source: "launches", tab: "launches", ...axis } as const;
    const failure = { source: "runFailures", tab: "runs", ...axis } as const;
    const cells = [
      { text: format("plain", row.accepted), open: choose(row.accepted, accepted) },
      { text: percent(row.withoutCorrectionRate), open: choose(row.withoutCorrection, { ...accepted, facet: "withoutCorrection" }) },
      { text: format("plain", row.launches), open: choose(row.launches, launched) },
      { text: percent(row.failureRate), open: choose(row.failed, failure) },
      { text: percent(row.measurementRate), open: choose(row.measured, { ...launched, facet: "measured" }) },
      { text: format("tokens", row.tokens), open: choose(row.tokens, { ...launched, facet: "measured" }) },
    ];
    return { key: row.key, label, cells };
  });
  function choose(count: number, selection: DrilldownSelection) {
    return count ? () => open(selection) : undefined;
  }
  return <AnalysisTable title={t("overview.row.dimensions")} heading={t(`usage.by.${dimensions.by}`)}
    columns={dimensionColumns.map(columnLabel)} rows={rows} />;
}
