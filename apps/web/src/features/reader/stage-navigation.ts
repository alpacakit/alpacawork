import { checklistAddress, deliverableAddress, type DeliverableMode } from "@/domain/viewer-target";
import { NARROW_QUERY, useViewStore } from "@/state/view-store";

export function expandMobileSheetIfNarrow() {
  if (typeof matchMedia === "function" && matchMedia(NARROW_QUERY).matches && !useViewStore.getState().reader.whole) {
    useViewStore.getState().setReaderWhole(true);
  }
}

/** Open a deliverable version inside the active task's center tab (or full-height phone sheet), without modals. */
export function openDeliverableView(
  id: string,
  options?: { version?: number; mode?: DeliverableMode; history?: boolean },
) {
  useViewStore.getState().setView(deliverableAddress(id, options), "task");
  expandMobileSheetIfNarrow();
}

/** Open a checklist item detail inside the active task's center tab (or full-height phone sheet), without modals. */
export function openCheckView(task: string, item: string, seq?: number) {
  useViewStore.getState().setView(checklistAddress(task, item || undefined, seq), "task");
  expandMobileSheetIfNarrow();
}
