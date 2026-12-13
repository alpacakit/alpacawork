import { useId, type ReactNode } from "react";
import { TONE } from "@/components/ui/tone";
import { cn } from "@/lib/utils";

/** A phone automation row's title and metadata on a shared grid. */
export function RowLines({ title, name, children }: {
  title: (content: ReactNode, layout: string, describedBy: string) => ReactNode;
  name: ReactNode;
  children: ReactNode;
}) {
  const meta = useId();
  return <div data-row-lines className="relative grid min-w-0 flex-1 grid-cols-[var(--spacing-list-lead)_auto_minmax(0,1fr)] items-baseline py-0.5 pr-3">
    {title(<span data-row-title-line className="col-start-3 row-start-2 mt-px flex min-w-0">{name}</span>,
      "col-span-3 col-start-1 row-span-2 row-start-2 grid min-w-0 grid-cols-subgrid grid-rows-subgrid items-baseline text-left", meta)}
    <span id={meta} data-row-meta className={cn("col-start-3 row-start-2 flex min-w-0 items-baseline gap-2 text-xs tabular-nums", TONE.aside)}>
      {children}
    </span>
  </div>;
}

export function RowLineTitle({ children }: { children: ReactNode }) {
  return <span data-row-title dir="auto" className="min-w-0 flex-1 truncate text-base text-ink">{children}</span>;
}
