import { SettingsFrame } from "@/features/panels/SettingsFrame";
import { useSettingsFaceKind } from "@/features/panels/settings-face";
import { useDialogStore } from "@/state/dialog-store";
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

/** The settings, a project's settings or Create project, where the workbench draws them: its column or its sheet. */
export function SettingsHost() {
  const kind = useSettingsFaceKind();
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
