import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/**
 * A quiet word beside a name that says what kind of thing it is (beta, a skill, one an AI added on its own judgment):
 * a small round outline in muted ink, since it asks nothing of the person.
 */
export function Tag({ className, ...props }: ComponentProps<"span">) {
  return <span {...props} className={cn("inline-flex flex-none items-center gap-1 rounded-full border border-line px-1.5 text-xs font-normal whitespace-nowrap text-muted", className)} />;
}
