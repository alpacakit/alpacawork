import { memo, useMemo, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { CHECK_MARK } from "@/components/ui/check-look";
import { Icon } from "@/components/ui/icon";
import { workTimeWords } from "@/domain/work-time-words";
import { isFailing } from "@/features/automations/attention";
import { useAutomationsBeside } from "@/features/automations/data";
import { useChangeHistorySummary, useTaskChangeVersion } from "@/features/change-history/data";
import { historyLines, isUnread } from "@/features/change-history/grouping";
import { useGroupDay } from "@/features/change-history/GroupRows";
import { CHANGES_TAB } from "@/features/change-history/tab-places";
import { useTaskRunStats } from "@/features/reader/turns/task-facts";
import { useLiveWorkTime } from "@/features/reader/turns/TaskStats";
import { formatBadgeCount } from "./badge-count";
import { cn } from "@/lib/utils";
import { useViewStore } from "@/state/view-store";
import { useOnlyThisTask } from "./only-this-task";
import { groupOfCard } from "./overview-layout";
import { countedLabel, type Widget } from "./RightPanel";
import type { InboxSectionKey } from "./state";
import { runFigure, shortWorkTime, unreadFigure, type Figure } from "./card-figure";
import { inboxTip } from "./ui/tooltip";

const NEVER: readonly number[] = [];

type StripButtonProps = {
  task: string; card: Widget; fresh: number; peek: boolean; busy: boolean;
  onOpen: (key: InboxSectionKey, event: MouseEvent<HTMLButtonElement>) => void;
};

/** Most cards' figures come with their records; what a card reads itself, its button reads the same way. */
const StripCard = memo(function StripCard(props: StripButtonProps) {
  if (groupOfCard(props.card.key) !== undefined) return <GroupButton {...props} />;
  switch (props.card.key) {
    case "stats": return <StatsButton {...props} />;
    case "automations": return <AutomationsButton {...props} />;
    case "changes": return <ChangesButton {...props} />;
    default: return <StripButton {...props} figure={props.card.figure} />;
  }
});

function StatsButton(props: StripButtonProps) {
  const { t } = useTranslation("tree"), { t: ui, i18n } = useTranslation("ui");
  const stats = useTaskRunStats(props.task, "self").query.data?.stats;
  const ms = useLiveWorkTime(stats?.ms ?? 0, stats?.runningSince ?? NEVER);
  return <StripButton {...props} figure={stats && { value: shortWorkTime(ms, i18n.language, ui), says: [{ of: "text", text: workTimeWords(ms, t) }] }} />;
}

function AutomationsButton(props: StripButtonProps) {
  const { automations, latestRuns } = useAutomationsBeside(props.task, useOnlyThisTask("automations"));
  return <StripButton {...props} figure={automations && latestRuns && runFigure(latestRuns, automations.filter(isFailing).length)} />;
}

function ChangesButton(props: StripButtonProps) {
  const { task } = props;
  const project = useViewStore((state) => state.project), only = useOnlyThisTask(CHANGES_TAB);
  const { data } = useChangeHistorySummary(only ? { taskTree: task } : { project }, useTaskChangeVersion(task));
  const lines = useMemo(() => historyLines(data?.latest ?? []), [data]), unread = lines.filter(isUnread).length;
  return <StripButton {...props} figure={data && unreadFigure(unread, unread === lines.length && data.settings > lines.length)} />;
}

function GroupButton(props: StripButtonProps) {
  const { lines, unread, more, before } = useGroupDay(props.task, groupOfCard(props.card.key)!);
  return <StripButton {...props} figure={lines && unreadFigure(unread, more, before.data?.unread)} />;
}

/** The folded Overview: a button for each card in view, with what the reader would open it for. */
export function OverviewStrip({ task, widgets, fresh, peek, busy, onOpen }: {
  task: string | undefined;
  widgets: readonly Widget[];
  /** How many of a card's records arrived since the Overview was last open. */
  fresh: (key: InboxSectionKey) => number;
  peek: boolean;
  /** While another task is read, a figure keeps its room and says nothing: it is the task left's. */
  busy: boolean;
  onOpen: (key: InboxSectionKey, event: MouseEvent<HTMLButtonElement>) => void;
}) {
  return <div data-inbox-right-strip-widgets aria-busy={busy || undefined} inert={busy}>
    {task && widgets.map((card) => <StripCard key={card.key} task={task} card={card}
      fresh={busy ? 0 : fresh(card.key)} peek={peek} busy={busy} onOpen={onOpen} />)}
  </div>;
}

const TONE = {
  ng: "text-(--sent-back)", turn: "text-turn", working: "text-working", unread: "text-accent", done: "text-done",
} as const satisfies Record<NonNullable<Figure["tone"]>, string>;

/** A button that carries a figure: the icon over it, from the top of a taller cell. */
const FIGURE_CELL = "h-(--layout-strip-cell-h) flex-col justify-start gap-0.5 pt-1.5";

function StripButton({ card, figure, fresh, peek, busy, onOpen }: StripButtonProps & { figure: Figure | undefined }) {
  const { t } = useTranslation("ui");
  const shown = busy ? undefined : figure, arrived = formatBadgeCount(fresh);
  const label = [countedLabel(card, shown, t), arrived && t("inbox.strip.fresh", { n: arrived })].filter(Boolean).join(shown ? " · " : " ");
  const tone = shown?.tone, colour = tone && TONE[tone];
  return <Button type="button" variant="quiet" size="icon" data-inbox-strip-card={card.key} data-tone={tone}
    className={cn("relative", figure && FIGURE_CELL)} onClick={(event) => onOpen(card.key, event)}
    aria-label={label} aria-expanded={peek} aria-controls="inbox-right-panel" tabIndex={peek ? -1 : undefined} {...inboxTip(label, "left")}>
    <Icon name={card.key === "checklist" && tone === "ng" ? CHECK_MARK.ng : card.icon} className={colour} />
    {figure && <span aria-hidden="true" data-strip-figure className={cn("text-center text-micro font-medium whitespace-nowrap tabular-nums", colour ?? "text-muted")}>{shown?.value}</span>}
    {arrived && <span aria-hidden="true" data-strip-fresh className="absolute end-0 top-0 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-micro font-medium text-on-accent tabular-nums">{arrived}</span>}
  </Button>;
}
