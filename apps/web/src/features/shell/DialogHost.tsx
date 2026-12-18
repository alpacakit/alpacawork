import { useTranslation } from "react-i18next";
import { Column } from "@/features/inbox/column";
import { useEscapeLayer } from "@/lib/escape-layer";
import { settingsFaceKind, useDialogStore, type OpenDialog } from "@/state/dialog-store";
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
export function DialogHost({ inFace = false }: { inFace?: boolean }) {
  const dialog = useDialogStore(state => state.dialog);
  const face = inFace ? settingsFaceKind(dialog, false) : null;
  const close = useDialogStore(state => state.close);
  const { t } = useTranslation("panels");
  useEscapeLayer(face !== null, 70, () => close());
  if (!dialog) return null;
  if (face) {
    const label = t(face === "settings" ? "settings.title" : face === "create" ? "project.title" : "project.settingsTitle");
    return <Column label={label} className="flex-1">{drawDialog(dialog, true)}</Column>;
  }
  return drawDialog(dialog, false);
}

function drawDialog(dialog: OpenDialog, inFace: boolean) {
  switch (dialog.kind) {
    case "input":
      return null;
    case "run":
      return <RunFormDialog key={dialog.runId} target={dialog} />;
    case "settings":
      return <SettingsDialog inFace={inFace} />;
    case "diagnostics":
      return <DiagnosticsDialog />;
    case "project":
      return <ProjectDialog inFace={inFace} />;
  }
}
