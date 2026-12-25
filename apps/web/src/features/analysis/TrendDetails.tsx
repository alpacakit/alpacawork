import { Fragment, useState } from "react";
import { useTranslation } from "react-i18next";
import { Seg } from "@/components/ui/tabs";
import { totalTokenCounters } from "@alpacawork/contract";
import { ANALYSIS_LAUNCH_STATES, ANALYSIS_REVISION_CATEGORIES, ANALYSIS_TURN_LAUNCH_CLASSES } from "@alpacawork/contract/analysis-place";
import { AnalysisTable } from "./AnalysisTable";
import type { AnalysisDetailProps } from "./DetailFigures";
import { DimensionDetails } from "./DimensionDetails";
import type { CoreTasksView, ProcessTasksView, ReworkTasksView, TurnsActivityView, UsageDimensionsView, UsageOperationsView } from "./contract";
import { useCore, useDimensions, useOperations, useProcess, useRework } from "./data";
import { duration, format, percent } from "./format";
import { BlockTitle, colors, Figure, MetricTrend, More, SectionSkeleton, type ChartSeries, type OpenMetric } from "./OverviewParts";
import { ReadPart, useReadSet } from "./parts";
import { DIMENSION_BYS, FAILURE_CAUSES, type DimensionBy, type DrilldownSelection, type ListValue } from "./place";
import { Row } from "./rows";
import { PullRequestDetails } from "./TaskHistoryDetails";
import { UsageHistoryDetails } from "./UsageHistoryDetails";

/** The accepted tasks by day: how often their reports were sent back and what that added, and the tokens each used. */
export function SendBackDetails({ project, span, open }: AnalysisDetailProps) {
  const { t } = useTranslation("analysis");
  const set = useReadSet("sendBacks", [useCore(project, span), useRework(project, span)]);
  const metric = (name: string) => t(`overview.metric.${name}`);
  return <ReadPart set={set} skeleton={<SectionSkeleton />}>{([core, rework]) => {
    const { head, daily, counts: { value: { tokens } } } = core as CoreTasksView, { sendBacks: { frequency }, daily: days } = rework as ReworkTasksView;
    const counted = { zero: [colors.good, days.map(day => day.accepted - day.sentBackOnce - day.sentBackMultiple)],
      one: [colors.choice, days.map(day => day.sentBackOnce)], multiple: [colors.change, days.map(day => day.sentBackMultiple)] } as const;
    return <>
      <MetricTrend name="sendBacks" head={head} daily={days} open={open} selection={{ source: "acceptance" }}
        series={(["zero", "one", "multiple"] as const).map(facet => ({ name: metric(facet), color: counted[facet][0], total: frequency[facet].tasks,
          values: [...counted[facet][1]], selection: { source: "multipleSendBacks", facet, tab: "tasks" } }))}>
        {(["one", "multiple"] as const).map(facet => <Fragment key={facet}>
          <h4 className="mt-3 text-sm font-medium">{metric(facet)}</h4>
          <Figure label={metric("extraTokens")} value={format("tokens", frequency[facet].tokens.total)} />
          <Figure label={metric("extraTime")} value={duration(frequency[facet].aiMs.total)} />
        </Fragment>)}
      </MetricTrend>
      <MetricTrend name="tokens" head={head} daily={daily} open={open} selection={{ source: "acceptance", facet: "tokens" }} kind="tokens"
        series={(["first", "later"] as const).map(part => ({ name: metric(`${part}Tokens`), color: colors[part], total: tokens[part].total,
          values: daily.map(day => day.tokens[part].perTask ?? 0), label: tokens[part].perTask === null ? "—" : format("tokens", tokens[part].perTask) }))}
        lines={[{ scale: "tokens", lines: [{ name: metric("rolling7"), values: daily.map(day => day.rolling7.tokensPerTask.value), format: value => format("tokens", value) }] }]} />
    </>;
  }}</ReadPart>;
}

/** How often the accepted tasks' deliverables were revised, and their pull requests. */
export function RevisionDetails(props: AnalysisDetailProps) {
  const { t } = useTranslation("analysis");
  const { project, span, open } = props;
  const read = useProcess(project, span);
  const set = useReadSet("process", [read]);
  const metric = (name: string) => t(`overview.metric.${name}`);
  return <>
    <ReadPart set={set} skeleton={<SectionSkeleton />}>{([data]) => {
      const { deliverables } = data as ProcessTasksView;
      const excluded = deliverables.importedWithoutHistory + deliverables.importedTimingUnknown + deliverables.withoutVersions;
      return <Row left={<>
        <BlockTitle name="revisions" info={<>
          {(["importedWithoutHistory", "importedTimingUnknown", "withoutVersions", "versionsAfterAcceptance", "droppedBeforeAcceptance"] as const).map(key =>
            <Figure key={key} label={metric(key)} value={format("plain", deliverables[key])} />)}
          <Figure label={metric("revisionsAddedAfterAcceptance")} value={format("plain", deliverables.addedAfterAcceptance)} />
        </>} />
        <Figure label={metric("measured")} value={format("tasks", deliverables.measured)} />
        <Figure label={metric("revisionRate")} value={percent(deliverables.revisionRate)} />
        <Figure label={metric("revisedAgainRate")} value={`${percent(deliverables.revisedAgainRate)} (${deliverables.revisedAgainVersions}/${deliverables.addedVersions})`} />
        <Figure label={metric("excluded")} value={format("tasks", excluded)} />
      </>}>
        {ANALYSIS_REVISION_CATEGORIES.map(facet => <Figure key={facet} label={metric(facet)} value={format("tasks", deliverables[facet])}
          open={deliverables[facet] ? () => open({ source: "multipleRevisions", facet, tab: "deliverables" }) : undefined} />)}
      </Row>;
    }}</ReadPart>
    <PullRequestDetails {...props} />
  </>;
}

const usageTokens = ({ tokens }: TurnsActivityView["attribution"]["assigned"]) => tokens ? totalTokenCounters(tokens) : null;
const used = (value: ListValue) => ({ set: "used", value, group: null, member: null }) as const;
type LaunchMeasure = "launches" | "tokens" | "failed";

/** The turns and the Runs they launched, with what failed and what was spent on work that was not accepted. */
export function TurnDetails(props: AnalysisDetailProps) {
  const { project, span } = props;
  const { activity, operations } = useOperations(project, span);
  const set = useReadSet("turns", [activity, operations]);
  return <>
    <ReadPart set={set} skeleton={<SectionSkeleton />}>{([turns, launches]) =>
      <TurnCharts {...props} activity={turns as TurnsActivityView} operations={launches as UsageOperationsView} />}</ReadPart>
    <UsageHistoryDetails {...props} />
  </>;
}

function TurnCharts({ activity, operations, open, openList }: AnalysisDetailProps & { activity: TurnsActivityView; operations: UsageOperationsView }) {
  const { t } = useTranslation("analysis");
  const [measure, setMeasure] = useState<LaunchMeasure>("launches");
  const { head, daily, usage, failures, wasted } = operations;
  const metric = (name: string) => t(`overview.metric.${name}`);
  const select = (facet?: string) => ({ source: "launches", tab: "launches", facet }) as const;
  const failed = { source: "runFailures", tab: "runs" } as const;
  const launchSeries: Record<LaunchMeasure, ChartSeries[]> = {
    launches: ANALYSIS_LAUNCH_STATES.map((facet, at) => ({ name: metric(facet), color: [colors.good, colors.stopped, colors.first][at]!,
      total: usage[facet], values: daily.map(point => point.usage[facet]), selection: select(facet) })),
    failed: [{ name: metric("failed"), color: colors.change, total: failures.failed, values: daily.map(point => point.failures.failed), selection: failed }],
    tokens: [{ name: metric("tokens"), color: colors.first, total: usage.tokens, values: daily.map(point => point.usage.tokens), selection: select() }],
  };
  return <>
    <MetricTrend name="turns" head={activity.head} daily={activity.daily} open={open} selection={{ source: "turnActivity", tab: "turns" }}
      series={ANALYSIS_TURN_LAUNCH_CLASSES.map((facet, at) => ({
        name: metric(facet), color: [colors.stopped, colors.good, colors.choice][at]!,
        total: activity[facet], values: activity.daily.map(point => point[facet]), selection: { source: "turnActivity", facet, tab: "turns" },
      }))}
      lines={[{ scale: "tokens", lines: [{ name: metric("tokens"), values: activity.daily.map(point => usageTokens(point.attribution.assigned)), format: value => format("tokens", value) }] }]}>
      {(["assigned", "merged", "unknown"] as const).map(type => {
        const tokens = usageTokens(activity.attribution[type]);
        return <Figure key={type} label={metric(type)} value={tokens === null ? "—" : format("tokens", tokens)} />;
      })}
    </MetricTrend>
    <MetricTrend name="launches" head={head} daily={daily} series={launchSeries[measure]} kind={measure === "tokens" ? "tokens" : "plain"}
      selection={measure === "failed" ? failed : select()} open={open}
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
    </MetricTrend>
  </>;
}

/** The days' work by one axis (model, skill, tool, …). */
export function BreakdownDetails(props: AnalysisDetailProps) {
  const { t } = useTranslation("analysis");
  const { project, span, open } = props;
  const [axis, setAxis] = useState<DimensionBy>("model");
  const read = useDimensions(project, span, axis);
  const set = useReadSet("dimensions", [read]);
  return <>
    <BlockTitle name="dimensions" />
    <Seg label={t("overview.row.dimensions")} value={axis} onChange={setAxis} items={DIMENSION_BYS.map(by => [by, t(`usage.by.${by}`)])} />
    <ReadPart set={set} skeleton={<SectionSkeleton />}>{([data]) => {
      const pages = (data as { pages: UsageDimensionsView[] }).pages, rows = pages.flatMap(page => page.rows);
      return <>
        <DimensionTable dimensions={{ by: pages[0]!.by, rows }} open={open} />
        {!rows.length && <p className="mt-2 text-sm text-muted">{t("overview.empty")}</p>}
        <More show={read.hasNextPage} pending={read.isFetchingNextPage} next={() => void read.fetchNextPage()} />
      </>;
    }}</ReadPart>
    <div className="mt-6"><DimensionDetails {...props} /></div>
  </>;
}

type Page = Pick<UsageDimensionsView, "rows" | "by">;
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
      { text: percent(row.measurementRate) },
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
