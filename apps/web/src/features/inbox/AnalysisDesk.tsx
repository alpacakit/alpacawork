import { useState } from "react";
import { createPortal } from "react-dom";
import { useReaderTask } from "@/data/queries";
import { AnalysisLayerPane } from "@/features/analysis/AnalysisLayers";
import { LazyAnalysisView } from "@/features/analysis/lazy";
import { AnalysisLiveProvider, AnalysisReadVisibility } from "@/features/analysis/live";
import { Reader } from "@/features/reader/Reader";
import { useViewStore } from "@/state/view-store";
import { ANALYSIS_DESK } from "./analysis-desk-address";
import { DeskWorkspace, deskColumnClass, useSurface, type useDeskShape } from "./DeskWorkspace";
import { DeskTabsContext } from "./desk-tabs";
import { OpenTaskTabBody } from "./TaskTabs";
import type { RightPlacement } from "./column-width";
import { useOpenTaskCore } from "./side-shared";
import { isItemTab, tabOwner, type ItemKind, type TabRef } from "./tab-kinds";

export function AnalysisDesk({ placement, ...shape }: { placement: RightPlacement } & ReturnType<typeof useDeskShape>) {
  const analysis = useViewStore(state => state.analysis);
  const project = useViewStore(state => state.project);
  const { deliverables, deliverableEntities } = useOpenTaskCore();
  const surface = useSurface("data-desk-analysis");

  return <DeskTabsContext value={ANALYSIS_DESK}><AnalysisLiveProvider>
    <DeskWorkspace placement={placement} {...shape} desk={ANALYSIS_DESK}
      words={{ checklist: undefined, deliverables, deliverableEntities }}
      paint={({ id, ref }) => {
        if (ref.kind === "analysis") return { body: <div className={deskColumnClass} ref={surface.place} /> };
        if ("place" in ref) return { body: <AnalysisLayerPane key={id} place={ref.place} project={project} /> };
        if (ref.kind === "task") return {
          body: <Reader key={id} mode="embedded" chrome="history" taskTab={ref} />,
        };
        const owner = tabOwner("", ref);
        return isItemTab(ref) && owner ? {
          body: <AnalysisItemBody key={id} owner={owner} tab={ref} />,
        } : { body: null };
      }}
    />
    <div hidden ref={surface.parked} />
    {analysis && surface.element && createPortal(
      <AnalysisReadVisibility value={surface.shown}>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col px-5 pt-3">
          <LazyAnalysisView place={analysis} mode="embedded" />
        </div>
      </AnalysisReadVisibility>, surface.element)}
  </AnalysisLiveProvider></DeskTabsContext>;
}

function AnalysisItemBody({ owner, tab }: { owner: string; tab: TabRef<ItemKind> }) {
  const task = useReaderTask(owner);
  const [source, setSource] = useState(false);
  return <OpenTaskTabBody task={owner} project={task?.projectId ?? ""} activeTab={tab} showSource={source} onShowSource={setSource} />;
}
