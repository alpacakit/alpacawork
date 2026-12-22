import { memo } from "react";
import { useTranslation } from "react-i18next";
import { Seg } from "@/components/ui/tabs";
import { ANALYSIS_REVISION_CATEGORIES, ANALYSIS_TURN_LAUNCH_CLASSES } from "@alpacawork/contract/analysis-place";
import { totalTokenCounters } from "@alpacawork/contract";
import { AnalysisDisclosure } from "./AnalysisDisclosure";
import type { AnalysisDetailProps } from "./DetailFigures";
import type { ProcessTasksView, TurnsActivityView } from "./contract";
import { CHECK_ORDERS, type CheckOrder } from "./place";
import { format, percent } from "./format";
import { MarkRoom } from "./parts";
import { BlockTitle, colors, Figure, LayerTitle, MetricTrend, More, type OpenMetric } from "./OverviewParts";
import { DecisionFigures } from "./ReworkLayer";
import { Row } from "./rows";

const usageTokens = ({ tokens }: TurnsActivityView["attribution"]["assigned"]) => tokens
  ? totalTokenCounters(tokens) : null;

export const ProcessLayer = memo(function ProcessLayer({ view, activity, rows, order, setOrder, openCheck, open, details, hasMore, pending, more }: {
  view: ProcessTasksView; activity: TurnsActivityView; rows: ProcessTasksView["checks"]["rows"];
  order: CheckOrder; setOrder: (order: CheckOrder) => void; openCheck: (id: string) => void; open: OpenMetric;
  details: AnalysisDetailProps; hasMore: boolean; pending: boolean; more: () => void;
}) {
  const { t } = useTranslation("analysis");
  const metric = (name: string) => t(`overview.metric.${name}`);
  const { checks, deliverables } = view;
  const excluded = deliverables.importedWithoutHistory + deliverables.importedTimingUnknown + deliverables.withoutVersions;
  const checkNg = { source: "checkNg", tab: "tasks" } as const;
  const tokenAmount = (type: keyof typeof activity.attribution) => usageTokens(activity.attribution[type]);
  return <><LayerTitle name="process" />
    <Row left={<>
      <BlockTitle name="checks" info={<>
        <Figure label={metric("activeChecks")} value={format("plain", checks.counts.active)} />
        <Figure label={metric("withSubject")} value={format("times", checks.counts.withSubject)} />
        <Figure label={metric("subjectMissing")} value={format("times", checks.counts.withoutSubject)} />
        <Figure label={metric("excluded")} value={format("plain", checks.counts.excluded)} />
        <Figure label={metric("excludedWithNg")} value={format("plain", checks.counts.excludedWithNg)} />
        <Figure label={metric("checkAddedAfterAcceptance")} value={format("plain", checks.addedAfterAcceptance)} />
        <Figure label={metric("checkAfterAcceptance")} value={format("times", checks.verdictsAfterAcceptance)} />
      </>} />
      <Figure label={metric("failed")} value={format("times", checks.counts.ng)} open={checks.counts.ng ? () => open(checkNg) : undefined} />
      <Figure label={metric("verdicts")} value={format("times", checks.counts.verdicts)} />
      <Figure label={metric("ngRate")} value={percent(checks.counts.ngRate)} />
    </>}>
      <Seg label={t("overview.row.checks")} value={order} onChange={setOrder}
        items={CHECK_ORDERS.map(key => [key, `${metric(key)} · ${format("plain", checks.counts[key])}`])} />
      <ul className="mt-2 grid grid-cols-[auto_minmax(0,1fr)_auto] divide-y divide-line">
        {rows.map(row => <li key={row.key} className="col-span-full grid grid-cols-subgrid">
          <button type="button" className="hang col-span-full grid min-h-(--control) grid-cols-subgrid items-baseline gap-x-2 rounded-control py-2 text-start hover:bg-hover narrow:min-h-11"
            onClick={() => openCheck(row.key)} data-analysis-check={row.key}>
            <span className="text-muted">{row.key}</span>
            <span className="min-w-0 [overflow-wrap:anywhere]">{row.label}</span>
            <span className="inline-flex items-baseline justify-self-end gap-0.5 font-medium tabular-nums">{format("plain", row[order])}<MarkRoom /></span>
          </button>
        </li>)}
      </ul>
      {!rows.length && <p className="mt-2 text-sm text-muted">{t("overview.empty")}</p>}
      <More show={hasMore} pending={pending} next={more} />
    </Row>
    <Row left={<>
      <BlockTitle name="revisions" info={<>
        <Figure label={metric("importedWithoutHistory")} value={format("plain", deliverables.importedWithoutHistory)} />
        <Figure label={metric("importedTimingUnknown")} value={format("plain", deliverables.importedTimingUnknown)} />
        <Figure label={metric("withoutVersions")} value={format("plain", deliverables.withoutVersions)} />
        <Figure label={metric("revisionsAddedAfterAcceptance")} value={format("plain", deliverables.addedAfterAcceptance)} />
        <Figure label={metric("versionsAfterAcceptance")} value={format("plain", deliverables.versionsAfterAcceptance)} />
        <Figure label={metric("droppedBeforeAcceptance")} value={format("plain", deliverables.droppedBeforeAcceptance)} />
      </>} />
      <Figure label={metric("measured")} value={format("tasks", deliverables.measured)} />
      <Figure label={metric("revisionRate")} value={percent(deliverables.revisionRate)} />
      <Figure label={metric("revisedAgainRate")} value={`${percent(deliverables.revisedAgainRate)} · ${deliverables.revisedAgainVersions}/${deliverables.addedVersions}`} />
      <Figure label={metric("excluded")} value={format("tasks", excluded)} />
    </>}>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-x-6 gap-y-1">
        {ANALYSIS_REVISION_CATEGORIES.map(facet => <Figure key={facet} label={metric(facet)} value={format("tasks", deliverables[facet])}
          open={deliverables[facet] ? () => open({ source: "multipleRevisions", facet, tab: "deliverables" }) : undefined} />)}
      </div>
    </Row>
    <AnalysisDisclosure name="pullRequests" {...details} />
    <MetricTrend name="turns" head={activity.head} daily={activity.daily} open={open} selection={{ source: "turnActivity", tab: "turns" }}
      series={ANALYSIS_TURN_LAUNCH_CLASSES.map((facet, at) => ({
        name: metric(facet), color: [colors.stopped, colors.good, colors.choice][at]!,
        total: activity[facet], values: activity.daily.map(point => point[facet]),
        selection: { source: "turnActivity", facet, tab: "turns" },
      }))}
      lines={[{ name: metric("tokens"), values: activity.daily.map(point => usageTokens(point.attribution.assigned)), scale: "tokens", format: value => format("tokens", value) }]}>
      {(["assigned", "merged", "unknown"] as const).map(type => <Figure key={type} label={metric(type)}
        value={tokenAmount(type) === null ? "—" : format("tokens", tokenAmount(type)!)} />)}
    </MetricTrend>
    <Row left={<h3 className="font-semibold">{metric("ai")}</h3>}>
      <DecisionFigures decisions={view.aiDecisions} by="ai" open={open} />
    </Row>
  </>;
});
