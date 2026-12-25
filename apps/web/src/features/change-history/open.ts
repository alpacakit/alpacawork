import type { ChangeHistoryKind } from "@alpacawork/contract";
import { usePhoneTabs } from "@/features/inbox/phone-tabs";
import { navigate } from "@/lib/history";
import { closeChangeHistoryView } from "@/state/history-step";
import { isNarrow, leaveSettingsFace, useViewStore } from "@/state/view-store";
import { changeHistoryHome, changeHistoryPlace, type ChangeHistoryPlace } from "./place";
import { historyLinkFromView } from "./tabs";

/** Where the change history face was last left: returning finds it with its filters intact. */
let left: ChangeHistoryPlace = changeHistoryHome;
useViewStore.subscribe((state) => {
  if (state.changes) left = state.changes;
});

/** Opens the change history face, at `place` or where it was last left. */
export const openChangeHistory = (place: ChangeHistoryPlace = left) => useViewStore.getState().showChanges(place);

/** Opens change history narrowed to one item (check, automation, or policy). */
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
export function openChangeHistoryDetailTab(view: string) {
  const tab = historyLinkFromView(view);
  if (!tab) return;
  if (isNarrow()) usePhoneTabs.getState().show("changes", tab);
  updateChangeHistory({ view });
}

/** Switches back to the timeline tab while keeping detail tabs open for re-visiting. */
export function showChangeHistoryTimeline() {
  const current = useViewStore.getState().changes;
  if (!current?.view) return;
  closeChangeHistoryView();
}
