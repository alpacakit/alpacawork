import { memo, useMemo, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { CHECK_MARK } from "@/components/ui/check-look";
import { Icon, type IconName } from "@/components/ui/icon";
import { NewDot } from "@/components/ui/new-mark";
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
import { useBesideScope } from "./use-beside-scope";
import { groupOfCard, type OverviewCardKey } from "./overview-layout";
import { countedLabel, type Widget } from "./RightPanel";
import type { InboxSectionKey } from "./state";
import { automationFigure, shortWorkTime, unreadFigure, type Figure } from "./card-figure";
import { inboxTip } from "./ui/tooltip";

const NEVER: readonly number[] = [];

type StripButtonProps = {
  card: { key: OverviewCardKey; icon: IconName; name?: string }; fresh?: number; peek: boolean; busy?: boolean;
  onOpen: (key: OverviewCardKey, event: MouseEvent<HTMLButtonElement>) => void;
};
type StripCardProps = StripButtonProps & { task: string; card: Widget };

/** Most cards' figures come with their records; what a card reads itself, its button reads the same way. */
const StripCard = memo(function StripCard(props: StripCardProps) {
  if (groupOfCard(props.card.key) !== undefined) return <GroupButton {...props} />;
  switch (props.card.key) {
    case "stats": return <StatsButton {...props} />;
    case "automations": return <AutomationsButton {...props} />;
    case "changes": return <ChangesButton {...props} />;
    default: return <StripButton {...props} figure={props.card.figure} />;
  }
});

function StatsButton(props: StripCardProps) {
  const { t } = useTranslation("tree"), { t: ui, i18n } = useTranslation("ui");
  const stats = useTaskRunStats(props.task, "self").query.data?.stats;
  const ms = useLiveWorkTime(stats?.ms ?? 0, stats?.runningSince ?? NEVER);
  return <StripButton {...props} figure={stats && { value: shortWorkTime(ms, i18n.language, ui), says: [{ of: "text", text: workTimeWords(ms, t) }] }} />;
}

function AutomationsButton(props: StripCardProps) {
  const { automations } = useAutomationsBeside(props.task);
  return <StripButton {...props} figure={automations && automationFigure(automations.filter(({ automation }) => isFailing(automation)).length,
    automations.filter(({ working }) => working).length)} />;
}

function ChangesButton(props: StripCardProps) {
  const { task } = props;
  const { taskTree, project: taskProject } = useBesideScope(task, CHANGES_TAB);
  const { data } = useChangeHistorySummary({ taskTree, taskProject }, useTaskChangeVersion(task));
  const lines = useMemo(() => historyLines(data?.latest ?? []), [data]), unread = lines.filter(isUnread).length;
  return <StripButton {...props} figure={data && unreadFigure(unread, unread === lines.length && data.settings > lines.length)} />;
}

function GroupButton(props: StripCardProps) {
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
  onOpen: (key: OverviewCardKey, event: MouseEvent<HTMLButtonElement>) => void;
}) {
  return <div data-inbox-right-strip-widgets aria-busy={busy || undefined} inert={busy}>
    {task && widgets.map((card) => <StripCard key={`${task} ${card.key}`} task={task} card={card}
      fresh={!busy && card.key === "artifacts" ? fresh(card.key) : 0} peek={peek} busy={busy} onOpen={onOpen} />)}
  </div>;
}

const TONE = {
  ng: "text-(--sent-back)", turn: "text-turn", working: "text-working", unread: "text-accent", done: "text-done",
} as const satisfies Record<NonNullable<Figure["tone"]>, string>;

/** A button that carries a figure: the icon over it, from the top of a taller cell. */
const FIGURE_CELL = "h-(--layout-strip-cell-h) flex-col justify-start gap-0.5 pt-1.5";

export function StripButton({ card, figure, fresh = 0, peek, busy, onOpen }: StripButtonProps & { figure?: Figure }) {
  const { t } = useTranslation("ui");
  const shown = busy ? undefined : figure, arrived = formatBadgeCount(fresh);
  const label = [countedLabel(card, shown, t), arrived && t("inbox.strip.fresh", { n: arrived })].filter(Boolean).join(shown ? " · " : " ");
  const tone = shown?.tone, colour = tone && TONE[tone];
  return <Button type="button" variant="quiet" size="icon" data-inbox-strip-card={card.key} data-tone={tone}
    className={cn("relative", figure && FIGURE_CELL)} onClick={(event) => onOpen(card.key, event)}
    aria-label={label} aria-expanded={peek} aria-controls="inbox-right-panel" tabIndex={peek ? -1 : undefined} {...inboxTip(label, "left")}>
    <Icon name={card.key === "checklist" && tone === "ng" ? CHECK_MARK.ng : card.icon} className={colour} />
    {figure && <span aria-hidden="true" data-strip-figure className={cn("text-center text-micro font-medium whitespace-nowrap tabular-nums", colour ?? "text-muted")}>{shown?.value}</span>}
    {arrived && <NewDot aria-hidden="true" className="absolute end-1 top-1.25 size-1.25" />}
  </Button>;
}
