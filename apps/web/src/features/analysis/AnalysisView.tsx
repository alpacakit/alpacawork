import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon, shareIcon } from "@/components/ui/icon";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { Seg } from "@/components/ui/tabs";
import type { ReaderMode } from "@/features/reader/Reader";
import { ListScroll } from "@/features/shell/ListScroll";
import { later as scheduleLater } from "@/lib/later";
import { cn } from "@/lib/utils";
import { useViewStore } from "@/state/view-store";
import type { AnalysisDetailProps } from "./DetailFigures";
import { AnalysisLayers, loadAnalysisLayers } from "./AnalysisLayers";
import { CoreLayer } from "./CoreLayer";
import { OperationsLayer } from "./OperationsLayer";
import { ProcessLayer } from "./ProcessLayer";
import { RebuildAnalysisButton } from "./RebuildAnalysisButton";
import { ReworkLayer } from "./ReworkLayer";
import type { CoreTasksView, ProcessTasksView, ReworkTasksView, TurnsActivityView, UsageDimensionsView, UsageOperationsView, WaitingTasksView } from "./contract";
import { useCoreLayer, useOperationsLayer, useProcessLayer, useReworkLayer } from "./data";
import { daysBetween, spanLabel } from "./format";
import { AnalysisLiveProvider } from "./live";
import { PointerTip, ReadPart, useReadSet } from "./parts";
import { cardSpanOf, normalizeDrill, PERIODS, stepChosen, type AnalysisPlace, type CheckOrder, type DimensionBy, type Period, type Span } from "./place";
import type { OpenList, OpenMetric } from "./OverviewParts";

type Props = { place: AnalysisPlace; mode: ReaderMode };

export function AnalysisView(props: Props) {
  return props.mode === "sheet" ? <AnalysisLiveProvider><AnalysisBody {...props} /></AnalysisLiveProvider> : <AnalysisBody {...props} />;
}

function AnalysisBody({ place, mode }: Props) {
  const { t } = useTranslation("analysis");
  useEffect(() => { scheduleLater(() => void loadAnalysisLayers().catch(() => {}), { priority: "background" }); }, []);
  const project = useViewStore(state => state.project);
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const span = place.span;
  const core = useCoreLayer(project, span, root);
  const set = useReadSet("core", [core.tasks]);
  // Measure proximity against the overview once its loading placeholder has been replaced.
  const lowerRoot = set.data || core.tasks.isError ? root : null;
  const head = (set.data?.[0] as CoreTasksView | undefined)?.head;
  const days = head?.period ?? null;
  const length = days ? daysBetween(days.from, days.to) : 0;
  const preset = "period" in span ? span.period : "";
  const earlier = head ? stepChosen(span, head, -1) : null;
  const later = head ? stepChosen(span, head, 1) : null;
  const showSpan = (next: Span) => useViewStore.getState().showAnalysis({ span: next, list: null, card: null });
  const open = useCallback<OpenMetric>(selection => {
    const state = useViewStore.getState();
    if (state.analysis) state.showAnalysis({ span: state.analysis.span, list: null, card: null, drill: normalizeDrill(selection) });
  }, []);
  const openList = useCallback<OpenList>(list => {
    const state = useViewStore.getState();
    if (state.analysis) state.showAnalysis({ span: state.analysis.span, list, card: null });
  }, []);
  const details = useMemo<AnalysisDetailProps>(() => ({ project, span, openList }), [project, span, openList]);
  const openCheck = useCallback((check: string) => {
    const state = useViewStore.getState();
    if (state.analysis) state.showAnalysis({ span: state.analysis.span, list: null, card: null, check });
  }, []);
  return <>
    {/* The scroll frame takes back the 8px round the face and keeps the words' line itself: a phone's detail stands on
        16px, and on a computer the column it stands in already set the line. */}
    <ListScroll ref={setRoot} overlaid className={cn("overflow-x-hidden overflow-y-auto", mode === "sheet" ? "pane-side -mx-(--list-line) scroll-gutter" : "pane-read -mx-(--scroll-side) scroll-gutter [--scroll-room:var(--hang)]")}>
      <div className="@container/analysis flex flex-col gap-6 pb-8">
        <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2 pt-1 @max-[36rem]/analysis:justify-between">
          <Seg label={t("period.label")} value={preset} onChange={period => showSpan({ period: period as Period })}
            items={PERIODS.map(each => [each, t(`period.${each}`)] as const)} />
          <div className="flex items-center gap-0.5 whitespace-nowrap @max-[36rem]/analysis:order-last @max-[36rem]/analysis:w-full">
            <StepButton direction="left" next={earlier} step={showSpan} />
            <b className="min-w-[13em] px-2 text-center font-semibold @max-[36rem]/analysis:min-w-0 @max-[36rem]/analysis:flex-1">
              {days ? `${spanLabel(days.from, days.to)}${length > 1 && !preset ? `${t("sep")}${t("period.days", { count: length })}` : ""}` : " "}
            </b>
            <StepButton direction="right" next={later} step={showSpan} />
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <RebuildAnalysisButton />
            <Button variant="outline" onClick={() => useViewStore.getState().showAnalysis({ ...place, card: cardSpanOf(span) })}>
              <Icon name={shareIcon()} className="size-3.5" />{t("card.make")}
            </Button>
          </div>
        </div>
        <section ref={core.ref} data-analysis-section="core">
          <ReadPart set={set} skeleton={<OverviewSkeleton core />}>
            {([view]) => <CoreLayer view={view as CoreTasksView} conditionChanges={core.conditionChanges.data} conditionChangesFailed={core.conditionChanges.isError}
              current={set.current} open={open} details={details} />}
          </ReadPart>
        </section>
        <LowerLayers details={details} root={lowerRoot} open={open} openCheck={openCheck} />
      </div>
    </ListScroll>
    {mode === "sheet" && <AnalysisLayers place={place} project={project} days={days} />}
    <PointerTip root={root} />
  </>;
}

function StepButton({ direction, next, step }: { direction: "left" | "right"; next: Span | null; step: (span: Span) => void }) {
  const { t } = useTranslation("analysis");
  const name = t(direction === "left" ? "period.earlier" : "period.later");
  return <Button type="button" variant="quiet" size="icon" aria-label={name} title={name} disabled={next === null} onClick={() => { if (next) step(next); }}>
    <Icon name={direction} className="size-3.5" />
  </Button>;
}

function OverviewSkeleton({ core = false }: { core?: boolean }) {
  const [began] = useState(() => performance.now());
  return <RegionSkeleton shape={core ? "analysisOverview" : "analysisSection"} waitFrom={began} />;
}

const LowerLayers = memo(function LowerLayers({ details, root, open, openCheck }: {
  details: AnalysisDetailProps; root: HTMLElement | null; open: OpenMetric; openCheck: (id: string) => void;
}) {
  const { project, span } = details;
  const [order, setOrder] = useState<CheckOrder>("firstNg");
  const [axis, setAxis] = useState<DimensionBy>("model");
  const rework = useReworkLayer(project, span, root);
  const process = useProcessLayer(project, span, root, order);
  const ops = useOperationsLayer(project, span, root, axis);
  const reworkSet = useReadSet("rework", [rework.rework]);
  const processSet = useReadSet("process", [process.process, process.activity]);
  const opsSet = useReadSet("operations", [ops.operations, ops.waiting, ops.dimensions]);
  return <>
    <section ref={rework.ref} data-analysis-section="rework">
      <ReadPart set={reworkSet} skeleton={<OverviewSkeleton />}>
        {([view]) => <ReworkLayer view={view as ReworkTasksView} open={open} />}
      </ReadPart>
    </section>
    <section ref={process.ref} data-analysis-section="process">
      <ReadPart set={processSet} skeleton={<OverviewSkeleton />}>
        {([data, activity]) => {
          const pages = (data as { pages: ProcessTasksView[] }).pages;
          return <ProcessLayer view={pages[0]!} rows={pages.flatMap(page => page.checks.rows)} order={order} setOrder={setOrder}
            activity={activity as TurnsActivityView} details={details} openCheck={openCheck} open={open} hasMore={!!process.process.hasNextPage}
            pending={process.process.isFetchingNextPage} more={() => void process.process.fetchNextPage()} />;
        }}
      </ReadPart>
    </section>
    <section ref={ops.ref} data-analysis-section="operations">
      <ReadPart set={opsSet} skeleton={<OverviewSkeleton />}>
        {([operations, waiting, data]) => {
          const pages = (data as { pages: UsageDimensionsView[] }).pages;
          return <OperationsLayer operations={operations as UsageOperationsView} waiting={waiting as WaitingTasksView}
            dimensions={{ by: pages[0]!.by, rows: pages.flatMap(page => page.rows) }} setAxis={setAxis} open={open} details={details}
            hasMore={!!ops.dimensions.hasNextPage} pending={ops.dimensions.isFetchingNextPage} more={() => void ops.dimensions.fetchNextPage()} />;
        }}
      </ReadPart>
    </section>
  </>;
});
