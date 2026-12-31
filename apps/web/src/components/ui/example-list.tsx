import type { ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { Sentences } from "@/components/ui/sentences";
import { cn } from "@/lib/utils";

export type Example = { name: string; lead?: string; label: string; shows?: string; words: string };

/**
 * Examples to start from, on one raised surface of their own: only what can be pressed stands on it, as the input
 * does, so a heading or a note above it never reads as one more row. A press puts the example's words in the input
 * (the enter mark, always shown, says so); the person sends. Each row carries its name in `data-warm-example`;
 * `lead` stands small over its words. `children`: rows of the place's own, before the examples.
 * A place where the examples are an aside to something else sets them smaller through `className`.
 */
export function ExampleList({ examples, onPick, className, children }: { examples: Example[]; onPick: (words: string) => void; className?: string; children?: ReactNode }) {
  return <ul className={cn("frame-box-0 stack m-0 list-none divide-y divide-line overflow-hidden border-hairline border-lit-line bg-raised text-base", className)}>
    {children}
    {examples.map(({ name, lead, label, shows, words }) => <li key={name}>
      <button type="button" data-warm-example={name} onClick={() => onPick(words)}
        className="stack-row flex min-h-10 w-full items-center justify-between gap-3 bg-transparent px-3 py-2 text-left text-ink hover:bg-hover active:bg-press pointer-coarse:min-h-11">
        <span className="flex min-w-0 flex-col gap-0.5">
          {lead && <span className="text-sm text-soft"><Sentences words={lead} /></span>}
          <span><Sentences words={label} /></span>{shows && <span className="text-sm text-soft"><Sentences words={shows} /></span>}
        </span>
        <Icon name="enter" className="size-4 flex-none text-soft" />
      </button>
    </li>)}
  </ul>;
}
