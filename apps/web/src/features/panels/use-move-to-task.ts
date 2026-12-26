import { useViewStore } from "@/state/view-store";

export function useMoveToTask() {
  return (id: string) => {
    useViewStore.getState().openTask(id, { reader: true });
  };
}
