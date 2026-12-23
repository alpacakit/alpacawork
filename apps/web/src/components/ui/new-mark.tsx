import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** The dot that says something arrived that has not been looked at. */
export function NewDot({ className, ...props }: ComponentProps<"span">) {
  return <span {...props} className={cn("inline-block size-1.5 flex-none rounded-full bg-accent", className)} />;
}

/** The dot in the colour of what waits for the person, named for what it says. */
export function UnreadDot({ label, className }: { label: string; className?: string }) {
  return <NewDot role="img" aria-label={label} data-unread-dot="" className={cn("bg-turn", className)} />;
}

/** The dot with its word, on a row whose records have not been read. */
export function FreshBadge({ children }: { children: string }) {
  return <span className="inline-flex h-5 flex-none items-center gap-1 rounded-full border border-accent-line bg-accent-wash px-2 text-xs font-medium whitespace-nowrap text-accent">
    <NewDot aria-hidden="true" />
    <span>{children}</span>
  </span>;
}
