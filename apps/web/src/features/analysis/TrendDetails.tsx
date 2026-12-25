import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { Seg } from "@/components/ui/tabs";
import { totalTokenCounters } from "@alpacawork/contract";
import { ANALYSIS_REVISION_CATEGORIES, ANALYSIS_TURN_LAUNCH_CLASSES } from "@alpacawork/contract/analysis-place";
import { AnalysisTable } from "./AnalysisTable";
import type { AnalysisDetailProps } from "./DetailFigures";
import { PageTail } from "./DetailRows";
import { DimensionDetails } from "./DimensionDetails";
import type { CoreTasksView, ProcessTasksView, ReworkTasksView, TurnsActivityView, UsageDimensionsView } from "./contract";
import { useCore, useDimensions, useProcess, useRework, useTurnActivity } from "./data";
import { duration, format, share } from "./format";
import { useKept } from "./kept";
import { BlockTitle, colors, Figure, MetricTrend, Rate, SectionSkeleton, SubTitle, type OpenMetric } from "./OverviewParts";
import { ReadPart, useReadSet } from "./parts";
import { DIMENSION_BYS, type DimensionBy, type DrilldownSelection } from "./place";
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
      <MetricTrend dated name="sendBacks" head={head} daily={days} kind="tasks" open={open} selection={{ source: "acceptance" }}
        series={(["zero", "one", "multiple"] as const).map(facet => ({ name: metric(facet), color: counted[facet][0], total: frequency[facet].tasks,
          values: [...counted[facet][1]], selection: { source: "multipleSendBacks", facet, tab: "tasks" } }))}>
        {(["one", "multiple"] as const).map(facet => <Fragment key={facet}>
          <SubTitle className="mt-3">{metric(facet)}</SubTitle>
          <Figure label={metric("extraTokens")} value={format("tokens", frequency[facet].tokens.total)} />
          <Figure label={metric("extraTime")} value={duration(frequency[facet].aiMs.total)} />
        </Fragment>)}
      </MetricTrend>
      <MetricTrend dated name="tokens" head={head} daily={daily} open={open} selection={{ source: "acceptance", facet: "tokens" }} kind="tokens"
        series={(["first", "later"] as const).map(part => ({ name: metric(`${part}Tokens`), color: { first: colors.part1, later: colors.part2 }[part], total: tokens[part].total,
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
            <Figure key={key} label={metric(key)} value={format("tasks", deliverables[key])} />)}
          <Figure label={metric("revisionsAddedAfterAcceptance")} value={format("tasks", deliverables.addedAfterAcceptance)} />
        </>} />
        <Figure label={metric("recorded")} value={format("tasks", deliverables.measured)} />
        <Figure label={metric("revisionRate")} value={<Rate part={deliverables.revisedOnce + deliverables.revisedMultiple} whole={deliverables.measured} />} />
        <Figure label={metric("revisedAgainRate")} value={<Rate part={deliverables.revisedAgainVersions} whole={deliverables.addedVersions} />} />
        <Figure label={metric("withoutHistory")} value={format("tasks", excluded)} />
      </>}>
        {ANALYSIS_REVISION_CATEGORIES.map(facet => <Figure key={facet} label={metric(facet)} value={format("tasks", deliverables[facet])}
          open={deliverables[facet] ? () => open({ source: "multipleRevisions", facet, tab: "deliverables" }) : undefined} />)}
      </Row>;
    }}</ReadPart>
    <PullRequestDetails {...props} />
  </>;
}

const usageTokens = ({ tokens }: TurnsActivityView["attribution"]["assigned"]) => tokens ? totalTokenCounters(tokens) : null;

/** The turns by how many Runs each launched. */
export function TurnDetails(props: AnalysisDetailProps) {
  const { project, span } = props;
  const set = useReadSet("turns", [useTurnActivity(project, span)]);
  return <>
    <ReadPart set={set} skeleton={<SectionSkeleton />}>{([turns]) => <TurnChart {...props} activity={turns as TurnsActivityView} />}</ReadPart>
    <UsageHistoryDetails {...props} />
  </>;
}

function TurnChart({ activity, open }: AnalysisDetailProps & { activity: TurnsActivityView }) {
  const { t } = useTranslation("analysis");
  const metric = (name: string) => t(`overview.metric.${name}`);
  return <MetricTrend dated name="turns" head={activity.head} daily={activity.daily} kind="times" open={open} selection={{ source: "turnActivity", tab: "turns" }}
    series={ANALYSIS_TURN_LAUNCH_CLASSES.map((facet, at) => ({
      name: metric(facet), color: [colors.stopped, colors.good, colors.choice][at]!,
      total: activity[facet], values: activity.daily.map(point => point[facet]), selection: { source: "turnActivity", facet, tab: "turns" },
    }))}
    lines={[{ scale: "tokens", lines: [{ name: metric("tokens"), values: activity.daily.map(point => usageTokens(point.attribution.assigned)), format: value => format("tokens", value) }] }]}>
    {(["assigned", "merged", "unknown"] as const).map(type => {
      const tokens = usageTokens(activity.attribution[type]);
      return <Figure key={type} label={metric(type)} value={tokens === null ? "—" : format("tokens", tokens)} />;
    })}
  </MetricTrend>;
}

/** The days' work by one axis (model, skill, tool, …). */
export function BreakdownDetails(props: AnalysisDetailProps) {
  const { t } = useTranslation("analysis");
  const { project, span, open } = props;
  const [axis, setAxis] = useKept<DimensionBy>("breakdown", "model");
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
        <PageTail query={read} total={pages[0]!.total} shown={rows.length} />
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
      { text: format("tasks", row.accepted), open: choose(row.accepted, accepted) },
      { text: share(row.withoutCorrectionRate), open: choose(row.withoutCorrection, { ...accepted, facet: "withoutCorrection" }) },
      { text: format("times", row.launches), open: choose(row.launches, launched) },
      { text: share(row.failureRate), open: choose(row.failed, failure) },
      { text: share(row.measurementRate) },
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
