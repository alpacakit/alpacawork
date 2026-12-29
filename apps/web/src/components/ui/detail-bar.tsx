import { useComposedRefs } from "radix-ui/internal";
import type { ReactNode } from "react";
import { panelBar } from "@/lib/panel-bar";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { cn } from "@/lib/utils";
import { BackButton } from "./back-button";

/** The band over a list or over what was opened from it, in line with what scrolls under it. */
export function PaneBar({ children, className }: { children: ReactNode; className?: string }) {
  return <div ref={useComposedRefs<HTMLDivElement>(measureScrollGutter, panelBar)} data-panel-bar="" className={cn("flex-none overflow-hidden border-b border-line py-2 scroll-gutter-ground", className)}>{children}</div>;
}

/** Stands over one thing opened from a list: the way back to the list, and at its end what else the list's head holds. */
export function DetailBar({ back, onBack, children }: {
  back: string; onBack: () => void; children?: ReactNode;
}) {
  return <div data-detail-bar className="flex items-center justify-between gap-2">
    <BackButton label={back} onClick={onBack} data-detail-back className="-ms-1.5" />{children}
  </div>;
}
