import { useLayoutEffect, useRef, type ReactNode } from "react";
import { canAnimate, duration, easing } from "@/lib/motion";

/** A mark that has just taken another's place, at `at`, grows into it. Run once: a row drawn again as it leaves does not replay it. */
export function TurnedMark({ at, children }: { at: number; children: ReactNode }) {
  const mark = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (canAnimate(mark.current)) mark.current.animate([{ transform: "scale(0.6)" }, { transform: "scale(1)" }], { duration: duration("base"), easing: easing("pop") });
  }, [at]);
  return <span ref={mark} className="inline-flex">{children}</span>;
}
