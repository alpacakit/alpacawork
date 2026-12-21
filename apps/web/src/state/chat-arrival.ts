import { create } from "zustand";
import { duration } from "@/lib/motion";

type Phase = "created" | "waiting" | "running";
type Arrival = { id: string; phase: Phase; stage: "pending" | "shown" | "leaving" | "hidden" };
const useArrival = create<Arrival | null>(() => null);

/** The list and the folded conversation share one clock. Keep following a hidden task until its first start. */
let timer: ReturnType<typeof setTimeout> | undefined;
function show(next: Arrival | null) {
  clearTimeout(timer);
  useArrival.setState(next, true);
  if (!next || next.stage !== "shown") return;
  timer = setTimeout(() => {
    useArrival.setState({ stage: "leaving" });
    timer = setTimeout(() => {
      show(next.phase === "running" ? null : { ...next, stage: "hidden" });
    }, duration("base"));
  }, duration(next.phase === "running" ? "arrival-start" : "arrival-wait"));
}

export const useChatArrival = () => useArrival(state => state?.stage === "hidden" ? null : state);
export const trackedArrival = useArrival.getState;
export const clearArrival = () => show(null);

export function announceArrival(id: string, phase: Phase) {
  const previous = trackedArrival();
  const same = previous?.id === id;
  if (same && previous.phase === phase) return;
  const pending = phase !== "created" && (!same || previous.phase === "created" || previous.stage === "pending");
  show({ id, phase, stage: pending ? "pending" : "shown" });
}

export function landArrival() {
  const next = trackedArrival();
  if (next?.stage === "pending") show({ ...next, stage: "shown" });
}
