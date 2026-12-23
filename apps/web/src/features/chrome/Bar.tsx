import { useLayoutEffect, useRef, type ReactNode } from "react";
import { watchLayerHeight } from "@/lib/scroll-away";
import { useBar } from "@/state/bar";

/** The fixed phone header sits above the list and the reader. */
export function Bar({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => watchLayerHeight(box.current!, useBar.getState().setHeight), []);
  return <div ref={box} data-bar
    className="pointer-events-none fixed inset-x-0 top-0 z-(--layer-bar) pt-(--screen-top)">
    <div aria-hidden="true" data-bar-safe-area
      className="fixed inset-x-0 top-0 z-1 h-(--screen-top) bg-surface" />
    <div data-bar-inner
      className="pointer-events-auto bg-surface pr-(--screen-right) pl-(--screen-left)">
      {children}
    </div>
  </div>;
}

/** The room a list under the bar keeps at its top, as tall as the bar. */
export function BarRoom() {
  return <div aria-hidden="true" className="h-[var(--bar-h,0px)] flex-none" />;
}
