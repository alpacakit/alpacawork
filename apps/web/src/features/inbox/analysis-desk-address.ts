import { analysisLayer, belowLayer, layerOn, type AnalysisLayer, type AnalysisPlace } from "@/features/analysis/place";
import { useViewStore, type Navigation } from "@/state/view-store";
import { addressOpenedTab, closeOpenedTab, openedFaceTab } from "./desk-reader-address";
import type { TabRef } from "./tab-kinds";

export const ANALYSIS_DESK = "analysis";

const closed: AnalysisLayer = { list: null, card: null };

/** A tab holds what is open in it. The span and filters it is counted by stay with the face (`layerOn`). */
export function analysisLayerTabs(place: AnalysisPlace): TabRef[] {
  return [
    ...(place.list ? [{ kind: "analysis-list", place: { ...closed, list: place.list } } as const] : []),
    ...(place.check ? [{ kind: "analysis-check", place: { ...closed, check: place.check } } as const] : []),
    ...(place.drill ? [{ kind: "analysis-drill", place: { ...closed, check: place.check, drill: place.drill } } as const] : []),
    ...(place.card ? [{ kind: "analysis-card", place: analysisLayer(place) } as const] : []),
  ];
}

export const analysisDeskTab = (navigation: Navigation): TabRef => openedFaceTab(navigation)
  ?? (navigation.analysis && analysisLayerTabs(navigation.analysis).at(-1)) ?? { kind: "analysis" };

export function addressAnalysisTab(tab?: TabRef) {
  const state = useViewStore.getState();
  if (!state.analysis) return;
  if (!tab || tab.kind === "analysis" || "place" in tab) {
    closeOpenedTab();
    const place = tab && "place" in tab ? layerOn(state.analysis, tab.place) : belowLayer(state.analysis, 0);
    state.showAnalysis(place);
    return;
  }
  addressOpenedTab(tab);
}
