import type { HistoryEntry } from "@alpacawork/contract";
import type { ComponentProps, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { DisclosureChevron } from "@/components/ui/disclosure";
import { Icon, type IconName } from "@/components/ui/icon";
import { NewDot } from "@/components/ui/new-mark";
import { formatLogTime } from "@/domain/time";
import { cn } from "@/lib/utils";
import { useProjectNames } from "./data";
import { actionLabel, formatEntryClock, gitLineMeta, groupLineMeta, groupLineNote, groupLineTitle, historyEntryTitle, kindIcon, kindLabel } from "./format";
import { gitForm, type HistoryLine } from "./grouping";

/**
 * One line of the history: an entry, the fold of small changes, or a change linked from an open row. Every line shares
 * these columns, so titles start on one edge and times end on one edge; a narrow list puts the facts on a second line. The
 * words share a baseline, the marks sit on the title's first line and the padding alone fills the row, so a title that
 * wraps on opening moves nothing.
 */
export function TimelineRow({ icon, title, aside, mark, meta, note, time, open, oneLine = false, quiet = false, fresh = false, className, ...props }: {
  /** Left out: no icon column (linked changes). `null`: the column stays empty. */
  icon?: IconName | null;
  title: string;
  /** A second title read after the first, in the muted ink. */
  aside?: string;
  /** Said at the end of the title's line. */
  mark?: ReactNode;
  meta?: ReactNode;
  /** A line of its own under the title; a narrow list gives it the facts' place, and the facts a line below once open. */
  note?: string;
  time?: string;
  /** Set on a row that opens in place: its mark is a chevron and, once open, the title is whole. A link's mark points on. */
  open?: boolean;
  /** Keeps a closed row's title on one line in a narrow list too. */
  oneLine?: boolean;
  /** Not a change to a setting to weigh: a small one, or Git. Its title reads lighter, so the others stand out. */
  quiet?: boolean;
  /** Changed since the reader last looked. */
  fresh?: boolean;
} & Omit<ComponentProps<"button">, "title">) {
  const { t } = useTranslation("changes");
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
      <span className="flex min-w-0 items-baseline gap-2"><span
        data-change-title
        className={cn(
          "min-w-0 flex-1 text-sm",
          quiet ? "text-muted" : "font-medium text-ink",
          open
            ? "[overflow-wrap:anywhere]"
            : ["truncate", !oneLine && "@max-md/changes:whitespace-normal @max-md/changes:[overflow-wrap:anywhere]"],
        )}
      >
        {fresh && <><NewDot aria-hidden="true" className="me-1.5 align-middle" /><span className="sr-only">{t("live.fresh")} </span></>}
        {title}
        {aside && <span className="ms-2 font-normal text-muted">{aside}</span>}
      </span>{mark && <span className="flex-none text-xs">{mark}</span>}</span>
      <span
        className={cn(
          "contents text-xs text-muted @max-md/changes:row-start-2 @max-md/changes:flex @max-md/changes:flex-wrap @max-md/changes:items-baseline @max-md/changes:justify-between @max-md/changes:gap-x-2",
          linked ? "@max-md/changes:col-start-1" : "@max-md/changes:col-start-2",
        )}
      >
        <span className={cn("min-w-0 whitespace-nowrap @max-md/changes:whitespace-normal", note && (open ? "@max-md/changes:order-last @max-md/changes:basis-full" : "@max-md/changes:hidden"))}>{meta}</span>
        {note && <span data-change-note dir="auto" className="col-start-2 -col-end-2 row-start-2 min-w-0 truncate @max-md/changes:flex-1">{note}</span>}
        <span data-change-time={time === undefined ? undefined : ""} className="flex-none tabular-nums">
          {time}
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

/** How a list of references names one: a pull request by its title, a commit by its short ID. */
export function GitRefName({ entry }: { entry: HistoryEntry }) {
  const { t } = useTranslation("changes");
  switch (gitForm(entry)) {
    case "uncommitted": return <>{t("action.uncommitted")} · {entry.title}</>;
    case "pull": return entry.title;
    case "commit": return <span className="font-mono">{entry.target.id.slice(0, 7)}</span>;
  }
}

/** Says that what it stands beside was changed moments ago, and may be changing still. */
export function ChangingMark({ children }: { children?: ReactNode }) {
  const { t } = useTranslation("changes");
  return <span data-change-live className="inline-flex flex-none items-center gap-1.5 font-semibold whitespace-nowrap text-turn">
    <span aria-hidden="true" className="size-1.5 flex-none rounded-full bg-turn" />{children ?? t("live.changing")}
  </span>;
}

/**
 * A line of the list as a `TimelineRow`. A Git line is titled by its task and says what it holds. A linked line can
 * belong to another day than the open row, so its time carries the date.
 */
export function LineTimelineRow({ line, linked = false, showTask = false, changing = false, inGroup = false, ...props }: {
  line: HistoryLine;
  linked?: boolean;
  /** Ends a setting change's facts with its task's ID; a Git line is already titled by its task. */
  showTask?: boolean;
  changing?: boolean;
  /** Seen through a group, where a day's changes to one thing make one line. */
  inGroup?: boolean;
} & Omit<ComponentProps<typeof TimelineRow>, "title" | "aside" | "icon" | "mark" | "meta" | "note" | "time">) {
  const { t, i18n } = useTranslation("changes");
  const projectNames = useProjectNames();
  const { entry } = line;
  const git = entry.target.kind === "git";
  return (
    <TimelineRow
      icon={linked ? undefined : kindIcon(entry.target.kind)}
      title={inGroup ? groupLineTitle(t, entry, projectNames) : historyEntryTitle(entry, t, projectNames)}
      note={inGroup ? groupLineNote(t, line) : undefined}
      mark={changing && <ChangingMark />}
      meta={inGroup ? groupLineMeta(t, line)
        : git ? gitLineMeta(t, line)
        : [kindLabel(t, entry.target.kind), actionLabel(t, entry.action), ...showTask && entry.task ? [entry.task] : []].join(" · ")}
      time={linked ? formatLogTime(new Date(line.at).toISOString(), i18n.language) : formatEntryClock(line.at)}
      quiet={git && !inGroup}
      {...props}
    />
  );
}
