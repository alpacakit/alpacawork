import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * A soft light going over what a box shows, from left to right, twice each work beat (lib/work-beat.ts). What is there
 * stays as it is; the light is a lit copy of it (`children`; `inert`: not read out, found or selected) seen through
 * a soft-edged window. The window slides over and the copy slides back by as much, so the copy stands still on what it
 * copies and only transforms move: the compositor draws it, with no layout or paint while it goes. The copy is laid out
 * as a line with the box's own padding and gap; the box is positioned. Under reduced motion there is no light.
 * `line`: a whole line that is only glanced at, its box's full height and corners: each going over is one swift slanted
 * sweep, the second once the first is out, and the light itself is just seen where the line has nothing to light. How
 * wide, slanted and bright each light is, and its colours: styles/parts.css.
 * `on`: false while there is nothing to show at work; it dims away rather than stopping halfway.
 */
export function LightOver({ children, line = false, on = true }: { children: ReactNode; line?: boolean; on?: boolean }) {
  const whole = "absolute inset-0 px-[inherit] gap-[inherit]";
  // Words: taller than their box, which may be only as high as their capitals, so what stands over and under them is lit too.
  return <span aria-hidden inert data-passing-light={line ? "line" : "words"} className={cn("pointer-events-none absolute gap-[inherit] px-[inherit]",
    line ? "inset-0 overflow-clip" : "inset-x-0 -inset-y-[0.5em] overflow-x-clip",
    "transition-[opacity,display] transition-discrete duration-(--motion-base) motion-reduce:hidden", on ? "opacity-(--light-strength) starting:opacity-0" : "hidden opacity-0")}>
    <span className={cn(whole, "[background:var(--light-ground)] [mask-image:var(--light-shape)]", line ? "animate-passing-light-line" : "animate-passing-light")}>
      <span className={cn(whole, "flex min-w-0 items-center text-(--light-ink) [&_*]:text-(--light-ink)", line ? "animate-passing-light-words-line" : "animate-passing-light-words")}>{children}</span>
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
