import { useTranslation } from "react-i18next";
import { Seg } from "@/components/ui/tabs";
import { ANALYSIS_LAUNCH_STATES } from "@alpacawork/contract/analysis-place";
import type { AnalysisDetailProps } from "./DetailFigures";
import type { UsageOperationsView } from "./contract";
import { format, percent } from "./format";
import { useKept } from "./kept";
import { colors, Figure, Meanings, MetricTrend, type ChartSeries } from "./OverviewParts";
import { FAILURE_CAUSES, type ListValue } from "./place";

const used = (value: ListValue) => ({ set: "used", value, group: null, member: null }) as const;
type LaunchMeasure = "launches" | "tokens" | "failed";

/** What was launched each day: how many Runs, their tokens, what failed, and what was spent on work that was not accepted. */
export function LaunchChart({ operations, open, openList }: Pick<AnalysisDetailProps, "open" | "openList"> & { operations: UsageOperationsView }) {
  const { t } = useTranslation("analysis");
  const [measure, setMeasure] = useKept<LaunchMeasure>("launchMeasure", "launches");
  const { head, daily, usage, failures, wasted } = operations;
  const metric = (name: string) => t(`overview.metric.${name}`);
  const select = (facet?: string) => ({ source: "launches", tab: "launches", facet }) as const;
  const failed = { source: "runFailures", tab: "runs" } as const;
  const launchSeries: Record<LaunchMeasure, ChartSeries[]> = {
    launches: ANALYSIS_LAUNCH_STATES.map((facet, at) => ({ name: metric(facet), color: [colors.total, colors.unknown, colors.part1][at]!,
      total: usage[facet], values: daily.map(point => point.usage[facet]), selection: select(facet) })),
    failed: [{ name: metric("failed"), color: colors.change, total: failures.failed, values: daily.map(point => point.failures.failed), selection: failed }],
    tokens: [{ name: metric("tokens"), color: colors.total, total: usage.tokens, values: daily.map(point => point.usage.tokens), selection: select() }],
  };
  return <MetricTrend name="launches" head={head} daily={daily} series={launchSeries[measure]} kind={measure === "tokens" ? "tokens" : "times"}
    selection={measure === "failed" ? failed : select()} open={open}
    info={<Meanings of={["wastedStopped", ...measure === "failed" ? ["measured"] : []].map(key => ({ key, name: metric(key) }))} />}
    headline={<Seg label={t("overview.row.launches")} value={measure} onChange={setMeasure}
      items={(["launches", "tokens", "failed"] as const).map(key => [key, metric(key)])} />}>
    <Figure label={metric("failureRate")} value={percent(failures.failureRate)}
      open={measure !== "failed" && failures.failed ? () => open(failed) : undefined} />
    {measure === "failed" && <>
      <Figure label={metric("measured")} value={`${format("plain", failures.measured)}${t("sep")}${format("tokens", failures.tokens)}`}
        open={failures.measured ? () => open({ ...failed, facet: "measured" }) : undefined} />
      <Figure label={metric("tokensUnknown")} value={format("plain", failures.tokensUnknown)}
        open={failures.tokensUnknown ? () => open({ ...failed, facet: "tokensUnknown" }) : undefined} />
      {FAILURE_CAUSES.flatMap(cause => {
        const count = operations.causes[cause];
        return count ? [<Figure key={cause} label={t(`overview.failure.${cause}`)} value={format("plain", count)} open={() => open({ ...failed, cause })} />] : [];
      })}
    </>}
    <Figure label={metric("wastedStopped")} value={`${format("tokens", wasted.stopped)}${t("sep")}${format("tasks", wasted.stoppedTasks)}`}
      open={wasted.stopped ? () => openList(used("wastedStopped")) : undefined} />
    <Figure label={metric("wastedStalled")} value={format("tokens", wasted.stalled)}
      open={wasted.stalled ? () => openList(used("wastedStalled")) : undefined} />
  </MetricTrend>;
}
