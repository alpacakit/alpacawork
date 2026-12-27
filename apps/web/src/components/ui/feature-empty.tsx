import type { ReactNode } from "react";
import { ExampleList, type Example } from "@/components/ui/example-list";
import { Sentences } from "@/components/ui/sentences";
import { Tag } from "@/components/ui/tag";
import { cn } from "@/lib/utils";

/**
 * A feature's screen with nothing registered on it yet: what it is for in one sentence, one example of what it holds
 * (drawn here, never stored or counted, and marked as an example), ways to ask for one, and up to two actions. A part
 * the screen around it already says (its lead, its requests) is left out.
 */
export function FeatureEmpty({ lead, exampleMark, example, asks, onPick, actions, className }: {
  lead?: string;
  exampleMark: string;
  example: ReactNode;
  asks?: { title: string; examples: Example[] };
  onPick?: (words: string) => void;
  actions?: ReactNode;
  className?: string;
}) {
  return <div data-feature-empty className={cn("mx-auto flex w-full max-w-xl flex-col gap-4", className)}>
    {lead && <p className="m-0 text-center text-base text-ink"><Sentences words={lead} /></p>}
    <figure data-feature-example className="m-0 rounded-box border border-dashed border-line p-3">
      <figcaption className="mb-2"><Tag>{exampleMark}</Tag></figcaption>
      {example}
    </figure>
    {actions && <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2">{actions}</div>}
    {asks && onPick && <div className="w-full text-start">
      <p className="m-0 mb-2 text-xs font-medium text-muted">{asks.title}</p>
      <ExampleList examples={asks.examples} onPick={onPick} />
    </div>}
  </div>;
}
