import { settingsSurfaceKind, useDialogStore } from "@/state/dialog-store";

export const useSettingsFaceKind = () => useDialogStore(state => settingsSurfaceKind(state.dialog));
