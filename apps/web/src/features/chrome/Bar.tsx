import { useLayoutEffect, useRef, type ReactNode } from "react";
import { watchLayerHeight } from "@/lib/scroll-away";
import { useBar } from "@/state/bar";

const BAR_SHOWN =
  "fixed inset-x-0 top-0 z-(--layer-bar) bg-bg pt-(--screen-top) pr-(--screen-right) pl-(--screen-left) transition-transform duration-(--motion-base) ease-(--bar-ease) motion-reduce:transition-none";
const BAR_HIDDEN = `${BAR_SHOWN} -translate-y-full`;

/** The bar laid over the list (`state/bar.ts`): it slides up out of sight while the list is read downwards. */
export function Bar({ children, inert }: { children: ReactNode; inert?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const hidden = useBar((state) => state.hidden);
  useLayoutEffect(() => watchLayerHeight(box.current!, useBar.getState().setHeight), []);
  return <div ref={box} data-bar={hidden ? "hidden" : "shown"} inert={inert || hidden}
    className={hidden ? BAR_HIDDEN : BAR_SHOWN}>{children}</div>;
}

/** The room a list under the bar keeps at its top, as tall as the bar. */
export function BarRoom() {
  return <div aria-hidden="true" className="h-[var(--bar-h,0px)] flex-none" />;
}
