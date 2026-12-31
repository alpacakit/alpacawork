import { navigate } from "@/lib/history";
import { openSettingsAddress } from "@/state/dialog-store";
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

/** The opened change closed, its place given back to the list, in the face or in the tab it stands in (`update`). */
export const closeChange = (update: (patch: Partial<ChangeHistoryPlace>) => void) =>
  navigate(() => update({ seq: undefined }), { write: { closes: "chSeq" } });

/** The change history chosen again where it is shown: its list, brought forward. Over it, the settings leave first. */
export const returnToChangeList = () => openSettingsAddress() || !useViewStore.getState().changes?.seq
  ? openChangeHistory()
  : closeChange((patch) => openChangeHistory(changeHistoryPlace({ ...left, ...patch })));
