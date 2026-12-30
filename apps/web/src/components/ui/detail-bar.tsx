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
export function DetailBar({ back, narrowNote, onBack, children }: {
  back: string;
  /** On a phone, over the way back: which of its things is open, where the bar has no room for it beside. */
  narrowNote?: string;
  onBack: () => void; children?: ReactNode;
}) {
  return <div data-detail-bar className="flex min-w-0 items-center justify-between gap-2">
    <BackButton label={back} note={narrowNote} onClick={onBack} data-detail-back className="-ms-1.5 min-w-0 shrink [&>span]:truncate" />{children}
  </div>;
}
