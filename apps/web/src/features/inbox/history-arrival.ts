import { useEffect } from "react";
import { historyCursor } from "@alpacawork/contract";
import type { useTaskHistory } from "@/data/queries";
import { useInboxStore } from "./state";

/** Whether History holds what its reader has not had in sight: `reading` while it is. */
export function useHistoryArrival(task: string | null, reading: boolean, history: ReturnType<typeof useTaskHistory>) {
  const seen = useInboxStore((state) => task ? state.historySeen[task] : undefined);
  const current = history.data?.pages[0];
  const signature = current && `${current.events.length}:${current.events[0] ? historyCursor(current.events[0]) : ""}:${current.checklist ?? ""}`;
  useEffect(() => {
    if (task && signature !== undefined && (seen === undefined || reading)) useInboxStore.getState().markHistorySeen(task, signature);
  }, [task, seen, signature, reading]);
  return !reading && signature !== undefined && seen !== undefined && signature !== seen;
}
