import { readerOn, useViewStore, type Navigation } from "@/state/view-store";
import { tabAddress, tabFromView, tabOwner, type TabRef } from "./tab-kinds";

export function linkedReaderTab(navigation: Navigation): TabRef | null {
  const owner = readerOn(navigation);
  if (!owner) return null;
  const { pane, view, path, event } = navigation;
  const item = tabFromView(owner, pane, view, path ?? undefined, "analysis");
  return item ?? (navigation.summary
    ? { kind: "task-overview", owner }
    : { kind: "task", owner, event: event ?? undefined });
}

export function addressLinkedReaderTab(tab: TabRef) {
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
