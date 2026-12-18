import { useLayoutEffect, useRef, type ReactNode } from "react";
import { watchLayerHeight } from "@/lib/scroll-away";
import { useBar } from "@/state/bar";

/** The fixed phone header sits above the list and the reader. */
export function Bar({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => watchLayerHeight(box.current!, useBar.getState().setHeight), []);
  return <div ref={box} data-bar
    className="fixed inset-x-0 top-0 z-(--layer-bar) bg-bg pt-(--screen-top) pr-(--screen-right) pl-(--screen-left)">
    {children}
  </div>;
}

/** The room a list under the bar keeps at its top, as tall as the bar. */
export function BarRoom() {
  return <div aria-hidden="true" className="h-[var(--bar-h,0px)] flex-none" />;
}
