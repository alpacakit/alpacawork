import type { HistoryEntry, HistoryMaker } from "@alpacawork/contract";
import type { TFunction } from "i18next";
import type { ComponentProps, ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon, type IconName } from "@/components/ui/icon";
import { readInk } from "@/components/ui/new-mark";
import { formatLogTime } from "@/domain/time";
import { cn } from "@/lib/utils";
import { useViewStore } from "@/state/view-store";
import { useProjectNames } from "./data";
import { formatActor, formatEntryClock, historyEntryTitle, KIND_ICON, kindLabel, lineEffect, lineKindName, lineMakers, type LineEffect, type LineMaker, type ListedFor } from "./format";
import { gitForm, isUnread, type HistoryLine } from "./grouping";

/** What kind of thing a line changed, by a figure and a word. */
export function KindMark({ entry, className }: { entry: HistoryEntry; className?: string }) {
  const { t } = useTranslation("changes");
  const { kind } = entry.target;
  return <span title={kindLabel(t, kind)} className={cn("flex min-w-0 items-baseline gap-1.5 text-xs text-muted", className)}>
    <Icon name={KIND_ICON[kind]} className="size-3.5 flex-none self-center" /><span className="truncate">{lineKindName(t, entry)}</span>
  </span>;
}

const EFFECT_INK: Record<LineEffect["tone"], string> = { added: "text-done", removed: "text-error", changed: "text-altered", plain: "text-muted" };

const ACTOR_ICON: Partial<Record<string, IconName>> = { human: "human", coordinator: "human" };

/**
 * Names who or what made a change, by a figure where it is a person or an automation; on its own ("actor") or within a
 * sentence. `linked`: a task's name opens it.
 */
export function Maker({ maker, linked = false, form = "maker" }: { maker: LineMaker; linked?: boolean; form?: "actor" | "maker" }) {
  const { t } = useTranslation("changes");
  const icon = maker.by === "automation" ? "automation" : maker.by === "actor" ? ACTOR_ICON[maker.id ?? ""] : undefined;
  const name = maker.by === "automation" ? maker.name : maker.by === "task" ? maker.title : formatActor(maker.id, t, form);
  const said = <span data-change-maker title={name ?? undefined} className="flex min-w-0 items-baseline gap-1">
    {icon && <Icon name={icon} className="size-3 flex-none self-center" />}
    {maker.by === "task" && <span className="flex-none text-muted tabular-nums">{maker.id}</span>}
    <span dir="auto" className="truncate">{name}</span>
  </span>;
  return linked && maker.by === "task" ? <TaskLink task={maker.id}>{said}</TaskLink> : said;
}

export function TaskLink({ task, children }: { task: string; children: ReactNode }) {
  return <Button type="button" variant="ref" data-change-task-link={task} className="touch-target max-w-full min-w-0 [--touch-room-y:--spacing(4)]"
    onClick={() => useViewStore.getState().openTask(task, { reader: true })}>{children}</Button>;
}

/** How many more changed a line's thing, beside the name of the one who did what it says. An automation among them shows its figure. */
function OtherMakers({ makers }: { makers: readonly LineMaker[] }) {
  const { t } = useTranslation("changes");
  return <span data-change-others className="flex flex-none items-baseline gap-1">
    {makers.some(({ by }) => by === "automation") && <Icon name="automation" className="size-3 flex-none self-center" />}
    {t("maker.more", { others: makers.length })}
  </span>;
}

/** Whether a language's sentence of a change ("line.told") starts with what was done, or ends with it. */
const startsWithDeed = (t: TFunction<"changes">) => t("line.told").startsWith("<did/>");

/**
 * Who did what to a line's thing, as one sentence. What was done stands at the sentence's outer end, whichever end the
 * language has it on, so that in a list it can be read down one edge.
 */
export function Told({ line, by, changing, own, linked = false, listedFor, className }: {
  line: HistoryLine;
  /** Who did what is said, where it is not for the line's changes to say. */
  by?: HistoryMaker;
  changing: boolean;
  own?: boolean;
  /** Where the one who did it is a task, its name opens it. */
  linked?: boolean;
  listedFor: ListedFor;
  className?: string;
}) {
  const { t } = useTranslation("changes");
  const git = line.entry.target.kind === "git", effect = lineEffect(t, line), deedFirst = startsWithDeed(t);
  // The newest change is the one that may be going on.
  const maker = by ?? (changing ? line.entry : effect.by), { doer, others } = lineMakers(line, maker, listedFor);
  const who = !own && (doer || others.length > 0) && <span className="flex min-w-0 items-baseline gap-2">
    {doer && <Maker maker={doer} linked={linked} />}{others.length > 0 && <OtherMakers makers={others} />}
  </span>;
  const did = changing ? <ChangingMark />
    : <span data-change-effect title={git ? effect.did : undefined} className={cn("min-w-0 truncate", !git && "flex-none", isUnread(line) && EFFECT_INK[effect.tone])}>{effect.did}</span>;
  return <span data-change-told className={cn("flex min-w-0 items-baseline text-xs whitespace-pre text-soft", className)}>
    {who && doer && !changing && !git ? <Trans t={t} i18nKey="line.told" components={{ who, did }} />
      : <span className="flex min-w-0 items-baseline gap-2">{deedFirst ? <>{did}{who}</> : <>{who}{did}</>}</span>}
  </span>;
}

/**
 * One line of the changes, wherever it is listed: the thing that changed and when, and under it who did what to it, as
 * one sentence. Where the list is wide the two stand side by side. Read and unread keep one form, told apart by
 * weight and ink (readInk). It is drawn in a `@container/changes`.
 */
export function LineRow({ line, changing = false, dated = false, own = false, partial = false, inTask, inAutomation, className, ...props }: {
  line: HistoryLine;
  changing?: boolean;
  /** Listed outside its day: its time carries the date. */
  dated?: boolean;
  /** Listed under words that say the user had it made. */
  own?: boolean;
  /** More of its day is still to be read, so how often it changed is not known yet. */
  partial?: boolean;
  /** Whether it stands open beside the list. */
  "data-active"?: boolean;
} & ListedFor & Omit<ComponentProps<"button">, "children">) {
  const { t, i18n } = useTranslation("changes");
  const projectNames = useProjectNames();
  const { entry, at, entries } = line, { kind } = entry.target, unread = isUnread(line);
  const title = historyEntryTitle(entry, t, projectNames), times = kind !== "git" && !partial ? entries.length : 1;
  return <button
    type="button"
    data-change-line={entry.seq}
    data-unread={unread || undefined}
    className={cn(
      "focus-inset hang grid cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-baseline gap-x-2 gap-y-0.5 rounded-control py-2 text-left not-data-active:hover:bg-hover not-data-active:active:bg-press data-active:bg-tint",
      "@2xl/changes:grid-cols-[auto_minmax(0,3fr)_minmax(0,2fr)_auto]",
      className,
    )}
    {...props}
  >
    <span title={kindLabel(t, kind)} className={cn("flex h-lh items-center self-start text-sm", unread ? "text-muted" : "text-soft")}>
      <Icon name={KIND_ICON[kind]} className="size-3.5" />
    </span>
    <span className="flex min-w-0 items-baseline gap-2 text-sm">
      <span data-change-title dir="auto" title={title} className={cn("truncate", readInk(unread || !!props["data-active"]))}>
        {unread && <span className="sr-only">{t("line.unread")} </span>}
        {title}
      </span>
      {times > 1 && <span data-change-line-times className="flex-none text-xs text-soft tabular-nums">{t("line.times", { count: times })}</span>}
    </span>
    <Told line={line} changing={changing} own={own} listedFor={{ inTask, inAutomation }}
      className={cn("col-span-2 col-start-2 row-start-2 @2xl/changes:col-span-1 @2xl/changes:col-start-3 @2xl/changes:row-start-1 @2xl/changes:ps-4", !startsWithDeed(t) && "@2xl/changes:justify-end")} />
    <span data-change-time className="col-start-3 row-start-1 text-xs text-soft tabular-nums @2xl/changes:col-start-4">
      {dated ? formatLogTime(new Date(at).toISOString(), i18n.language) : formatEntryClock(at)}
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
