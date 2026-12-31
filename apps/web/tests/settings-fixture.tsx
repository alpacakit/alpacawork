import { ProjectDialog as ProjectPage } from "../src/features/panels/ProjectDialog";
import { SettingsDialog as SettingsPage } from "../src/features/panels/SettingsDialog";
import { SettingsFrame } from "../src/features/panels/SettingsFrame";
import { settingsSurfaceKind, useDialogStore } from "../src/state/dialog-store";

export function SettingsDialog() {
  return <SettingsFrame kind="settings"><SettingsPage /></SettingsFrame>;
}

export function ProjectDialog() {
  const kind = useDialogStore(state => settingsSurfaceKind(state.settings));
  if (kind !== "project" && kind !== "create") return null;
  return <SettingsFrame kind={kind}><ProjectPage /></SettingsFrame>;
}
