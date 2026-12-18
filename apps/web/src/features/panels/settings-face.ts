import { settingsFaceKind, useDialogStore, type ProjectDialogTarget } from "@/state/dialog-store";
import { useNarrow } from "@/state/view-store";

export function useSettingsFaceKind() {
  const narrow = useNarrow();
  return useDialogStore(state => settingsFaceKind(state.dialog, narrow));
}

/** The picker and the input both refer to the same project, including before the list first arrives. */
export function projectSettingsTarget(opening: ProjectDialogTarget, projects: readonly { id: string }[]) {
  return opening.project ?? opening.choice ?? projects[0]?.id ?? null;
}
