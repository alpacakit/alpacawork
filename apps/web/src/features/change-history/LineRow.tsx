import type { HistoryEntry } from "@alpacawork/contract";
import type { TFunction } from "i18next";
import type { ComponentProps, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon, type IconName } from "@/components/ui/icon";
import { readInk } from "@/components/ui/new-mark";
import { Tag } from "@/components/ui/tag";
import { CHANGE_INK } from "@/components/ui/tone";
import { capitalized } from "@/domain/day-clock";
import { formatLogTime } from "@/domain/time";
import { cn } from "@/lib/utils";
import { useViewStore } from "@/state/view-store";
import { useProjectNames } from "./data";
import { changedWords, formatActor, formatEntryClock, historyEntryName, KIND_ICON, kindLabel, lineEffect, lineMakers, reasonText, thingName, type LineEffect, type LineMaker, type ListedFor } from "./format";
import { gitRefId, gitForm, isUnread, type HistoryLine } from "./grouping";

const EFFECT_INK: Record<LineEffect["tone"], string> = { ...CHANGE_INK, plain: "text-muted" };

const ACTOR_ICON: Partial<Record<string, IconName>> = { human: "human", coordinator: "human" };

/**
 * Names who or what made a change, by a figure where it is a person or an automation. `linked`: a task's name opens it;
 * `brief`: a task's ID stands for it.
 */
export function Maker({ maker, linked = false, brief = false }: { maker: LineMaker; linked?: boolean; brief?: boolean }) {
  const { t } = useTranslation("changes");
  const icon = maker.by === "automation" ? "automation" : maker.by === "actor" ? ACTOR_ICON[maker.id ?? ""] : undefined;
  const name = maker.by === "automation" ? maker.name : maker.by === "task" ? maker.title
    : maker.by === "app" ? reasonText(t, { source: "system", text: maker.why }) : formatActor(maker.id, t, "maker");
  // What is opened to be read says a name whole; a row keeps to its line.
  if (linked && maker.by === "task") return <span data-change-maker className="flex min-w-0"><TaskLink id={maker.id} title={maker.title} /></span>;
  // In a row it grows from an ID's width into what the counts beside it leave, so a long name never pushes them out.
  return <span data-change-maker title={name ?? undefined} className={cn("flex min-w-0 items-baseline gap-1", !linked && "max-w-max flex-[1_0_5ch]")}>
    {icon && <Icon name={icon} className="size-3 flex-none self-center" />}
    {maker.by === "task" && <span className="flex-none text-muted tabular-nums">{maker.id}</span>}
    {!(brief && maker.by === "task") && <span dir="auto" className={linked ? "wrap-anywhere" : "truncate"}>{name}</span>}
  </span>;
}

/** A task by its ID and its name, read and pressed as one link. Back returns to the change also from the task it covered. */
export function TaskLink({ id, title }: { id: string; title: string | null }) {
  return <Button type="button" variant="ref" data-change-task-link={id} className="touch-target inline max-w-full tabular-nums wrap-anywhere [--touch-room-y:--spacing(4)]"
    onClick={() => useViewStore.getState().openTask(id, { reader: true })}>{[id, title].filter(Boolean).join(" ")}</Button>;
}

/** How many more changed a line's thing, beside the name of the one who did what it says. An automation among them shows its figure. */
function OtherMakers({ makers, afterReason }: { makers: readonly LineMaker[]; afterReason: boolean }) {
  const { t } = useTranslation("changes");
  return <span data-change-others className="flex flex-none items-baseline gap-1">
    {makers.some(({ by }) => by === "automation") && <Icon name="automation" className="size-3 flex-none self-center" />}
    {t(afterReason ? "maker.moreChanged" : "maker.more", { others: makers.length })}
  </span>;
}

/**
 * What kind of thing a line changed and what became of it, read on from the thing's name. The ink of what came or went is
 * kept for what is still unread.
 */
export function Deed({ line, className }: { line: HistoryLine; className?: string }) {
  const { t } = useTranslation("changes");
  const { did, tone } = lineEffect(t, line);
  return <span data-change-effect className={cn("min-w-0 truncate text-xs", isUnread(line) ? EFFECT_INK[tone] : "text-soft", className)}>{did}</span>;
}

/** What an opened setting is and whether it is new, changed or gone, told apart at a glance. */
export function OpenedDeed({ line }: { line: HistoryLine }) {
  const { t } = useTranslation("changes");
  const { state, tone } = lineEffect(t, line);
  return <>
    <span className="min-w-0 truncate font-medium text-muted">{capitalized(thingName(t, line.entry))}</span>
    <Tag data-change-state={tone} tone={tone === "added" ? "ok-tint" : tone === "removed" ? "error-tint" : "neutral-tint"}>{state}</Tag>
  </>;
}

/** What the makers named after it did, wherever a change says who made it, or that a reason follows. */
export function FromLabel({ did }: { did: LineEffect["from"] | "reason" }) {
  const { t } = useTranslation("changes");
  return <span data-change-from className="flex-none text-soft">{t(`line.from.${did}`)}</span>;
}

/** Who made a line's changes: the one who did what it says, or why alpacawork did, after a label that says so, and how many more. */
export function Makers({ line, linked = false, brief = false, listedFor, times }: {
  line: HistoryLine;
  /** Where the one who did it is a task, its name opens it. */
  linked?: boolean;
  /** A task is named by its ID alone. */
  brief?: boolean;
  listedFor: ListedFor;
  /** How often it changed, said after them. */
  times?: ReactNode;
}) {
  const { t } = useTranslation("changes");
  const { doer, others } = madeBy(t, line, listedFor);
  const more = others.length > 0 && <OtherMakers makers={others} afterReason={doer?.by === "app"} />;
  return <>{doer && <><FromLabel did={doer.by === "app" ? "reason" : lineEffect(t, line).from} /><Maker maker={doer} linked={linked} brief={brief} /></>}
    {/* A row keeps to its line and names the task: where that is short, a count without room wraps out of sight. */}
    {linked ? more : (more || times) && <span className="flex h-lh min-w-0 flex-wrap items-baseline gap-x-2 overflow-clip">{more}{times}</span>}</>;
}

const madeBy = (t: TFunction<"changes">, line: HistoryLine, listedFor: ListedFor) =>
  lineMakers(line, lineEffect(t, line).by, listedFor);

/** The columns of a line: its mark, what changed, who made it so (under what changed, or beside it where the list is wide), when. */
export const LINE_GRID = "grid grid-cols-[auto_minmax(0,1fr)_auto] items-baseline gap-x-2 gap-y-0.5 py-2 @2xl/changes:grid-cols-[auto_minmax(0,3fr)_minmax(0,2fr)_auto]";
/** With a column after them for what a press does (`LineEnd`). */
export const LINE_GRID_ENDED = "grid-cols-[auto_minmax(0,1fr)_auto_--spacing(3.5)] @2xl/changes:grid-cols-[auto_minmax(0,3fr)_minmax(0,2fr)_auto_--spacing(3.5)]";
const LINE_NAME = "flex min-w-0 items-baseline gap-2 text-sm", LINE_NAME_OVER = "col-span-2 @2xl/changes:col-span-1";
export const LINE_UNDER = "col-start-2 row-start-2 flex min-w-0 items-baseline gap-2 text-xs text-soft @2xl/changes:col-start-3 @2xl/changes:row-start-1 @2xl/changes:ps-4";
const LINE_TIME = "col-start-3 text-xs text-soft tabular-nums @2xl/changes:col-start-4 @2xl/changes:row-start-1";
/** `under`: something stands under what changed, and the time beside that. */
export const lineName = (under: boolean) => cn(LINE_NAME, under && LINE_NAME_OVER);
// Under the first line it runs to the row's end, past the column a press's mark takes on the first.
export const lineTime = (under: boolean) => cn(LINE_TIME, under ? "row-start-2 -col-end-1 justify-self-end @2xl/changes:col-end-auto" : "row-start-1");
/** What a press does, at the end of a line's first row. */
export function LineEnd({ children }: { children: ReactNode }) {
  return <span className="col-start-4 row-start-1 flex h-lh items-center justify-center self-start text-sm *:me-0 @2xl/changes:col-start-5">{children}</span>;
}

/** In an Overview card a line stands as tall as the card's other rows (ScanRow). */
export const CARD_LINE = "gap-y-0 py-(--row-room) narrow:py-2";

/**
 * One line of the changes, wherever it is listed: the thing that changed and what became of it, and under it who made it
 * so and when. Where the list is wide the two stand side by side. Read and unread keep one form, told apart by weight and
 * ink (readInk). It is drawn in a `@container/changes`.
 */
export function LineRow({ line, above, dated = false, own = false, partial = false, inTask, inAutomation, end, className, ...props }: {
  line: HistoryLine;
  /** The line listed right over it: a task both were made by is named in full there, and here by its ID. */
  above?: HistoryLine;
  /** Listed outside its day: its time carries the date. */
  dated?: boolean;
  /** Listed under words that say the user had it made. */
  own?: boolean;
  /** More of its day is still to be read, so how often it changed is not known yet. */
  partial?: boolean;
  /** What a press does, where the line itself says it. */
  end?: ReactNode;
  /** Whether it stands open beside the list. */
  "data-active"?: boolean;
} & ListedFor & Omit<ComponentProps<"button">, "children">) {
  const { t, i18n } = useTranslation("changes");
  const projectNames = useProjectNames();
  const { entry, at, entries } = line, { kind } = entry.target, unread = isUnread(line);
  // In the list of its own changes an automation goes without its name: what became of it leads, and is read to its end.
  const itself = kind === "automation" && entry.target.id === inAutomation;
  const git = kind === "git", { beside } = lineEffect(t, line);
  // The task that titles its work in Git is not named again as the one who did it.
  const titledBy = git && entry.taskTitle ? entry.task : null, listedFor = { inTask: titledBy ?? inTask, inAutomation };
  const { doer } = madeBy(t, line, listedFor), over = above && madeBy(t, above, listedFor).doer;
  const name = itself ? entry.action !== "created" && entry.action !== "removed" && changedWords(t, line, i18n.language) || lineEffect(t, line).did : historyEntryName(entry, t, projectNames), times = !git && !partial ? entries.length : 1;
  // A narrow list keeps its first line for what changed. With nothing to say under it, a time without its date stays beside it.
  const second = !!beside || dated || times > 1 || (!own && !!doer);
  const often = times > 1 && <span data-change-line-times className="flex-none tabular-nums">{t("line.times", { count: times })}</span>;
  return <button
    type="button"
    data-change-line={entry.seq}
    data-unread={unread || undefined}
    className={cn(
      "hang row-lit text-left active:[--row-ground:var(--press)] data-active:[--row-ground:var(--tint)]", LINE_GRID, end && LINE_GRID_ENDED,
      className,
    )}
    {...props}
  >
    <span title={kindLabel(t, kind)} className={cn("lead h-lh self-start text-sm", unread ? "text-muted" : "text-soft")}>
      <Icon name={KIND_ICON[kind]} className="size-3.5" />
    </span>
    <span className={lineName(second)}>
      <span data-change-title dir="auto" title={name} className={cn(itself ? "wrap-anywhere" : "truncate", readInk(unread || !!props["data-active"]))}>
        {unread && <span className="sr-only">{t("line.unread")} </span>}
        {titledBy && <span data-change-titled-by className="me-1 font-normal text-muted tabular-nums">{titledBy}</span>}
        {name}
      </span>
      {!itself && <Deed line={line} className="flex-none" />}
    </span>
    <span data-change-made className={LINE_UNDER}>
      {beside && <span data-change-beside title={beside} className="min-w-0 truncate">{beside}</span>}
      {own ? often : <Makers line={line} listedFor={listedFor} brief={doer?.by === "task" && over?.by === "task" && doer.id === over.id} times={often} />}
    </span>
    <span data-change-time className={lineTime(second)}>
      {dated ? formatLogTime(new Date(at).toISOString(), i18n.language) : formatEntryClock(at)}
    </span>
    {end && <LineEnd>{end}</LineEnd>}
  </button>;
}

/** How a list of references names one: a pull request by its title, a commit by its short ID. */
export function GitRefName({ entry }: { entry: HistoryEntry }) {
  const { t } = useTranslation("changes");
  switch (gitForm(entry)) {
    case "uncommitted": return <>{t("action.uncommitted")} · {entry.title}</>;
    case "pull": return gitRefId(entry);
    case "commit": return <span className="font-mono">{gitRefId(entry)}</span>;
  }
}
