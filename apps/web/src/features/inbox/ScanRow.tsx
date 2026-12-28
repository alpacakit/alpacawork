import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { DataAttributes } from "@/lib/data-attributes";
import { readInk, UnreadWord } from "@/components/ui/new-mark";
import { formatNoticeTime } from "@/domain/time";
import { RowLight } from "@/features/reader/RowLight";
import { cn } from "@/lib/utils";

/** The mark of a row of two or more lines: in the lead column, centred on the first line. */
export const FIRST_LINE_MARK = "lead h-[1lh]";

/**
 * A row of the Overview, and of the lists beside a task: a mark, a name, what ends the name's line (a time, tags) and,
 * where it has more to say, a second line. Pressed anywhere it opens. What the row lets be changed is no part of the
 * press: it stands after the row.
 */
export function ScanRow({ mark, title, hint, second, end, lit, fresh, active, wraps, struck, light, onOpen, className, ...data }: {
  mark: ReactNode; title: ReactNode; hint?: string; second?: ReactNode; end?: ReactNode;
  /** For a row that is read or unread; one that is neither leaves it out and keeps the full ink at the regular weight. */
  lit?: boolean; fresh?: boolean;
  active?: boolean;
  /** A sentence, which takes two lines; a name is cut on one. */
  wraps?: boolean; struck?: boolean;
  /** When what it says has just changed (`pageTime`), and for how long it is lit. */
  light?: { startedAt: number; ms: number };
  onOpen: () => void; className?: string;
} & DataAttributes) {
  const tall = wraps || second != null;
  return <button type="button" {...data} data-inbox-scan-row data-active={active || undefined} aria-current={active ? "true" : undefined} onClick={onOpen}
    className={cn("relative isolate flex min-w-0 cursor-pointer gap-2 text-left text-sm narrow:text-base", tall ? "items-start" : "items-center", className)}>
    {/* The row is its own ground, so the light takes all of it. */}
    {light && <RowLight key={light.startedAt} {...light} className="pointer-events-none absolute inset-0 -z-1 rounded-control" />}
    <span className={tall ? FIRST_LINE_MARK : "lead"}>{mark}</span>
    <span className="flex min-w-0 flex-1 flex-col">
      <span className={cn("flex min-w-0 gap-2", wraps ? "items-start" : "items-center")}>
        <span data-widget-row-title dir="auto" title={hint} className={cn("min-w-0 flex-1", wraps ? "line-clamp-2 wrap-anywhere" : "truncate",
          lit === undefined ? "text-ink" : readInk(lit || !!active), struck && "line-through")}>{fresh && <UnreadWord />}{title}</span>
        {end}
      </span>
      {second != null && <span className="truncate text-xs text-muted">{second}</span>}
    </span>
  </button>;
}

/** The time that ends a row. */
export function RowTime({ at }: { at: string }) {
  const { i18n } = useTranslation("ui");
  return <span data-widget-meta className="flex-none tabular-nums">{formatNoticeTime(at, i18n.language)}</span>;
}
