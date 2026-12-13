import { useSyncExternalStore } from "react";

/**
 * One shared clock for elapsed times ("43m"). It ticks every 30 seconds while
 * something reads it; the rules and their source times stay in the backend
 * projection, only the difference to now is drawn here.
 */
const listeners = new Set<() => void>();
let now = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!timer) {
    now = Date.now();
    timer = setInterval(() => { now = Date.now(); listeners.forEach((each) => each()); }, 30_000);
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) { clearInterval(timer); timer = undefined; }
  };
}
/** React compares snapshots with Object.is. Return the displayed value itself, such as a string or number. */
export function useClockValue<T extends string | number | boolean | null | undefined>(read: (now: number) => T): T {
  return useSyncExternalStore(subscribe, () => read(now));
}
export const useNow = () => useClockValue(now => now);
/** Today's start: what reads only the day (a timeline's day dividers) is drawn again when the day turns, not at each tick. */
export const useToday = () => useClockValue(now => new Date(now).setHours(0, 0, 0, 0));
