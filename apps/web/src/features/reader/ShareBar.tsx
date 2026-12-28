import { useLayoutEffect, useRef } from "react";
import type { DataAttributes } from "@/lib/data-attributes";
import { cn } from "@/lib/utils";
import { canAnimate, duration, easing, reducedMotion } from "@/lib/motion";

/** What a part of a share bar says: a check's verdict, or the look of a child task. */
export type PartTone = "ok" | "ng" | "unchecked" | "working" | "turn" | "error";
/** A part with no share is not seen. Given all the same, it shrinks away instead of vanishing. */
export type BarPart = { tone: PartTone; share: number };
/** How checks divide: passed, failed, yet to be checked. */
export const checkShares = (counts: Record<"ok" | "ng" | "unchecked", number>): BarPart[] =>
  counts.ok + counts.ng + counts.unchecked > 0 ? (["ok", "ng", "unchecked"] as const).map((tone) => ({ tone, share: counts[tone] })) : [];
/**
 * Where a part is seen, in shares of the bar's width, and where it is laid out. A part with no share is seen nowhere:
 * it stands, with no width, at the end of the part before it, and is laid out over the whole bar.
 */
type Place = { left: number; width: number; laidLeft: number; laidWidth: number };

const drawnAt = ({ left, width }: Pick<Place, "left" | "width">, { laidLeft, laidWidth }: Place, whole: number) =>
  `translateX(${(left - laidLeft) * whole}px) scaleX(${width / laidWidth})`;

/** Where a part is seen now: its place, or where the glide it is still on has brought it. */
function seen(part: HTMLElement, place: Place, whole: number): Pick<Place, "left" | "width"> {
  if (!part.getAnimations().length) return place;
  const { a, e } = new DOMMatrix(getComputedStyle(part).transform);
  return { left: place.laidLeft + e / whole, width: place.laidWidth * a };
}

/**
 * How records divide, as one bar. When the shares change, the parts glide from where they are seen to their new places.
 * Its size and its parts' colours are those of the place it stands in: a style sheet's by `data-part`, or `tones`.
 */
export function ShareBar({ parts, tones, className, ...data }: { parts: readonly BarPart[]; tones?: Partial<Record<PartTone, string>>; className?: string } & DataAttributes) {
  const bar = useRef<HTMLDivElement>(null);
  const places = useRef(new Map<HTMLElement, Place>());
  const shares = parts.map(({ tone, share }) => `${tone}:${share}`).join();
  useLayoutEffect(() => {
    const box = bar.current!, whole = box.clientWidth, was = places.current;
    if (!whole) return;
    const drawn = [...box.children] as HTMLElement[];
    let end = 0;
    places.current = new Map(drawn.map((part) => {
      const laidLeft = part.offsetLeft / whole, laidWidth = part.offsetWidth / whole;
      const place = part.dataset.none ? { left: end, width: 0, laidLeft, laidWidth } : { left: laidLeft, width: laidWidth, laidLeft, laidWidth };
      end = place.left + place.width;
      return [part, place];
    }));
    if (!canAnimate(box) || reducedMotion()) return;
    // Every start is read before any part is set moving again.
    const from = drawn.map((part) => { const place = was.get(part); return place && seen(part, place, whole); });
    drawn.forEach((part, at) => {
      const start = from[at], place = places.current.get(part)!;
      for (const running of part.getAnimations()) running.cancel();
      if (!start || start.width === place.width && (start.left === place.left || !place.width)) return;
      part.animate([{ transform: drawnAt(start, place, whole) }, { transform: drawnAt(place, place, whole) }], { duration: duration("rise"), easing: easing("out") });
    });
  }, [shares]);
  return (
    <div ref={bar} {...data} aria-hidden="true" className={cn("relative flex overflow-hidden rounded-full", className)}>
      {parts.map(({ tone, share }, at) => (
        <i key={`${tone}${at - parts.findIndex((part) => part.tone === tone)}`} data-part={tone} data-none={share === 0 || undefined} style={{ flexGrow: share }}
          className={cn("origin-top-left basis-0 data-none:absolute data-none:inset-0 data-none:[transform:scaleX(0)]", tones?.[tone])} />
      ))}
    </div>
  );
}
