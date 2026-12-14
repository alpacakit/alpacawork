import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Lightweight backdrop scrim for non-modal menu surfaces (bottom sheets, navigation drawers).
 * Covers the viewport so an outside press dismisses the surface without activating elements behind it,
 * and stops wheel and touch scrolling over the backdrop without locking `document.body` or toggling `aria-hidden`
 * across the rest of the page.
 */
export function SurfaceScrim({ slot, className }: { slot: string; className?: string }) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const node = ref.current;
    if (!node) return;
    // Wheel listeners must be non-passive to stop scroll chaining over a non-scrollable fixed scrim.
    const stopWheel = (event: WheelEvent) => { event.preventDefault(); };
    node.addEventListener("wheel", stopWheel, { passive: false });
    return () => { node.removeEventListener("wheel", stopWheel); };
  }, []);
  return (
    <div
      ref={ref}
      data-slot={slot}
      aria-hidden="true"
      className={cn("fixed inset-0 z-(--layer-dialog) animate-fade touch-none overscroll-contain", className)}
    />
  );
}
