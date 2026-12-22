import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** The frame of a reader card, with the waiting ground for a decision that needs the person's attention. */
export function ReaderCardFrame({ waiting, className, ...props }: ComponentProps<"div"> & { waiting?: boolean }) {
  return <div data-fold-surface="" {...props} className={cn("rounded-control", waiting && "bg-question-wait", className)} />;
}
