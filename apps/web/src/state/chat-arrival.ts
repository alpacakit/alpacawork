import { create } from "zustand";
import { duration } from "@/lib/motion";

/** What the conversation last did with a task: created it, then its agent started. */
type Phase = "created" | "running";
/** `placed`: among the work in progress, where its title is carried to. `pending`: placed, not yet seen getting there. */
type Arrival = { id: string; phase: Phase; placed: boolean; stage: "pending" | "shown" | "leaving" | "hidden" };
const useArrival = create<Arrival | null>(() => null);

/** The list and the folded conversation share one clock. Keep following a hidden task until its first start. */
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

/** What the folded conversation says: a notice, gone after its time. */
export const useChatArrival = () => useArrival(state => state?.stage === "hidden" ? null : state);
/** The arrival being followed, its notice over or not. */
export const useTrackedArrival = () => useArrival();
export const trackedArrival = useArrival.getState;
export const clearArrival = () => show(null);

export function announceArrival(id: string, phase: Phase, placed: boolean) {
  const last = trackedArrival(), before = last?.id === id ? last : null;
  if (before?.phase === phase && before.placed === placed) return;
  const seen = !placed || before?.placed && before.stage !== "pending";
  show({ id, phase, placed, stage: seen ? "shown" : "pending" });
}

export function landArrival() {
  const next = trackedArrival();
  if (next?.stage === "pending") show({ ...next, stage: "shown" });
}
