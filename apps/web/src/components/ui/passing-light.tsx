import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * A soft light going over what a box shows, from left to right, twice each work beat (lib/work-beat.ts). What is there
 * stays as it is; the light is a brighter copy of it (`children`; `inert`: not read out, found or selected) seen through
 * a soft-edged window. The window slides over and the copy slides back by as much, so the copy stands still on what it
 * copies and only transforms move: the compositor draws it, with no layout or paint while it goes. The copy is laid out
 * as a line with the box's own padding and gap; the box is positioned. Under reduced motion there is no light.
 * `quick`: for a whole line that is only glanced at, each going over in one swift sweep, the second once the first is out.
 * `on`: false while there is nothing to show at work; it dims away rather than stopping halfway.
 */
export function LightOver({ children, quick = false, on = true }: { children: ReactNode; quick?: boolean; on?: boolean }) {
  const whole = "absolute inset-0 px-[inherit] gap-[inherit]";
  // Taller than the box, which may be only as high as its capitals: what stands over and under them is lit too.
  return <span aria-hidden inert data-passing-light className={cn("pointer-events-none absolute inset-x-0 -inset-y-[0.5em] gap-[inherit] overflow-x-clip px-[inherit]",
    "transition-[opacity,display] transition-discrete duration-(--motion-base) motion-reduce:hidden", on ? "opacity-50 starting:opacity-0" : "hidden opacity-0")}>
    <span className={cn(whole, "[mask-image:linear-gradient(90deg,transparent_25%,black,transparent_75%)]", quick ? "animate-passing-light-quick" : "animate-passing-light")}>
      <span className={cn(whole, "flex min-w-0 items-center text-ink [&_*]:text-ink", quick ? "animate-passing-light-words-quick" : "animate-passing-light-words")}>{children}</span>
    </span>
  </span>;
}

/**
 * Words with the light going over them: what is being done now. As wide as its words at most, so the light goes from
 * their start to their end whatever room is beside them. The copy stands at the window's full size, so it is cut short
 * where the words are.
 */
export function PassingLight({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn("relative flex min-w-0 items-center gap-1.5", className)}>
    {children}
    <LightOver>{children}</LightOver>
  </span>;
}
