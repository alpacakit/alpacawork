import { Dialog, DialogBody, DialogContent, DialogHeading } from "@/components/ui/dialog";
import {
  defineLazySurface,
  LazyFailureView,
  useLazyFailureCopy,
  type LazyFailureActions,
  type LazyModuleFailure,
} from "@/lib/lazy-surface";
import { useDialogStore } from "@/state/dialog-store";
import { useSettingsFrame } from "./SettingsFrame";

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

const settingsOptions = {
  fallback: <SettingsPending />,
  renderFailure: (failure: LazyModuleFailure, actions: LazyFailureActions) => <SettingsLoadFailure failure={failure} {...actions} />,
};

function SettingsPending() {
  const { Pending } = useSettingsFrame();
  return <Pending />;
}

function SettingsLoadFailure({ failure, retry, reload }: { failure: LazyModuleFailure } & LazyFailureActions) {
  const { Root, Bar, Body } = useSettingsFrame();
  return <Root><Bar /><Body><LazyFailureView size="region" failure={failure} retry={retry} reload={reload} /></Body></Root>;
}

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
