import { useLayoutEffect, useRef } from "react";
import type { DataAttributes } from "@/lib/data-attributes";
import { cn } from "@/lib/utils";
import { canAnimate, glide, glideFrames, type Moving, reducedMotion } from "@/lib/motion";

/** What a part of a share bar says: a check's verdict, or the look of a child task. */
export type PartTone = "ok" | "ng" | "unchecked" | "checking" | "working" | "turn" | "error";
/** A part with no share is not seen. Given all the same, it shrinks away instead of vanishing. */
export type BarPart = { tone: PartTone; share: number };
/** How checks divide: passed, failed, being checked now, yet to be checked. */
export const checkShares = (counts: Record<"ok" | "ng" | "checking" | "unchecked", number>): BarPart[] =>
  counts.ok + counts.ng + counts.checking + counts.unchecked > 0
    ? (["ok", "ng", "checking", "unchecked"] as const).map((tone) => ({ tone, share: counts[tone] })) : [];
/** Where a part stands, in shares of the bar's width. One with no share has no width, at the end of the part before it. */
type Place = { left: number; width: number };
type Glide = { animation: Animation; left: Moving; width: Moving };

const still = (at: number): Moving => ({ at, speed: 0 });
/** Where a part is seen now, and how fast it goes: at rest in its place, or on the glide that brings it there. */
function seen({ place, glide: by }: { place: Place; glide?: Glide }) {
  if (by?.animation.playState !== "running") return { left: still(place.left), width: still(place.width) };
  const ms = Number(by.animation.currentTime ?? 0);
  return { left: glide(by.left, place.left, ms), width: glide(by.width, place.width, ms) };
}
const rests = ({ at, speed }: Moving, to: number) => !speed && Math.abs(at - to) < 0.001;

/**
 * How records divide, as one bar. When the shares change, the parts glide from where they are seen to their new places,
 * those already gliding without losing their speed.
 * Its size and its parts' colours are those of the place it stands in: a style sheet's by `data-part`, or `tones`.
 */
export function ShareBar({ parts, tones, className, ...data }: { parts: readonly BarPart[]; tones?: Partial<Record<PartTone, string>>; className?: string } & DataAttributes) {
  const bar = useRef<HTMLDivElement>(null);
  const stands = useRef(new Map<Element, { place: Place; glide?: Glide }>());
  const shares = parts.map(({ tone, share }) => `${tone}:${share}`).join();
  useLayoutEffect(() => {
    const box = bar.current!, whole = box.getBoundingClientRect();
    if (!whole.width) return;
    const drawn = [...box.children] as HTMLElement[];
    // Every part is read where it is before any is laid out anew.
    const from = drawn.map((part) => { const was = stands.current.get(part); return was && seen(was); });
    for (const { glide } of stands.current.values()) glide?.animation.cancel();
    let end = 0;
    const places = drawn.map((part): Place => {
      const { left, width } = part.getBoundingClientRect();
      const place = part.dataset.none ? { left: end, width: 0 } : { left: (left - whole.left) / whole.width, width: width / whole.width };
      end = place.left + place.width;
      return place;
    });
    const moves = canAnimate(box) && !reducedMotion(), underWay = from.some((part) => part && (part.left.speed || part.width.speed));
    stands.current = new Map(drawn.map((part, at) => {
      const start = from[at], place = places[at]!;
      if (!moves || !start || rests(start.width, place.width) && rests(start.left, place.left)) return [part, { place }];
      // A part with no share is laid out over the whole bar (`data-none`), any other in its place.
      const laid = part.dataset.none ? { left: 0, width: 1 } : place;
      const { time, frames } = glideFrames((ms) => {
        const left = glide(start.left, place.left, ms).at, width = Math.max(0, glide(start.width, place.width, ms).at);
        return { transform: `translateX(${(left - laid.left) / laid.width * 100}%) scaleX(${width / laid.width})` };
      });
      const animation = part.animate(frames, time);
      // Parts under way go on from the moment they were read at, however long this frame takes, and the others with them.
      if (underWay) animation.startTime = document.timeline.currentTime;
      return [part, { place, glide: { animation, ...start } }];
    }));
  }, [shares]);
  // The parts' outline is not seen: with it, a moving part's edge is drawn between two pixels instead of jumping from one to the next.
  return (
    <div ref={bar} {...data} aria-hidden="true" className={cn("relative flex overflow-hidden rounded-full", className)}>
      {parts.map(({ tone, share }, at) => (
        <i key={`${tone}${at - parts.findIndex((part) => part.tone === tone)}`} data-part={tone} data-none={share === 0 || undefined} style={{ flexGrow: share }}
          className={cn("origin-top-left basis-0 outline outline-transparent data-none:absolute data-none:inset-0 data-none:[transform:scaleX(0)]", tones?.[tone])} />
      ))}
    </div>
  );
}
