import { captureReadBoundary, sameReadSession } from '@/data/read-model';
import { queryClient } from '@/data/query-client';
import { useDialogStore } from "@/state/dialog-store";

/** The dialog or input open now, else the opening of the settings, on whichever of its tabs. */
const currentOpening = () => { const { dialog, settings } = useDialogStore.getState(); return dialog ?? settings?.request; };

/** Saving affects the opening that initiated it, never a later opening of the same field. */
export function afterSave<T extends unknown[]>(callback: ((...args: T) => void) | undefined): (...args: T) => void {
  const opened = currentOpening();
  const boundary = captureReadBoundary(queryClient);
  return (...args) => { if (sameReadSession(queryClient, boundary) && currentOpening() === opened) callback?.(...args); };
}
