import type { ChangeHistoryKind } from "@alpacawork/contract";
import { navigate } from "@/lib/history";
import { closeChangeHistoryView } from "@/state/history-step";
import { leaveSettingsFace, useViewStore } from "@/state/view-store";
import { changeHistoryHome, changeHistoryPlace, type ChangeHistoryPlace } from "./place";
import { useChangeHistoryTabs } from "./tabs";

/** Where the change history face was last left: returning finds it with its filters intact. */
let left: ChangeHistoryPlace = changeHistoryHome;
useViewStore.subscribe((state) => {
  if (state.changes) left = state.changes;
});

/** Opens the change history face where it was last left. */
export const openChangeHistory = () => useViewStore.getState().showChanges(left);

/** Opens change history narrowed to one item (check, automation, or project policy). */
export function openItemChangeHistory(options: {
  kind: ChangeHistoryKind;
  target: string;
  project?: string | null;
}) {
  leaveSettingsFace(() =>
    navigate(() => {
      const store = useViewStore.getState();
      if (options.project !== undefined && store.project !== options.project) {
        store.setProject(options.project);
      }
      store.showChanges(changeHistoryPlace({ kind: options.kind, target: options.target }));
    }),
  );
}

/** Updates fields of the active change history place without dropping unrelated filters. */
export function updateChangeHistory(patch: Partial<ChangeHistoryPlace>) {
  const current = useViewStore.getState().changes ?? left;
  useViewStore.getState().showChanges(changeHistoryPlace({ ...current, ...patch }));
}

/** Opens a detail tab inside Change History while preserving the timeline behind it. */
export function openChangeHistoryDetailTab(view: string, title?: string) {
  const tab = useChangeHistoryTabs.getState().ensureTab(view, title);
  if (!tab) return;
  updateChangeHistory({ view: tab.view });
}

/** Switches back to the timeline tab while keeping detail tabs open for re-visiting. */
export function showChangeHistoryTimeline() {
  const current = useViewStore.getState().changes;
  if (!current?.view) return;
  closeChangeHistoryView();
}

/** Closes one detail tab; when closing the active tab, returns to an adjacent tab or the timeline. */
export function closeChangeHistoryDetailTab(view: string) {
  const current = useViewStore.getState().changes;
  const active = current?.view === view;
  const { nextView } = useChangeHistoryTabs.getState().closeTab(view);
  if (!active) return;
  if (nextView) navigate(() => updateChangeHistory({ view: nextView }), { bound: true, write: "over" });
  else closeChangeHistoryView();
}
