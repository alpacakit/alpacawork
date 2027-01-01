import type * as React from "react";
import { Slot } from "radix-ui";
import { cn } from "@/lib/utils";

/** Code a screen hands over among its own words (a command, what was printed or sent): a sunk box with no frame. */
export const CODE_BOX = "rounded-control bg-well px-3 py-2 text-xs";

/**
 * Preformatted text in a framed block (plain `pre` and code blocks
 * share it): source, replies, YAML, code. `asChild` puts the frame
 * on another element, as the reader's Markdown does for the `<div>` that holds
 * a code block's copy button and its own `<pre>`.
 */
export function Pre({
  className,
  asChild = false,
  ...props
}: React.ComponentProps<"pre"> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "pre";
  return (
    <Comp
      className={cn(
        "my-type-block rounded-box border border-line bg-well px-3 py-3 font-mono text-sm whitespace-pre-wrap [overflow-wrap:anywhere]",
        className,
      )}
      {...props}
    />
  );
}
