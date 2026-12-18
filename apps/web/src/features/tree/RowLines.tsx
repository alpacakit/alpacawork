import { useId, type ReactNode } from "react";
import { CapStrut } from "@/components/ui/text-mark";
import { TONE } from "@/components/ui/tone";
import { cn } from "@/lib/utils";

/** The line of a row's metadata: its words on one baseline, a step apart, in the small type with figures of one width. A
 * heading that sets figures over the rows' columns (HeadingRunLine) takes the same line. */
export const ROW_META_LINE = "flex min-w-0 items-baseline gap-2 text-xs tabular-nums";

/** Two (or three, with `detail`) lines of a list row: its metadata and marks, its title, and an optional detail line under the title. The metadata and detail may contain their own controls. */
export function RowLines({ title, name, detail, label, marks, children }: {
  title: (content: ReactNode, layout: string, describedBy: string) => ReactNode;
  name: ReactNode;
  detail?: ReactNode;
  label?: ReactNode;
  marks?: ReactNode;
  children: ReactNode;
}) {
  const meta = useId();
  const detailId = useId();
  const describedBy = detail ? `${meta} ${detailId}` : meta;
  return <div data-row-lines className="relative grid min-w-0 flex-1 grid-cols-[var(--spacing-list-lead)_auto_minmax(0,1fr)] items-baseline py-0.5 pr-3">
    {title(<>
      {label}
      {marks && <span data-row-marks aria-hidden="true" className="col-span-2 row-start-1 grid grid-cols-subgrid items-center text-xs">
        <CapStrut className="col-start-1 row-start-1" />
        {marks}
      </span>}
      <span data-row-title-line className="col-start-3 row-start-2 mt-px flex min-w-0">{name}</span>
    </>,
      "col-span-3 col-start-1 row-span-2 row-start-2 grid min-w-0 grid-cols-subgrid grid-rows-subgrid items-baseline text-left", describedBy)}
    <span id={meta} data-row-meta className={cn("col-start-3 row-start-2", ROW_META_LINE, TONE.aside)}>
      {children}
    </span>
    {detail && <span id={detailId} data-row-detail className="col-start-3 row-start-4 mt-0.5 flex min-w-0 items-baseline gap-x-1.5 text-xs text-muted">{detail}</span>}
  </div>;
}

export function RowLineTitle({ muted, lines = 1, className, children }: { muted?: boolean; lines?: 1 | 2; className?: string; children: ReactNode }) {
  return <span data-row-title dir="auto" className={cn("min-w-0 flex-1 text-base", lines === 2 ? "line-clamp-2" : "truncate", className, muted ? "text-muted" : "text-ink")}>{children}</span>;
}
