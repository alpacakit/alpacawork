import { useId, useLayoutEffect } from "react";
import { create } from "zustand";

/** Work that would be lost if the page reloaded before its owner was done with it. */
export const useReloadHolds = create<{ holds: ReadonlySet<string>; hold: (key: string, on: boolean) => void }>((set) => ({
  holds: new Set(),
  hold: (key, on) => set(({ holds }) => {
    if (holds.has(key) === on) return {};
    const next = new Set(holds);
    if (on) next.add(key); else next.delete(key);
    return { holds: next };
  }),
}));

export function useHoldReload(editing: boolean) {
  const key = useId();
  const hold = useReloadHolds((state) => state.hold);
  useLayoutEffect(() => {
    hold(key, editing);
    return () => hold(key, false);
  }, [key, editing, hold]);
}
