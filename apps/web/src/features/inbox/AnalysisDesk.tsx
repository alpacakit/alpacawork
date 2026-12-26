import { createPortal } from "react-dom";
import { AnalysisLayerPane } from "@/features/analysis/AnalysisLayers";
import { LazyAnalysisView } from "@/features/analysis/lazy";
import { AnalysisLiveProvider, AnalysisReadVisibility } from "@/features/analysis/live";
import { layerOn } from "@/features/analysis/place";
import { useViewStore } from "@/state/view-store";
import { ANALYSIS_DESK } from "./analysis-desk-address";
import { DeskWorkspace, deskColumnClass, useSurface, type useDeskShape } from "./DeskWorkspace";
import { DeskTabsContext } from "./desk-tabs";
import { OpenedFaceTab } from "./OpenedFaceTab";
import type { RightPlacement } from "./column-width";
import { useOpenTaskCore } from "./side-shared";

export function AnalysisDesk({ placement, ...shape }: { placement: RightPlacement } & ReturnType<typeof useDeskShape>) {
  const analysis = useViewStore(state => state.analysis);
  const project = useViewStore(state => state.project);
  const { deliverables, deliverableEntities } = useOpenTaskCore();
  const surface = useSurface();

  return <DeskTabsContext value={ANALYSIS_DESK}><AnalysisLiveProvider>
    <DeskWorkspace placement={placement} {...shape} desk={ANALYSIS_DESK}
      words={{ checklist: undefined, deliverables, deliverableEntities }}
      paint={entry => {
        const { id, ref } = entry;
        if (ref.kind === "analysis") return { body: <div className={deskColumnClass} ref={surface.place} /> };
        if ("place" in ref) return { body: analysis && <AnalysisLayerPane key={id} place={layerOn(analysis, ref.place)} project={project} /> };
        return { body: <OpenedFaceTab desk={ANALYSIS_DESK} entry={entry} /> };
      }}
    />
    <div hidden ref={surface.parked} />
    {analysis && surface.element && createPortal(
      <AnalysisReadVisibility value={surface.shown}>
        <div className="pane-read flex min-h-0 min-w-0 flex-1 flex-col px-pane pt-3">
          <LazyAnalysisView place={analysis} mode="embedded" />
        </div>
      </AnalysisReadVisibility>, surface.element)}
  </AnalysisLiveProvider></DeskTabsContext>;
}
