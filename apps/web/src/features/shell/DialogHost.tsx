import { SettingsFrame } from "@/features/panels/SettingsFrame";
import { settingsSurfaceKind, useDialogStore } from "@/state/dialog-store";
import {
  diagnosticsDialogSurface,
  projectDialogSurface,
  runFormDialogSurface,
  settingsDialogSurface,
} from "@/features/panels/lazy";

const RunFormDialog = runFormDialogSurface.Surface;
const SettingsDialog = settingsDialogSurface.Surface;
const DiagnosticsDialog = diagnosticsDialogSurface.Surface;
const ProjectDialog = projectDialogSurface.Surface;

/** The settings, a project's settings or Create project, where the workbench draws them: a tab of its desk or its sheet. They stay while something else is in front. */
export function SettingsHost() {
  const kind = useDialogStore(state => settingsSurfaceKind(state.settings));
  return kind && <SettingsFrame kind={kind}>
    {kind === "settings" ? <SettingsDialog /> : <ProjectDialog />}
  </SettingsFrame>;
}

/** The open modal dialog. Inline task inputs draw themselves. */
export function DialogHost() {
  const dialog = useDialogStore(state => state.dialog);
  if (dialog?.kind === "run") return <RunFormDialog key={dialog.runId} target={dialog} />;
  if (dialog?.kind === "diagnostics") return <DiagnosticsDialog />;
  return null;
}
