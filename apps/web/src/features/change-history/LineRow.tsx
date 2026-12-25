import type { HistoryEntry } from "@alpacawork/contract";
import type { ComponentProps, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { formatLogTime } from "@/domain/time";
import { cn } from "@/lib/utils";
import { useProjectNames } from "./data";
import { formatEntryClock, historyEntryTitle, KIND_ICON, KIND_INK, kindLabel, lineEffect, lineKindName, type LineEffect } from "./format";
import { gitForm, isUnread, type HistoryLine } from "./grouping";

/** What kind of thing a line changed, by a figure and a word in the kind's own ink. */
export function KindMark({ entry, className }: { entry: HistoryEntry; className?: string }) {
  const { t } = useTranslation("changes");
  const { kind } = entry.target;
  return <span title={kindLabel(t, kind)} className={cn("flex min-w-0 items-baseline gap-1.5 text-xs", KIND_INK[kind], className)}>
    <Icon name={KIND_ICON[kind]} className="size-3.5 flex-none self-center" /><span className="truncate">{lineKindName(t, entry)}</span>
  </span>;
}

const EFFECT_INK: Record<LineEffect["tone"], string> = { added: "text-done", removed: "text-error", changed: "text-muted" };

/** What of the thing changed; while it is still being changed, that. */
export function EffectWords({ line, changing, className }: { line: HistoryLine; changing: boolean; className?: string }) {
  const { t } = useTranslation("changes");
  const effect = lineEffect(t, line);
  return <span data-change-effect className={cn("min-w-0 truncate text-xs", EFFECT_INK[effect.tone], className)}>
    {changing ? <ChangingMark /> : effect.text}
  </span>;
}

/**
 * One line of the changes, wherever it is listed: what kind of thing, what of it changed and when, over its title. Where
 * the list is wide they stand in one line. Unread and read differ as a task's title does in the task list, by weight and ink.
 * It is drawn in a `@container/changes`.
 */
export function LineRow({ line, changing = false, dated = false, showTask = false, className, ...props }: {
  line: HistoryLine;
  changing?: boolean;
  /** Listed outside its day: its time carries the date. */
  dated?: boolean;
  /** The changes come from several tasks, so a setting's names its own; a Git line is already titled by its task. */
  showTask?: boolean;
} & Omit<ComponentProps<"button">, "children">) {
  const { t, i18n } = useTranslation("changes");
  const projectNames = useProjectNames();
  const { entry, at } = line, unread = isUnread(line);
  return <button
    type="button"
    data-change-line={entry.seq}
    data-unread={unread || undefined}
    className={cn(
      "focus-inset hang grid cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 rounded-control py-2 text-left not-data-active:hover:bg-hover not-data-active:active:bg-press data-active:bg-tint",
      "@2xl/changes:grid-cols-[--spacing(23)_minmax(0,1fr)_minmax(0,auto)_auto] @2xl/changes:items-baseline @2xl/changes:gap-x-4",
      className,
    )}
    {...props}
  >
    <KindMark entry={entry} className={unread ? "font-medium" : undefined} />
    <EffectWords line={line} changing={changing} className="@2xl/changes:col-start-3 @2xl/changes:row-start-1 @2xl/changes:max-w-60" />
    <span data-change-time className="min-w-11 text-right text-xs text-soft tabular-nums @2xl/changes:col-start-4 @2xl/changes:row-start-1">
      {dated ? formatLogTime(new Date(at).toISOString(), i18n.language) : formatEntryClock(at)}
    </span>
    <span data-change-title dir="auto" className={cn(
      "col-span-full line-clamp-2 text-sm wrap-anywhere @2xl/changes:col-span-1 @2xl/changes:col-start-2 @2xl/changes:row-start-1",
      unread ? "font-semibold text-ink" : "text-muted",
    )}>
      {unread && <span className="sr-only">{t("line.unread")} </span>}
      {historyEntryTitle(entry, t, projectNames)}
      {showTask && entry.task && entry.target.kind !== "git" && <span className="ms-2 text-xs font-normal text-soft">{entry.task}</span>}
    </span>
  </button>;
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
