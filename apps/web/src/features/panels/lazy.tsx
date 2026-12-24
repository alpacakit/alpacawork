import { Dialog, DialogBody, DialogContent, DialogHeading } from "@/components/ui/dialog";
import { PendingRegion } from "@/components/ui/loadable";
import {
  defineLazySurface,
  LazyFailureView,
  useLazyFailureCopy,
  type LazyFailureActions,
  type LazyModuleFailure,
} from "@/lib/lazy-surface";
import { useDialogStore } from "@/state/dialog-store";
import { SettingsBar, SettingsBody } from "./SettingsFrame";

function DialogLoadFailure({ failure, retry, reload }: { failure: LazyModuleFailure } & LazyFailureActions) {
  const close = useDialogStore((state) => state.close);
  const { message } = useLazyFailureCopy(failure.recovery);
  const recovery = <LazyFailureView size="region" failure={failure} retry={retry} reload={reload} />;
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

/** The face is on screen before its page's code: it is named and can be closed from its first frame. */
const settingsOptions = {
  fallback: <><SettingsBar /><SettingsBody><PendingRegion pending shape="settingRows" /></SettingsBody></>,
  renderFailure: (failure: LazyModuleFailure, actions: LazyFailureActions) =>
    <><SettingsBar /><SettingsBody><LazyFailureView size="region" failure={failure} {...actions} /></SettingsBody></>,
};

export const settingsDialogSurface = defineLazySurface(
  () => import("./SettingsDialog"),
  (mod) => mod.SettingsDialog,
  settingsOptions,
);

export const diagnosticsDialogSurface = defineLazySurface(
  () => import("./DiagnosticsDialog"),
  (mod) => mod.DiagnosticsDialog,
  dialogFailure,
);

export const projectDialogSurface = defineLazySurface(
  () => import("./ProjectDialog"),
  (mod) => mod.ProjectDialog,
  settingsOptions,
);

export const runFormDialogSurface = defineLazySurface(
  () => import("@/features/forms/RunFormDialog"),
  (mod) => mod.RunFormDialog,
  dialogFailure,
);
