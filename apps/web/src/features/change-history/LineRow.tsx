import type { HistoryEntry } from "@alpacawork/contract";
import type { ComponentProps, ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { NewDot } from "@/components/ui/new-mark";
import { formatLogTime } from "@/domain/time";
import { cn } from "@/lib/utils";
import { useProjectNames } from "./data";
import { formatEntryClock, historyEntryTitle, KIND_ICON, KIND_INK, kindLabel, lineEffect, lineKindName, makerName, type LineEffect } from "./format";
import { gitForm, isUnread, type HistoryLine } from "./grouping";

/** What kind of thing a line changed, by a figure and a word in the kind's own ink. */
export function KindMark({ entry, className }: { entry: HistoryEntry; className?: string }) {
  const { t } = useTranslation("changes");
  const { kind } = entry.target;
  return <span title={kindLabel(t, kind)} className={cn("flex min-w-0 items-baseline gap-1.5 text-xs", KIND_INK[kind], className)}>
    <Icon name={KIND_ICON[kind]} className="size-3.5 flex-none self-center" /><span className="truncate">{lineKindName(t, entry)}</span>
  </span>;
}

const EFFECT_INK: Record<LineEffect["tone"], string> = { added: "text-done", removed: "text-error", changed: "text-altered" };

/** What of the thing changed; while it is still being changed, that. */
export function EffectWords({ line, changing, className }: { line: HistoryLine; changing: boolean; className?: string }) {
  const { t } = useTranslation("changes");
  const effect = lineEffect(t, line);
  return <span data-change-effect className={cn("min-w-0 truncate text-xs", EFFECT_INK[effect.tone], className)}>
    {changing ? <ChangingMark /> : effect.text}
  </span>;
}

/** Who or what made a change: the automation behind its task, the task, or else a person or alpacawork itself. */
function Maker({ entry, inAutomation }: { entry: HistoryEntry; inAutomation?: string }) {
  const { t } = useTranslation("changes");
  const { madeBy, task, taskTitle, actor } = entry;
  const icon = madeBy && madeBy.automationId !== inAutomation ? "play" : task ? null : actor === "system" || actor === "deploy" ? "settings"
    : actor === "human" || actor === "coordinator" ? "human" : null;
  return <span data-change-maker className="flex min-w-0 items-baseline gap-1">
    {icon && <Icon name={icon} className="size-3 flex-none self-center" />}
    {task && icon !== "play" && <span className="flex-none text-muted tabular-nums">{task}</span>}
    <span dir="auto" className="truncate">{icon === "play" ? madeBy!.name : task ? taskTitle : makerName(actor!, t)}</span>
  </span>;
}

/**
 * One line of the changes, wherever it is listed: the thing that changed and when, and under it who did what to it, as
 * one sentence. Where the list is wide the two stand side by side. Read and unread keep one form; unread adds the dot,
 * weight and ink. It is drawn in a `@container/changes`.
 */
export function LineRow({ line, changing = false, dated = false, own = false, inTask, inAutomation, className, ...props }: {
  line: HistoryLine;
  changing?: boolean;
  /** Listed outside its day: its time carries the date. */
  dated?: boolean;
  /** Listed under words that say the user had it made. */
  own?: boolean;
  /** The task or the automation whose changes these are: a line does not name it again. */
  inTask?: string;
  inAutomation?: string;
} & Omit<ComponentProps<"button">, "children">) {
  const { t, i18n } = useTranslation("changes");
  const projectNames = useProjectNames();
  const { entry, at } = line, { kind } = entry.target, unread = isUnread(line), { did, tone, by } = lineEffect(t, line);
  // A Git line is titled by its task, so only an automation behind that says more.
  const named = !own && (by.task === null ? by.actor !== null : by.task !== inTask && (kind !== "git" || by.madeBy !== null && by.madeBy.automationId !== inAutomation));
  const maker = <Maker entry={by} inAutomation={inAutomation} />;
  const what = <span data-change-effect className={cn("min-w-0 truncate", kind !== "git" && "flex-none", unread && kind !== "git" && EFFECT_INK[tone])}>{did}</span>;
  return <button
    type="button"
    data-change-line={entry.seq}
    data-unread={unread || undefined}
    className={cn(
      "focus-inset hang flex cursor-pointer items-start gap-2 rounded-control py-2 text-left not-data-active:hover:bg-hover not-data-active:active:bg-press data-active:bg-tint",
      className,
    )}
    {...props}
  >
    <span className="flex h-lh w-1.5 flex-none items-center text-sm">{unread && <NewDot aria-hidden="true" />}</span>
    <span title={kindLabel(t, kind)} className={cn("flex h-lh flex-none items-center text-sm", unread ? "text-muted" : "text-soft")}>
      <Icon name={KIND_ICON[kind]} className="size-3.5" />
    </span>
    <span className="flex min-w-0 flex-1 flex-col gap-0.5 @2xl/changes:flex-row @2xl/changes:items-baseline @2xl/changes:gap-6">
      <span data-change-title dir="auto" className={cn("truncate text-sm @2xl/changes:flex-3", unread ? "font-semibold text-ink" : "text-muted")}>
        {unread && <span className="sr-only">{t("line.unread")} </span>}
        {historyEntryTitle(entry, t, projectNames)}
      </span>
      <span className="flex min-w-0 items-baseline text-xs whitespace-pre text-soft @2xl/changes:flex-2">
        {changing || kind === "git" ? <span className="flex min-w-0 items-baseline gap-2">{named && maker}{changing ? <ChangingMark /> : what}</span>
          : named ? <Trans t={t} i18nKey="line.told" components={{ who: maker, did: what }} /> : what}
      </span>
    </span>
    <span data-change-time className="flex h-lh flex-none items-center text-sm">
      <span className="text-xs text-soft tabular-nums">{dated ? formatLogTime(new Date(at).toISOString(), i18n.language) : formatEntryClock(at)}</span>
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
