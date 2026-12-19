import { analysisHome, belowLayer, type AnalysisPlace } from "@/features/analysis/place";
import { readerOn, useViewStore, type Navigation } from "@/state/view-store";
import { tabAddress, tabFromView, tabOwner, type TabRef } from "./tab-kinds";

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

export function analysisReaderTab(navigation: Navigation): TabRef | null {
  const owner = readerOn(navigation);
  if (!owner) return null;
  const { pane, view, path, event } = navigation;
  const item = tabFromView(owner, "task", view, undefined, "analysis");
  return item ?? { kind: "task", owner, event: event ?? undefined, pane, path: path ?? undefined };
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
  const owner = tabOwner(state.selected ?? "", tab);
  if (!owner) return;
  const address = tabAddress(owner, tab);
  const event = tab.kind === "task" ? tab.event ?? null : null;
  if (state.reader.open && state.selected === owner && state.reader.pane === address.pane
    && state.view === address.view && state.event === event && state.filePath?.path === address.path) return;
  state.openTask(owner, { reader: true, pane: address.pane, event });
  if (address.view) state.setView(address.view, address.pane);
  if (address.path !== undefined) state.setFilePath(owner, address.path);
}
