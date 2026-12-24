import { historyLinkFromView, historyLinkView } from "@/features/change-history/tabs";
import { useViewStore, type FaceName, type Navigation } from "@/state/view-store";
import { addressLinkedReaderTab, linkedReaderTab } from "./desk-reader-address";
import { type FaceDeskKind, type TabRef } from "./tab-kinds";

export type ResourceDeskKind = Exclude<FaceDeskKind, "analysis">;
export const isResourceDesk = (key: string | null): key is ResourceDeskKind =>
  key === "automations" || key === "changes";

export const faceDesk = (face: FaceName, task: string | null) => face === "use" ? task : face;

export function resourceDeskTab(navigation: Navigation, key: ResourceDeskKind): TabRef {
  const reader = linkedReaderTab(navigation);
  if (reader) return reader;
  if (navigation.automation) {
    return { kind: "automation-preview", ...navigation.automation };
  }
  return historyLinkFromView(navigation.changes?.view) ?? { kind: key };
}

export function addressResourceDeskTab(key: ResourceDeskKind, ref?: TabRef) {
  const state = useViewStore.getState();
  if (!ref || ref.kind === key) {
    if (state.reader.open || state.automation) state.closeReader();
    if (key === "changes" && state.changes?.view) state.showChanges({ ...state.changes, view: undefined });
    return;
  }
  if (ref.kind === "automation-preview") {
    if (state.automation?.id === ref.id) {
      if (state.automation.pane !== ref.pane) state.setAutomationPane(ref.pane);
    } else {
      state.openAutomation(ref.id, ref.pane);
    }
    return;
  }
  const view = key === "changes" ? historyLinkView(ref) : undefined;
  if (view && state.changes) {
    if (state.reader.open || state.automation) state.closeReader();
    if (state.changes.view !== view) state.showChanges({ ...state.changes, view });
    return;
  }
  addressLinkedReaderTab(ref);
}
