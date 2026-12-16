import type * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Label/value rows in two columns: the reader's
 * extracted summary and the diagnostics facts. Children are `<dt>`/`<dd>` pairs.
 * Pass `stackOnNarrow` when long values need the full width on phones: each label
 * sits above its value in small medium type, separated from the next pair below.
 */
export function SummaryGrid({ stackOnNarrow = false, className, ...props }: React.ComponentProps<"dl"> & { stackOnNarrow?: boolean }) {
  return (
    <dl
      className={cn(
        "my-4 grid grid-cols-[--spacing(16)_minmax(0,1fr)] gap-3",
        "[&>dd]:m-0 [&>dt]:text-sm [&>dt]:text-muted",
        stackOnNarrow
          ? "narrow:grid-cols-1 narrow:gap-y-0.5 [&>dt]:narrow:text-xs [&>dt]:narrow:font-medium [&>dd:not(:last-child)]:narrow:mb-2"
          : "narrow:grid-cols-[--spacing(15)_minmax(0,1fr)]",
        className,
      )}
      {...props}
    />
  );
}
