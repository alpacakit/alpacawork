import type { HistoryEntry } from "@alpacawork/contract";
import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { DisclosureChevron } from "@/components/ui/disclosure";
import { Icon, type IconName } from "@/components/ui/icon";
import { useTaskNames } from "@/data/queries";
import { cn } from "@/lib/utils";
import { useProjectNames } from "./data";
import { actionLabel, formatEntryClock, historyEntryTitle, kindIcon, kindLabel } from "./format";

/**
 * One line of the history: an entry, the fold of small changes, or a change linked from an open row. Every line shares
 * these columns, so titles start on one edge and times end on one edge; a narrow list puts the facts on a second line. The
 * words share a baseline, the marks sit on the title's first line and the padding alone fills the row, so a title that
 * wraps on opening moves nothing.
 */
export function TimelineRow({ icon, title, aside, meta, at, open, oneLine = false, quiet = false, className, ...props }: {
  /** Left out: no icon column (linked changes). `null`: the column stays empty. */
  icon?: IconName | null;
  title: string;
  /** A second title read after the first, in the muted ink. */
  aside?: string;
  meta?: string;
  at?: number;
  /** Set on a row that opens in place: its mark is a chevron and, once open, the title is whole. A link's mark points on. */
  open?: boolean;
  /** Keeps a closed row's title on one line in a narrow list too. */
  oneLine?: boolean;
  /** A small change: its title reads lighter than the others'. */
  quiet?: boolean;
} & Omit<ComponentProps<"button">, "title">) {
  const linked = icon === undefined;
  return (
    <button
      type="button"
      aria-expanded={open}
      className={cn(
        "focus-inset hang grid min-h-9 cursor-pointer content-center items-baseline gap-x-2 gap-y-0.5 rounded-control py-2 text-left hover:bg-hover active:bg-press narrow:min-h-11",
        linked
          ? "min-h-8 grid-cols-[minmax(0,1fr)_auto_auto_--spacing(3)] py-1 @max-md/changes:grid-cols-[minmax(0,1fr)_--spacing(3)] @max-md/changes:py-2"
          : "grid-cols-[var(--lead)_minmax(0,1fr)_auto_auto_--spacing(3)] @max-md/changes:grid-cols-[var(--lead)_minmax(0,1fr)_--spacing(3)]",
        className,
      )}
      {...props}
    >
      {!linked && (
        <span className="lead h-5 self-start">{icon && <Icon name={icon} className="text-muted" />}</span>
      )}
      <span
        data-change-title
        className={cn(
          "min-w-0 text-sm",
          quiet ? "text-muted" : "font-medium text-ink",
          open
            ? "[overflow-wrap:anywhere]"
            : ["truncate", !oneLine && "@max-md/changes:whitespace-normal @max-md/changes:[overflow-wrap:anywhere]"],
        )}
      >
        {title}
        {aside && <span className="ms-2 font-normal text-muted">{aside}</span>}
      </span>
      <span
        className={cn(
          "contents text-xs text-muted @max-md/changes:row-start-2 @max-md/changes:flex @max-md/changes:items-baseline @max-md/changes:justify-between @max-md/changes:gap-x-2",
          linked ? "@max-md/changes:col-start-1" : "@max-md/changes:col-start-2",
        )}
      >
        <span className="min-w-0 whitespace-nowrap @max-md/changes:whitespace-normal">{meta}</span>
        <span data-change-time={at === undefined ? undefined : ""} className="tabular-nums">
          {at !== undefined && formatEntryClock(at)}
        </span>
      </span>
      <span aria-hidden="true" className="flex h-5 items-center justify-end self-start @max-md/changes:row-start-1 @max-md/changes:-col-start-2">
        {open === undefined
          ? <Icon name="right" className="size-3 flex-none text-muted" />
          : <DisclosureChevron open={open} />}
      </span>
    </button>
  );
}

/** A history entry as a `TimelineRow`. A Git entry carries the title of the task it came from, when that task is known. */
export function EntryTimelineRow({ entry, linked = false, ...props }: {
  entry: HistoryEntry;
  linked?: boolean;
} & Omit<ComponentProps<typeof TimelineRow>, "title" | "aside" | "icon" | "meta" | "at" | "oneLine">) {
  const { t } = useTranslation("changes");
  const projectNames = useProjectNames();
  const git = entry.target.kind === "git";
  const taskTitle = useTaskNames(git && entry.task ? [entry.task] : [], false).get(entry.task ?? "")?.title;
  return (
    <TimelineRow
      icon={linked ? undefined : kindIcon(entry.target.kind)}
      title={historyEntryTitle(entry, t, projectNames)}
      aside={taskTitle}
      meta={`${kindLabel(t, entry.target.kind)} · ${actionLabel(t, entry.action)}`}
      at={entry.at}
      oneLine={git}
      {...props}
    />
  );
}
