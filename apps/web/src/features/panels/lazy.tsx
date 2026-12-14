import { Dialog, DialogBody, DialogContent, DialogHeading } from "@/components/ui/dialog";
import { ReadFailure } from "@/components/ui/loadable";
import { problemText } from "@/features/forms/problem-text";
import { defineLazySurface } from "@/lib/lazy-surface";
import { useDialogStore } from "@/state/dialog-store";

function DialogLoadFailure({ error, retry }: { error: unknown; retry: () => void }) {
  const close = useDialogStore((state) => state.close);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent>
        <DialogHeading title={<span className="sr-only">{problemText(error)}</span>} />
        <DialogBody>
          <ReadFailure size="region" error={error} retry={retry} />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

const dialogFailure = {
  renderFailure: (error: unknown, retry: () => void) => <DialogLoadFailure error={error} retry={retry} />,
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
