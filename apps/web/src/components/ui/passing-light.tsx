import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Words with a soft light going over them from left to right, twice each work beat (lib/work-beat.ts): what is being
 * done now. The words stay as they are; the light is a brighter copy of them (`inert`: not read out, found or selected)
 * seen through a soft-edged window. The window slides over and the copy slides back by as much, so the copy stands still
 * on the words and only transforms move: the compositor draws it, with no layout or paint while it goes. As wide as its
 * words at most, so the light goes from their start to their end whatever room is beside them. The copy stands at the
 * window's full size, so it is cut short where the words are. Under reduced motion there is no light.
 */
export function PassingLight({ children, className }: { children: ReactNode; className?: string }) {
  const row = "flex min-w-0 items-center gap-1.5";
  return <span className={cn(row, "relative", className)}>
    {children}
    {/* Taller than the words' box, which is only as high as their capitals: what stands over and under it is lit too. */}
    <span aria-hidden inert data-passing-light className="pointer-events-none absolute inset-x-0 -inset-y-[0.5em] overflow-x-clip opacity-50 motion-reduce:hidden">
      <span className="absolute inset-0 animate-passing-light [mask-image:linear-gradient(90deg,transparent_25%,black,transparent_75%)]">
        <span className={cn(row, "absolute inset-0 animate-passing-light-words text-ink [&_*]:text-ink")}>{children}</span>
      </span>
    </span>
  </span>;
}
