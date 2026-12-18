import type { ReactNode } from "react";
import type { LimitTone } from "@/domain/limits";
import { cn } from "@/lib/utils";

/* Hallmark · component: usage ring · genre: modern-minimal · theme: the app's own tokens (working, warn, error, line) */

/** How full a ring, a bar or a figure reads: from 80% near (the warning colour), spent at 100% (domain/limits). */
export const TONE_TEXT: Record<LimitTone, string> = { normal: "", near: "text-warn", spent: "text-error" };
export const TONE_FILL: Record<LimitTone, string> = { normal: "bg-working", near: "bg-warn", spent: "bg-error" };
const TONE_STROKE: Record<LimitTone, string> = { normal: "stroke-working", near: "stroke-warn", spent: "stroke-error" };
export const percentText = (value: number) => `${Math.round(value)}%`;

/** The ring alone, and the thinner, larger one drawn round something (`round`); `gap`: between the four arcs of no limit. */
const ALONE = { box: 16, r: 6, width: 2.5, gap: 3 };
const ROUND = { box: 24, r: 11, width: 2, gap: 4.5 };
/**
 * A ring filled as far as something is used: the plan limits' and a conversation's context. Empty at 0 and while the
 * figure is unknown; drawn in four arcs (not a spinner's ticks) when there is no limit to measure against (an agent that
 * names no window). `round`: what it is drawn round (the mark of the AI whose usage it is).
 */
export function UsageRing({ percent, tone, open = false, round, faded = false, className }: { percent: number; tone: LimitTone; open?: boolean; round?: ReactNode; faded?: boolean; className?: string }) {
  const { box, r, width, gap } = round ? ROUND : ALONE, at = box / 2, length = 2 * Math.PI * r;
  const ring = <svg aria-hidden viewBox={`0 0 ${box} ${box}`} className={cn(round ? "absolute inset-0 -rotate-90" : cn("size-4 flex-none -rotate-90", className), faded && "opacity-50")}>
    <circle cx={at} cy={at} r={r} fill="none" strokeWidth={width} className="stroke-line" strokeDasharray={open ? `${length / 4 - gap} ${gap}` : undefined} />
    {percent > 0 && <circle cx={at} cy={at} r={r} fill="none" strokeWidth={width} strokeLinecap="round" className={TONE_STROKE[tone]}
      strokeDasharray={`${length * Math.min(100, percent) / 100} ${length}`} />}
  </svg>;
  return round ? <span data-usage-ring={tone} className={cn("relative grid size-6 flex-none place-items-center", className)}>{ring}{round}</span> : ring;
}
