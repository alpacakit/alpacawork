import { useComposedRefs } from "radix-ui/internal";
import type { ReactNode } from "react";
import { panelBar } from "@/lib/panel-bar";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { cn } from "@/lib/utils";

/** The room over a face's head (its switches and what narrows it). Each view holds its own inside what scrolls, so that a heading which stands still keeps it. */
export const FACE_TOP = "pt-3 narrow:pt-2";

/** The band over a list or over what was opened from it, in line with what scrolls under it. */
export function PaneBar({ children, className }: { children: ReactNode; className?: string }) {
  return <div ref={useComposedRefs<HTMLDivElement>(measureScrollGutter, panelBar)} data-panel-bar="" className={cn("flex-none overflow-hidden border-b border-line py-2 scroll-gutter-ground", className)}>{children}</div>;
}
