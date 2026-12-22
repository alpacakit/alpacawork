import { useId, type ReactNode } from "react";
import { TONE } from "@/components/ui/tone";
import { cn } from "@/lib/utils";

/** The line of a row's metadata: its words on one baseline, a step apart, in the small type with figures of one width. */
const ROW_META_LINE = "flex min-w-0 items-baseline gap-2 text-xs tabular-nums";

/**
 * Two (or three, with `detail`) lines of a stacked row: metadata, title, and an optional detail line under the title. A
 * row's leading `mark` stands in the lead column at the row's edge; the column stays, so every row's words share a line.
 */
export function RowLines({ title, name, detail, mark, children }: {
  title: (content: ReactNode, layout: string, describedBy: string) => ReactNode;
  name: ReactNode;
  detail?: ReactNode;
  mark?: ReactNode;
  children: ReactNode;
}) {
  const meta = useId();
  const detailId = useId();
  const describedBy = detail ? `${meta} ${detailId}` : meta;
  return <div data-row-lines className="relative grid min-w-0 flex-1 grid-cols-[var(--lead)_minmax(0,1fr)] items-baseline gap-x-2 py-0.5 pr-3">
    {mark && <span className="lead col-start-1 row-start-1 self-center">{mark}</span>}
    {title(
      <span data-row-title-line className="col-start-2 row-start-2 mt-px flex min-w-0">{name}</span>,
      "col-span-2 col-start-1 row-span-2 row-start-1 grid min-w-0 grid-cols-subgrid grid-rows-subgrid items-baseline text-left",
      describedBy,
    )}
    <span id={meta} data-row-meta className={cn("col-start-2 row-start-1", ROW_META_LINE, TONE.aside)}>
      {children}
    </span>
    {detail && <span id={detailId} data-row-detail className="col-start-2 row-start-3 mt-0.5 flex min-w-0 items-baseline gap-x-1.5 text-xs text-muted">{detail}</span>}
  </div>;
}

export function RowLineTitle({ lines = 1, className, children }: { lines?: 1 | 2; className?: string; children: ReactNode }) {
  return <span data-row-title dir="auto" className={cn("min-w-0 flex-1 text-base text-ink", lines === 2 ? "line-clamp-2" : "truncate", className)}>{children}</span>;
}
