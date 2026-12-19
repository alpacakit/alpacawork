import { useState } from "react";
import { createPortal } from "react-dom";
import { useReaderTask, useTaskHistory, useWorkspaceInfo } from "@/data/queries";
import { AnalysisLayerPane } from "@/features/analysis/AnalysisLayers";
import { LazyAnalysisView } from "@/features/analysis/lazy";
import { AnalysisLiveProvider, AnalysisReadVisibility } from "@/features/analysis/live";
import { Reader } from "@/features/reader/Reader";
import { useChecklistRead } from "@/features/reader/turns/turn-checks";
import { useViewStore } from "@/state/view-store";
import { ANALYSIS_DESK } from "./analysis-desk-address";
import { DeskTaskId, DeskWorkspace, deskColumnClass, useSurface, type useDeskShape } from "./DeskWorkspace";
import { OpenTaskTabBody } from "./TaskTabs";
import type { RightPlacement } from "./column-width";
import { useOpenTaskCore } from "./side-shared";
import { isItemTab, tabOwner, type ItemKind, type TabRef } from "./tab-kinds";

export function AnalysisDesk({ placement, ...shape }: { placement: RightPlacement } & ReturnType<typeof useDeskShape>) {
  const analysis = useViewStore(state => state.analysis);
  const project = useViewStore(state => state.project);
  const { task, deliverables, deliverableEntities } = useOpenTaskCore();
  const root = useWorkspaceInfo(info => info.root);
  const history = useTaskHistory(root, task?.id ?? "");
  const checklist = useChecklistRead(task?.id ?? "", history.data?.pages[0]?.checklist).data?.checklist;
  const surface = useSurface("data-desk-analysis");

  return <AnalysisLiveProvider>
    <DeskWorkspace placement={placement} {...shape} desk={ANALYSIS_DESK}
      words={{ checklist, deliverables, deliverableEntities }}
      paint={({ id, ref }) => {
        if (ref.kind === "analysis") return { body: <div className={deskColumnClass} ref={surface.place} /> };
        if ("place" in ref) return { body: <AnalysisLayerPane key={id} place={ref.place} project={project} /> };
        if (ref.kind === "task") return {
          body: <Reader key={id} mode="embedded" chrome="history" taskTab={ref} />,
        };
        const owner = tabOwner("", ref);
        return isItemTab(ref) && owner ? {
          badge: <DeskTaskId id={owner} />,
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
  </AnalysisLiveProvider>;
}

function AnalysisItemBody({ owner, tab }: { owner: string; tab: TabRef<ItemKind> }) {
  const task = useReaderTask(owner);
  const [source, setSource] = useState(false);
  return <OpenTaskTabBody task={owner} project={task?.projectId ?? ""} activeTab={tab} showSource={source} onShowSource={setSource} />;
}
