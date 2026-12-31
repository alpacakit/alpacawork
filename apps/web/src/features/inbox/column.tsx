import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A column's frame: the same window surface the reader is drawn on. */
export function Column({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return <section aria-label={label}
    className={cn("flex min-h-0 min-w-0 flex-col overflow-hidden rounded-surface border-hairline border-lit-line surface-sheet", className)}>
    {children}
  </section>;
}

/** A column's place in the workbench. It paints nothing: each pane that stands in it has its own frame (workbench.css). */
export function ColumnSlot({ className, ...props }: ComponentProps<"div">) {
  return <div data-inbox-col {...props} className={cn("flex min-h-0 min-w-0 flex-col", className)} />;
}
