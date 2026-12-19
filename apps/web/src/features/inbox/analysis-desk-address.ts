import { analysisHome, belowLayer, type AnalysisPlace } from "@/features/analysis/place";
import { useViewStore } from "@/state/view-store";
import { addressLinkedReaderTab } from "./desk-reader-address";
import type { TabRef } from "./tab-kinds";

export const ANALYSIS_DESK = "analysis";

export function analysisLayerTabs(place: AnalysisPlace): TabRef[] {
  const home = analysisHome(place.span);
  return [
    ...(place.list ? [{ kind: "analysis-list", place: { ...home, list: place.list } } as const] : []),
    ...(place.check ? [{ kind: "analysis-check", place: { ...home, check: place.check } } as const] : []),
    ...(place.drill ? [{ kind: "analysis-drill", place: { ...home, check: place.check, drill: place.drill } } as const] : []),
    ...(place.card ? [{ kind: "analysis-card", place } as const] : []),
  ];
}

export function addressAnalysisTab(tab?: TabRef) {
  const state = useViewStore.getState();
  if (!state.analysis) return;
  if (!tab || tab.kind === "analysis" || "place" in tab) {
    if (state.reader.open) state.closeReader();
    const place = tab && "place" in tab ? tab.place : belowLayer(state.analysis, 0);
    state.showAnalysis(place);
    return;
  }
  addressLinkedReaderTab(tab);
}
