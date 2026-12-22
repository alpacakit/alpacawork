import { settingsFaceKind, useDialogStore } from "@/state/dialog-store";
import { useNarrow } from "@/state/view-store";

export function useSettingsFaceKind() {
  const narrow = useNarrow();
  return useDialogStore(state => settingsFaceKind(state.dialog, narrow));
}
