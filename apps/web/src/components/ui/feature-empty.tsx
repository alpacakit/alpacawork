import type { ReactNode } from "react";
import { Tag } from "@/components/ui/tag";
import { cn } from "@/lib/utils";

/**
 * A feature's screen with nothing registered on it yet: one example of what it holds (drawn here, never stored or
 * counted, and marked as an example) and up to two actions.
 */
export function FeatureEmpty({ exampleMark, example, actions, className }: {
  exampleMark: string;
  example: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return <div data-feature-empty className={cn("mx-auto flex w-full max-w-xl flex-col gap-4", className)}>
    <figure data-feature-example className="m-0 rounded-box border border-dashed border-line p-3">
      <figcaption className="mb-2"><Tag>{exampleMark}</Tag></figcaption>
      {example}
    </figure>
    {actions && <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2">{actions}</div>}
  </div>;
}
