import { sameView } from "@/features/automations/place";
import { navigate } from "@/lib/history";
import { readerOn, useViewStore, type Navigation } from "@/state/view-store";
import { besideAddress, besideTab } from "./beside-tab";
import { tabAddress, tabFromView, tabOwner, type TabRef } from "./tab-kinds";

function linkedReaderTab(navigation: Navigation): TabRef | null {
  const owner = readerOn(navigation);
  if (!owner) return null;
  const { pane, view, path, event } = navigation;
  const item = tabFromView(owner, pane, view, path ?? undefined, "analysis");
  return item ?? (navigation.summary
    ? { kind: "task-overview", owner }
    : { kind: "task", owner, event: event ?? undefined });
}

function addressLinkedReaderTab(tab: TabRef) {
  const state = useViewStore.getState();
  const owner = tabOwner(state.selected ?? "", tab);
  if (!owner) return;
  const address = tabAddress(owner, tab);
  const event = tab.kind === "task" ? tab.event ?? null : null;
  const summary = address.summary ?? false;
  if (state.reader.open && state.selected === owner && state.reader.pane === address.pane
    && state.view === address.view && state.event === event && state.filePath?.path === address.path
    && state.reader.summary === summary) return;
  state.openTask(owner, { reader: true, pane: address.pane, event });
  if (summary) state.setReaderSummary(true);
  else {
    if (address.view) state.setView(address.view, address.pane);
    if (address.path !== undefined) state.setFilePath(owner, address.path);
  }
}

/** The tab a face's desk shows over the face's own: a task or what is read of it, an automation, or what belongs to no task. */
export function openedFaceTab(navigation: Navigation): TabRef | null {
  return linkedReaderTab(navigation)
    ?? (navigation.automation ? { kind: "automation-preview", ...navigation.automation } : besideTab(navigation.beside));
}

/** Opens what an address names in a tab beside a face's own content; pressed again, it comes forward where it was covered. */
export const openBeside = (address: string) => navigate(() => useViewStore.getState().showBeside(address), { bound: true, opening: { maximize: false } });

/** Addresses a tab opened over a face. */
export function addressOpenedTab(tab: TabRef) {
  const state = useViewStore.getState();
  const beside = besideAddress(tab);
  if (tab.kind === "automation-preview") {
    const { kind: _, id, ...view } = tab;
    if (state.automation?.id !== id) state.openAutomation(id, view);
    else if (!sameView(state.automation, view)) state.setAutomationView(view);
  } else if (beside) state.showBeside(beside);
  else addressLinkedReaderTab(tab);
}

/** Addresses the face's own tab: nothing stands over it. */
export function closeOpenedTab() {
  const state = useViewStore.getState();
  if (state.reader.open || state.automation) state.closeReader();
  if (state.beside) state.showBeside(null);
}
