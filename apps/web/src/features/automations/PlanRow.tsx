import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The ground of what stands on the calendar and the lifecycle: filled where it ran, an outline where it is ahead, a broken one where it is only ahead once turned on. */
export type PlanGround = "ran" | "ahead" | "off" | "working" | "failed";
const GROUND: Record<PlanGround, string> = { ran: "bg-well", ahead: "border-line", off: "border-dashed border-line", working: "bg-working-wash", failed: "bg-error-wash" };
// A pointer lays the same veil over every ground, so that each one answers it.
const VEIL = "hover:bg-[linear-gradient(var(--hover),var(--hover))] active:bg-[linear-gradient(var(--press),var(--press))]";
/** The box of one entry, `open` while what it opens is on screen. */
export const planBox = (ground: PlanGround, open: boolean) =>
  cn("min-w-0 cursor-pointer rounded-control border border-transparent text-start text-ink", GROUND[ground], VEIL, open && "border-transparent bg-tint");
/** What is written in it, in the grey of what is off (`[data-off]`, tokens.css); the one that is open keeps its ink. */
export const planOff = (ground: PlanGround, open: boolean) => ({ "data-off": ground === "off" && !open || undefined });

/** One entry in a line of its own: its mark, its name and what ends its line, and a second line where it has more to say. */
export function PlanRow({ ground, open, mark, name, quiet, wraps, end, second, onOpen, ...data }: {
  ground: PlanGround; open: boolean; mark?: ReactNode; name: string; /** Read quieter than the others: it has not run yet. */ quiet?: boolean;
  /** A long name goes on to further lines instead of being cut. */ wraps?: boolean;
  end?: ReactNode; second?: ReactNode; onOpen: () => void;
} & { [key: `data-${string}`]: string }) {
  return <button type="button" {...data} {...planOff(ground, open)} aria-current={open ? "true" : undefined} onClick={onOpen}
    className={cn(planBox(ground, open), "grid w-full gap-x-2 px-2 py-1.5", mark ? "grid-cols-[1rem_minmax(0,1fr)_auto]" : "grid-cols-[minmax(0,1fr)_auto]")}>
    {mark}
    <span dir="auto" title={name} className={cn("text-sm", wraps ? "wrap-anywhere" : "truncate", quiet && "text-muted")}>{name}</span>
    <span className="flex h-5 items-center gap-2 text-xs text-muted tabular-nums">{end}</span>
    {second && <span className={cn("col-end-[-1] flex min-w-0 gap-2 text-xs text-muted tabular-nums", mark ? "col-start-2" : "col-start-1")}>{second}</span>}
  </button>;
}
