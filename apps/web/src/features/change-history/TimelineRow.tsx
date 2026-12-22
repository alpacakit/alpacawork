import type { HistoryEntry } from "@alpacawork/contract";
import type { ComponentProps, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { DisclosureChevron } from "@/components/ui/disclosure";
import { Icon, type IconName } from "@/components/ui/icon";
import { useTaskNames } from "@/data/queries";
import { cn } from "@/lib/utils";
import { useProjectNames } from "./data";
import { actionLabel, formatEntryClock, historyEntryTitle, kindIcon, kindLabel } from "./format";

/**
 * One line of the history: an entry, the fold of small changes, or a change linked from an open row. Every line shares
 * these columns, so titles start on one edge and times end on one edge; a phone puts the facts on a second line.
 */
export function TimelineRow({ icon, title, meta, at, open, oneLine = false, quiet = false, className, ...props }: {
  /** Left out: no icon column (linked changes). `null`: the column stays empty. */
  icon?: IconName | null;
  title: ReactNode;
  meta?: string;
  at?: number;
  /** Set on a row that opens in place: it carries the chevron. */
  open?: boolean;
  /** Keeps the title on one line on a phone too. */
  oneLine?: boolean;
  /** A small change: its title reads lighter than the others'. */
  quiet?: boolean;
} & Omit<ComponentProps<"button">, "title">) {
  const { i18n } = useTranslation("changes");
  const linked = icon === undefined;
  return (
    <button
      type="button"
      aria-expanded={open}
      className={cn(
        "focus-inset grid min-h-10 w-full cursor-pointer content-center items-center gap-x-2 gap-y-0.5 px-2 py-2 text-left hover:bg-row-hover active:bg-press narrow:min-h-11 narrow:items-start",
        linked
          ? "grid-cols-[minmax(0,1fr)_auto_auto_--spacing(3)] narrow:grid-cols-[minmax(0,1fr)]"
          : "grid-cols-[--spacing(4)_minmax(0,1fr)_auto_auto_--spacing(3)] narrow:grid-cols-[--spacing(4)_minmax(0,1fr)_--spacing(3)]",
        className,
      )}
      {...props}
    >
      {!linked && (
        <span className="flex narrow:mt-0.5">{icon && <Icon name={icon} className="text-muted" />}</span>
      )}
      <span
        data-change-title
        className={cn(
          "min-w-0 truncate text-sm",
          quiet ? "text-muted" : "font-medium text-ink",
          !oneLine && "narrow:whitespace-normal narrow:[overflow-wrap:anywhere]",
        )}
      >
        {title}
      </span>
      <span
        className={cn(
          "contents text-xs text-muted narrow:row-start-2 narrow:flex narrow:flex-wrap narrow:gap-x-1",
          linked ? "narrow:col-start-1" : "narrow:col-start-2",
        )}
      >
        <span className="whitespace-nowrap narrow:whitespace-normal">{meta}</span>
        {meta && <span aria-hidden="true" className="hidden narrow:inline">·</span>}
        <span data-change-time={at === undefined ? undefined : ""} className="tabular-nums">
          {at !== undefined && formatEntryClock(at, i18n.language)}
        </span>
      </span>
      {open !== undefined && (
        <span aria-hidden="true" className="flex justify-end narrow:col-start-3 narrow:row-start-1 narrow:mt-1">
          <DisclosureChevron open={open} />
        </span>
      )}
    </button>
  );
}

/** A history entry as a `TimelineRow`. A Git entry carries the title of the task it came from, when that task is known. */
export function EntryTimelineRow({ entry, linked = false, ...props }: {
  entry: HistoryEntry;
  linked?: boolean;
} & Omit<ComponentProps<typeof TimelineRow>, "title" | "icon" | "meta" | "at" | "oneLine">) {
  const { t } = useTranslation("changes");
  const projectNames = useProjectNames();
  const git = entry.target.kind === "git";
  const taskTitle = useTaskNames(git && entry.task ? [entry.task] : [], false).get(entry.task ?? "")?.title;
  return (
    <TimelineRow
      icon={linked ? undefined : kindIcon(entry.target.kind)}
      title={<>
        {historyEntryTitle(entry, t, projectNames)}
        {taskTitle && <span data-change-source-task className="ms-2 font-normal text-muted">{taskTitle}</span>}
      </>}
      meta={`${kindLabel(t, entry.target.kind)} · ${actionLabel(t, entry.action)}`}
      at={entry.at}
      oneLine={git}
      {...props}
    />
  );
}
