import { useCallback } from "react";
import { cn } from "@/lib/utils";
import { fadeRowLight } from "./scroll-report";

/**
 * The light that says which row has just changed, on the ground the row takes under the pointer (`className` names that
 * box). A row whose own ground shows (pointed at, pressed, open, or the origin of what is open) keeps to that one, so two grounds never add up.
 */
export function RowLight({ startedAt, ms, className }: { /** When the change was shown, by `pageTime`. */ startedAt: number; ms?: number; className: string }) {
  const light = useCallback((layer: HTMLSpanElement | null) => {
    if (layer) fadeRowLight(layer, startedAt, ms);
  }, [startedAt, ms]);
  return <span ref={light} data-row-light aria-hidden="true" className={cn("opacity-0 [:is(:hover,:active,[aria-current=true],[data-origin])>&]:invisible", className)} />;
}
