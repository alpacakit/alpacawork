import { useViewStore } from "@/state/view-store";
import { changeHistoryHome, changeHistoryPlace, type ChangeHistoryPlace } from "./place";

/** Where the change history face was last left: returning finds it with its filters intact. */
let left: ChangeHistoryPlace = changeHistoryHome;
useViewStore.subscribe((state) => {
  if (state.changes && !state.changes.settings) left = state.changes;
});

/** Opens the change history face, at `place` or where it was last left. */
export const openChangeHistory = (place: ChangeHistoryPlace = left) => useViewStore.getState().showChanges(place);

/** Updates fields of the active change history place without dropping unrelated filters. */
export function updateChangeHistory(patch: Partial<ChangeHistoryPlace>) {
  const current = useViewStore.getState().changes ?? left;
  useViewStore.getState().filterChanges(changeHistoryPlace({ ...current, ...patch }));
}
