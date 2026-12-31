import { useSyncExternalStore } from "react";

/** The narrow layout: at most 700px wide. */
export const NARROW_QUERY = "(max-width: 700px)";
export const isNarrow = () => typeof matchMedia === "function" && matchMedia(NARROW_QUERY).matches;
export const subscribeNarrow = (onChange: () => void) => {
  const query = matchMedia(NARROW_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};
/** Whether the screen is at the narrow (one column, touch) width. */
export const useNarrow = () => useSyncExternalStore(subscribeNarrow, isNarrow);
