import { memo, useMemo, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { CHECK_MARK } from "@/components/ui/check-look";
import { Icon } from "@/components/ui/icon";
import { workTimeWords } from "@/domain/work-time-words";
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
import { useOnlyThisTask } from "./OnlyThisTask";
import { groupOfCard } from "./overview-layout";
import { cardLabel, stripButtonLabel, type Widget } from "./RightPanel";
import type { InboxSectionKey } from "./state";
import { runFigure, shortWorkTime, unreadFigure, type Figure, type FigureWord } from "./strip-figure";
import { inboxTip } from "./ui/tooltip";

type FigureOf = (task: string, card: Widget) => Figure | undefined;
/** Most cards' figures come with their records; what a card reads itself, the strip reads the same way. */
const useCardFigure: FigureOf = (_task, card) => card.figure;

const useStatsFigure: FigureOf = (task) => {
  const { t } = useTranslation("tree"), { i18n } = useTranslation();
  const stats = useTaskRunStats(task, "self").query.data?.stats;
  const ms = useLiveWorkTime(stats?.ms ?? 0, stats?.runningSince ?? NEVER);
  return stats && { value: shortWorkTime(ms, i18n.language), says: [{ text: workTimeWords(ms, t) }] };
};
const NEVER: readonly number[] = [];

const useAutomationsFigure: FigureOf = (task) => {
  const { latestRuns } = useAutomationsBeside(task, useOnlyThisTask("automations"));
  return latestRuns && runFigure(latestRuns);
};

const useChangesFigure: FigureOf = (task) => {
  const project = useViewStore((state) => state.project), only = useOnlyThisTask(CHANGES_TAB);
  const { data } = useChangeHistorySummary(only ? { taskTree: task } : { project }, useTaskChangeVersion(task));
  const lines = useMemo(() => historyLines(data?.latest ?? []), [data]), unread = lines.filter(isUnread).length;
  return data && unreadFigure(unread, unread === lines.length && data.settings > lines.length);
};

const useGroupFigure: FigureOf = (task, card) => {
  const { lines, more } = useGroupDay(task, groupOfCard(card.key)!);
  return lines && unreadFigure(lines.filter(isUnread).length, more);
};

const figureOf = (key: InboxSectionKey): FigureOf =>
  groupOfCard(key) !== undefined ? useGroupFigure
    : key === "stats" ? useStatsFigure
    : key === "automations" ? useAutomationsFigure
    : key === "changes" ? useChangesFigure
    : useCardFigure;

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
    {task && widgets.map((card) => <StripButton key={card.key} task={task} card={card} useFigure={figureOf(card.key)}
      fresh={busy ? 0 : fresh(card.key)} peek={peek} busy={busy} onOpen={onOpen} />)}
  </div>;
}

const TONE = {
  ng: "text-(--sent-back)", turn: "text-turn", working: "text-working", unread: "text-accent", done: "text-done",
} as const satisfies Record<NonNullable<Figure["tone"]>, string>;

/** A button that carries a figure: the icon over it, from the top of a taller cell. */
const FIGURE_CELL = "h-(--layout-strip-cell-h) flex-col justify-start gap-0.5 pt-1.5";

const StripButton = memo(function StripButton({ task, card, useFigure, fresh, peek, busy, onOpen }: {
  task: string; card: Widget; useFigure: FigureOf; fresh: number; peek: boolean; busy: boolean;
  onOpen: (key: InboxSectionKey, event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const { t } = useTranslation("ui");
  const figure = useFigure(task, card), shown = busy ? undefined : figure;
  const words = (word: FigureWord) => {
    if ("text" in word) return word.text;
    const { n } = word;
    switch (word.of) {
      case "failed": return t("inbox.strip.failed", { n });
      case "turn": return t("inbox.strip.turn", { n });
      case "waitsFor": return t("inbox.strip.waitsFor", { n });
      case "failedRuns": return t("inbox.strip.failedRuns", { n });
      case "running": return t("inbox.strip.running", { n });
      case "unread": return t("inbox.strip.unread", { n });
    }
  };
  const arrived = formatBadgeCount(fresh);
  const says = [...shown?.says.map(words) ?? [], ...arrived ? [t("inbox.strip.fresh", { n: arrived })] : []];
  const label = [busy ? cardLabel(card, t) : stripButtonLabel(card, t), says.join(" · ")].filter(Boolean).join(" ");
  const tone = shown?.tone, colour = tone && TONE[tone];
  return <Button type="button" variant="quiet" size="icon" data-inbox-strip-card={card.key} data-tone={tone}
    className={cn("relative", figure && FIGURE_CELL)} onClick={(event) => onOpen(card.key, event)}
    aria-label={label} aria-expanded={peek} aria-controls="inbox-right-panel" tabIndex={peek ? -1 : undefined} {...inboxTip(label, "left")}>
    <Icon name={card.key === "checklist" && tone === "ng" ? CHECK_MARK.ng : card.icon} className={colour} />
    {figure && <span aria-hidden="true" data-strip-figure className={cn("text-center text-micro font-medium whitespace-nowrap tabular-nums", colour ?? "text-muted")}>{shown?.value}</span>}
    {arrived && <span aria-hidden="true" data-strip-fresh className="absolute end-0 top-0 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-micro font-medium text-on-accent tabular-nums">{arrived}</span>}
  </Button>;
});
