import { changeListAddress } from "@/features/change-history/place";
import { checkCatalogAddress } from "@/domain/viewer-target";
import { openBeside } from "@/features/inbox/desk-reader-address";
import { navigate } from "@/lib/history";
import { useViewStore } from "@/state/view-store";
import { analysisFace, analysisHome, belowLayer, layerOn, type AnalysisFace, type AnalysisPlace, type CompareFilters, type Span } from "./place";

/** Where the analysis was last left, its layers closed: coming back to it finds it so. */
let left: AnalysisPlace | null = null;
useViewStore.subscribe(state => { if (state.analysis) left = belowLayer(state.analysis, 0); });

/** Opens the analysis face where it was last left (the default span the first time). */
export const openAnalysis = () => useViewStore.getState().showAnalysis(left ?? analysisHome());

/** Moves the face now shown to other days, another tab or other filters, its layers closed. */
export function showFace(change: Partial<AnalysisFace>) {
  const { analysis, showAnalysis } = useViewStore.getState();
  if (analysis) showAnalysis(analysisFace(analysis, change));
}
/** Opens one layer over the face now shown, whatever was open over it. */
export function openLayer(layer: Partial<Pick<AnalysisPlace, "list" | "check" | "drill">>) {
  const { analysis, showAnalysis } = useViewStore.getState();
  if (analysis) showAnalysis({ ...analysisFace(analysis), ...layer });
}
/** Sets some of the comparison's filters (undefined takes one away), the rest as they are. */
export function setFilters(change: CompareFilters, tab?: AnalysisFace["tab"]) {
  const { analysis } = useViewStore.getState();
  if (analysis) showFace({ ...tab && { tab }, filters: { ...analysis.filters, ...change } });
}
/** The same from a detail, which stays open and is counted by them too: written over its step, so Back still closes it. */
const showFaceHere = (change: Partial<AnalysisFace>) => navigate(() => {
  const { analysis, showAnalysis } = useViewStore.getState();
  if (analysis) showAnalysis(layerOn({ ...analysis, ...change }, analysis));
}, { write: "over" });
export const setFiltersHere = (change: CompareFilters) => showFaceHere({ filters: { ...useViewStore.getState().analysis?.filters, ...change } });
export const setSpanHere = (span: Span) => showFaceHere({ span });

/** The group of the change history that alpacawork makes itself (the harness: how the AI is picked, told and checked). */
const HARNESS_GROUP = 1;
/** Opens what changed in the harness on a day, beside the analysis. */
export const openHarnessChanges = (day: string) => openBeside(changeListAddress({ group: HARNESS_GROUP, day }));
/** Opens a check's settings beside the analysis; its changes are read from there. */
export const openCheckSettings = (project: string, check: string) => openBeside(checkCatalogAddress(project, { check }));
