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

/** Draws the active opening in the host chosen by the workbench. Inline task inputs draw themselves. */
export function DialogHost({ placement = "dialog" }: { placement?: "face" | "dialog" }) {
  const dialog = useDialogStore(state => state.dialog);
  const kind = settingsSurfaceKind(dialog);
  if (kind) return <SettingsFrame kind={kind} placement={placement}>
    {kind === "settings" ? <SettingsDialog /> : <ProjectDialog />}
  </SettingsFrame>;
  if (dialog?.kind === "run") return <RunFormDialog key={dialog.runId} target={dialog} />;
  if (dialog?.kind === "diagnostics") return <DiagnosticsDialog />;
  return null;
}
