import type { ComponentProps } from "react";
import { Button, HEAD_MARK } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { useScrollEdgeDivider } from "@/lib/scroll-edge";
import { cn } from "@/lib/utils";

/**
 * A related list has no separate header: its first row stays above scrolling rows with × beside it.
 * Must be rendered inside a `ScrollEdgeBox`, which drives its top scroll divider via `data-scrolled`.
 */
export function PanelFirstRow({ children, closeLabel, onClose, className, ...props }: ComponentProps<"div"> & {
  closeLabel: string; onClose: () => void;
}) {
  const divider = useScrollEdgeDivider();
  return <div {...props} className={cn("sticky top-0 z-3 flex items-center gap-1 bg-raised pt-1.5", divider, className)}>
    <div className="min-w-0 flex-1">{children}</div>
    <Button variant="ghost" size="icon" aria-label={closeLabel} title={closeLabel} onClick={onClose}
      className={cn(HEAD_MARK, "touch-none text-muted")}><Icon name="close" /></Button>
  </div>;
}
