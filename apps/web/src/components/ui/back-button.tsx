import type * as React from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

/**
 * Back, only where the header's own (HistoryButtons) cannot take the step: over it (a dialog opened from another), or
 * where the step is not in the history (a form in place of its list). The head's buttons' height and corner, a left
 * chevron and the word.
 */
export function BackButton({ label, className, ...props }: Omit<React.ComponentProps<typeof Button>, "children" | "variant"> & {
  label: string;
}) {
  return <Button variant="quiet" aria-label={label} title={label} {...props}
    className={cn("flex-none gap-0.5 pr-3 pl-1.5 text-ink narrow:min-h-11 narrow:pl-0.5", className)}>
    <Icon name="left" className="size-4 flex-none" /><span>{label}</span>
  </Button>;
}
