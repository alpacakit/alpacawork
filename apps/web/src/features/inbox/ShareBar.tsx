import { useLayoutEffect, useRef } from "react";
import { canAnimate, duration, easing, reducedMotion } from "@/lib/motion";

/** What a part of a share bar says: a check's verdict, or the look of a child task. */
export type PartTone = "ok" | "ng" | "unchecked" | "working" | "turn" | "error";
/** A part with no share is not seen. Given all the same, it shrinks away instead of vanishing. */
export type BarPart = { tone: PartTone; share: number };
/** Where a part stands, in shares of the bar's width. A part with no share is laid out (`drawn`) but not seen (`width`). */
type Place = { left: number; width: number; drawn: number };

/** Where a part is seen now: its place, moved by the glide it is still on. */
function seen(part: HTMLElement, { left, width, drawn }: Place, whole: number) {
  if (!part.getAnimations().length) return { left, width };
  const { a, e } = new DOMMatrix(getComputedStyle(part).transform);
  return { left: left + e / whole, width: drawn * a };
}

/** How records divide, as one bar. When the shares change, the parts glide from where they are seen to their new places. */
export function ShareBar({ parts }: { parts: readonly BarPart[] }) {
  const bar = useRef<HTMLDivElement>(null);
  const places = useRef(new Map<HTMLElement, Place>());
  const shares = parts.map(({ tone, share }) => `${tone}:${share}`).join();
  useLayoutEffect(() => {
    const box = bar.current!, whole = box.clientWidth, was = places.current;
    if (!whole) return;
    const drawn = [...box.children] as HTMLElement[];
    places.current = new Map(drawn.map((part) => {
      const width = part.offsetWidth / whole;
      return [part, { left: part.offsetLeft / whole, width: part.dataset.none ? 0 : width, drawn: width }];
    }));
    if (!canAnimate(box) || reducedMotion()) return;
    // Every start is read before any part is set moving again.
    const from = drawn.map((part) => { const place = was.get(part); return place && seen(part, place, whole); });
    drawn.forEach((part, at) => {
      const start = from[at], end = places.current.get(part)!;
      for (const running of part.getAnimations()) running.cancel();
      if (!start || start.left === end.left && start.width === end.width) return;
      part.animate([
        { transform: `translateX(${(start.left - end.left) * whole}px) scaleX(${start.width / end.drawn})` },
        { transform: `translateX(0px) scaleX(${end.width / end.drawn})` },
      ], { duration: duration("rise"), easing: easing("out") });
    });
  }, [shares]);
  return (
    <div ref={bar} data-widget-share aria-hidden="true">
      {parts.map(({ tone, share }, at) => (
        <i key={`${tone}${at - parts.findIndex((part) => part.tone === tone)}`} data-part={tone} data-none={share === 0 || undefined} style={{ flexGrow: share }} />
      ))}
    </div>
  );
}
