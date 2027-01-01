import type * as React from "react";
import { cn } from "@/lib/utils";

/** The name of one value of a thing opened to be read (a change, a check), beside or over that value. */
export const ITEM_LABEL = "text-xs font-medium text-muted";

/**
 * Label/value rows in two columns: the reader's
 * extracted summary and the diagnostics facts. Children are `<dt>`/`<dd>` pairs.
 * Pass `stackOnNarrow` when long labels and values need room: on wide viewports the
 * label column fits its content without mid-word wrapping, and on phones each label
 * sits above its value in small medium type, separated from the next pair below.
 */
export function SummaryGrid({ stackOnNarrow = false, className, ...props }: React.ComponentProps<"dl"> & { stackOnNarrow?: boolean }) {
  return (
    <dl
      className={cn(
        // A name in small type and its value read on one line.
        "my-4 grid items-baseline gap-3",
        "[&>dd]:m-0 [&>dt]:text-sm [&>dt]:text-muted",
        stackOnNarrow
          ? "grid-cols-[minmax(--spacing(24),max-content)_minmax(0,1fr)] gap-x-4 narrow:grid-cols-1 narrow:gap-y-0.5 [&>dt]:narrow:text-xs [&>dt]:narrow:font-medium [&>dd:not(:last-child)]:narrow:mb-2"
          : "grid-cols-[--spacing(16)_minmax(0,1fr)] narrow:grid-cols-[--spacing(15)_minmax(0,1fr)]",
        className,
      )}
      {...props}
    />
  );
}
