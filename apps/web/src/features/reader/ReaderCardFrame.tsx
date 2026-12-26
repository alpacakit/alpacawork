import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** The frame of a reader card. What it stands for is its ground, which the card gives it. */
export function ReaderCardFrame({ className, ...props }: ComponentProps<"div">) {
  return <div data-fold-surface="" {...props} className={cn("rounded-control", className)} />;
}
