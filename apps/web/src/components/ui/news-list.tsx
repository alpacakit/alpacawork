import { useRef, type ComponentProps, type DependencyList } from "react";
import { newsAbove, useListMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";

/**
 * A list read newest first that moves as the task list does: what comes in above its rows (`data-motion-row`) moves what
 * is under it down. Nothing moves as it opens. Where it is to show another read (a filter), give it that read's key, so it
 * starts afresh rather than moving from the last one.
 */
export function NewsList({ deps, className, ...props }: ComponentProps<"div"> & { deps: DependencyList }) {
  const box = useRef<HTMLDivElement>(null);
  useListMotion(box, deps, (item, change) => change.settled && newsAbove(item, change), undefined, { keepsReading: true });
  return <div ref={box} {...props} className={cn("relative [overflow-anchor:none]", className)} />;
}
