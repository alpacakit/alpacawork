import { Dialog, DialogBody, DialogContent, DialogHeading } from "@/components/ui/dialog";
import {
  defineLazySurface,
  LazyFailureView,
  useLazyFailureCopy,
  type LazyFailureActions,
  type LazyModuleFailure,
} from "@/lib/lazy-surface";
import { useDialogStore } from "@/state/dialog-store";

function DialogLoadFailure({ failure, retry, reload }: { failure: LazyModuleFailure } & LazyFailureActions) {
  const close = useDialogStore((state) => state.close);
  const { message } = useLazyFailureCopy(failure.recovery);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent>
        <DialogHeading title={<span className="sr-only">{message}</span>} />
        <DialogBody>
          <LazyFailureView size="region" failure={failure} retry={retry} reload={reload} />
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
