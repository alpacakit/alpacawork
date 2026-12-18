import { useTranslation } from "react-i18next";
import { Dialog, DialogBody, DialogContent, DialogHeading } from "@/components/ui/dialog";
import {
  defineLazySurface,
  LazyFailureView,
  useLazyFailureCopy,
  type LazyFailureActions,
  type LazyModuleFailure,
} from "@/lib/lazy-surface";
import { useDialogStore } from "@/state/dialog-store";
import { SettingsFaceBody, SettingsFaceHeader } from "./SettingsFaceFrame";
import { useSettingsFaceKind } from "./settings-face";

function DialogLoadFailure({ failure, retry, reload }: { failure: LazyModuleFailure } & LazyFailureActions) {
  const close = useDialogStore((state) => state.close);
  const { message } = useLazyFailureCopy(failure.recovery);
  const { t } = useTranslation("panels");
  const face = useSettingsFaceKind();
  const recovery = <LazyFailureView size="region" failure={failure} retry={retry} reload={reload} />;
  if (face) return <>
    <SettingsFaceHeader title={t(face === "settings" ? "settings.title" : face === "create" ? "project.title" : "project.settingsTitle")} />
    <SettingsFaceBody>{recovery}</SettingsFaceBody>
  </>;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent>
        <DialogHeading title={<span className="sr-only">{message}</span>} />
        <DialogBody>
          {recovery}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

const dialogFailure = {
  renderFailure: (failure: LazyModuleFailure, actions: LazyFailureActions) => (
    <DialogLoadFailure failure={failure} retry={actions.retry} reload={actions.reload} />
  ),
};

export const settingsDialogSurface = defineLazySurface(
  () => import("./SettingsDialog"),
  (mod) => mod.SettingsDialog,
  dialogFailure,
);

export const diagnosticsDialogSurface = defineLazySurface(
  () => import("./DiagnosticsDialog"),
  (mod) => mod.DiagnosticsDialog,
  dialogFailure,
);

export const projectDialogSurface = defineLazySurface(
  () => import("./ProjectDialog"),
  (mod) => mod.ProjectDialog,
  dialogFailure,
);

export const runFormDialogSurface = defineLazySurface(
  () => import("@/features/forms/RunFormDialog"),
  (mod) => mod.RunFormDialog,
  dialogFailure,
);
