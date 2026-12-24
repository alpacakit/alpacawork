import { create } from "zustand";
import { duration } from "@/lib/motion";

/** What the conversation last did with a task: created it, or got its agent started. */
type Phase = "created" | "running";
type Arrival = { id: string; phase: Phase; stage: "shown" | "leaving" | "hidden" };
const useArrival = create<Arrival | null>(() => null);

/** The list and the folded conversation share one clock. A created task is held past its notice, until it starts. */
let timer: ReturnType<typeof setTimeout> | undefined;
function show(next: Arrival | null) {
  clearTimeout(timer);
  useArrival.setState(next, true);
  if (next?.stage !== "shown") return;
  timer = setTimeout(() => {
    useArrival.setState({ stage: "leaving" });
    timer = setTimeout(() => show(next.phase === "running" ? null : { ...next, stage: "hidden" }), duration("base"));
  }, duration("notice"));
}

/** What the folded conversation says: a notice for its time, whose place what it says next then takes (Swap). */
export const useChatArrival = () => useArrival(state => state?.stage === "shown" ? state : null);
/** The arrival being followed, its notice over or not. */
export const useTrackedArrival = () => useArrival();
export const trackedArrival = useArrival.getState;
export const clearArrival = () => show(null);

export function announceArrival(id: string, phase: Phase) {
  const last = trackedArrival();
  if (last?.id !== id || last.phase !== phase) show({ id, phase, stage: "shown" });
}
