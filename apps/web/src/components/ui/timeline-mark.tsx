import { cn } from "@/lib/utils";
import { Icon, type IconName } from "./icon";
import { TONE, type Tone } from "./tone";

export type MarkKind = "request" | "report" | "approve" | "error" | "wait" | "estimate" | "start" | "held" | "said";
/** Whose turn it is after an event: an agent's (working), yours (turn), nobody's because it stopped (error), finished (done), or unchanged (quiet). */
export type MarkTone = Tone;

const ICON: Record<MarkKind, IconName> = {
  request: "request", report: "report", approve: "done", error: "error",
  wait: "waiting", held: "held", estimate: "doing", start: "run", said: "dot",
};
/**
 * What stands on a timeline's rail (a mark, the dot of a write being sent, the line of the row in view) is centred on
 * the rail, whatever its own width: a timeline says where its rail runs once (ReportFeed, CoordinatorThread), as `--rail`,
 * an x in the row on a whole pixel. A rail whose centre falls between pixels (a 1px line) gives the rest as
 * `--rail-nudge`: the box is laid out on the whole pixel and the half pixel is in its translate, since a browser rounds a
 * laid-out half pixel when it paints, either way.
 */
export const ON_RAIL = "absolute left-(--rail) translate-x-[calc(var(--rail-nudge,0px)-50%)]";
/** A mark standing on the rail on a disc of the rail's ground, so the rail stops at it. */
export const ON_DISC = "rounded-full bg-surface ring-2 ring-surface";
/**
 * A mark in an HTML row (History's rail): a 14px icon on a plate of the surface's colour 2px taller above and below, so
 * the rail stops short of it. The plate is no wider than the icon: a timeline's mark column is 8px to each side of the
 * rail, and past it stands what the row is (a record's frame), which a rim all round would bite into.
 * A `live` mark stands for work going on now and pulses as the screen's other marks of work at work do (the
 * coordinator's dot, `animate-pulse`); the outer span holds the still disc and placement while the inner `<svg>`
 * root pulses, so the opacity animation stays on the compositor instead of animating SVG child shapes on the main thread.
 */
export function TimelineMark({ kind, tone, live, className }: { kind: MarkKind; tone: MarkTone; live?: boolean; className?: string }) {
  return <span data-timeline-mark data-live-mark={live || undefined}
    className={cn("inline-flex h-4.5 w-3.5 flex-none items-center justify-center rounded-full bg-surface", TONE[tone], className)}>
    <Icon name={ICON[kind]} className={cn("size-3.5", live && "motion-safe:animate-pulse")} />
  </span>;
}
