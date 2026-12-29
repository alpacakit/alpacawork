import type { ReactNode } from "react";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { cn } from "@/lib/utils";

/** The band over a list or over what was opened from it, in line with what scrolls under it. */
export function PaneBar({ children, className }: { children: ReactNode; className?: string }) {
  return <div ref={measureScrollGutter} data-panel-bar="" className={cn("flex-none overflow-hidden border-b border-line py-2 scroll-gutter-ground", className)}>{children}</div>;
}
