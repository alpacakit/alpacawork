import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** The frame of a reader card, with the waiting ground and border for a decision that needs the person's attention. */
export function ReaderCardFrame({ waiting, className, ...props }: ComponentProps<"div"> & { waiting?: boolean }) {
  return <div data-fold-surface="" {...props} className={cn("rounded-md", waiting && "border border-question-wait-line bg-question-wait", className)} />;
}
