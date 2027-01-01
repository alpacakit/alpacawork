import { useId, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { DisclosureBody } from "@/components/ui/disclosure";
import { FilterButton } from "@/components/ui/filter-button";
import { FilterMenu } from "@/components/ui/filter-menu";
import { GearButton } from "@/components/ui/gear-button";
import { Icon } from "@/components/ui/icon";
import { ROW_COVER } from "@/components/ui/list-row";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TONE, taskLook, useTaskLook } from "@/components/ui/tone";
import type { Task } from "@/data/types";
import { useWorkspaceSelector } from "@/data/workspace-store";
import { offRow } from "@/domain/automations";
import { tokenText } from "@/domain/tokens";
import { useReadAutomation } from "@/features/inbox/automation-tab";
import { openAutomationCalendar, openAutomations, openListedAutomation } from "@/features/inbox/state";
import { inboxTip } from "@/features/inbox/ui/tooltip";
import { SectionHead } from "@/features/tree/SectionHead";
import { deviceValue, useDeviceValue } from "@/lib/device-storage";
import { preloadOnIntent } from "@/lib/lazy-surface";
import { useListMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { useNow } from "@/state/clock";
import { automationAttention } from "./attention";
import { AutomationColumnExamples } from "./AutomationsEmpty";
import { useMadeTaskLook, useUpcoming } from "./data";
import type { AutomationFacts } from "./filters";
import { automationsFaceSurface, automationWindowSurface } from "./lazy";
import { GROUP_MARK, toggleAutomationGroup, useAutomationGroups, takesCalls } from "./list";
import type { ListedAutomation } from "./shape";
import { shownMarks, type RecentMark } from "./results";
import { NO_TASK } from "./RunResults";
import { statsDurationText } from "./words";

const DAY = 86_400_000;
const orders = ["id", "working"] as const;
export type Order = typeof orders[number];
const orderKept = deviceValue<Order>("alpacawork.automationOrder", { read: raw => orders.find(order => order === raw) ?? null, write: order => order }, "id");

/** An automation is at work while its run goes, and on until the task that run handed the work to is over. */
type ColumnRow = AutomationFacts & { working: boolean };
/** The tasks at work, and the automations that made them. */
const atWork = (tasks: readonly Task[]) => [...new Set(tasks.flatMap(task => taskLook(task).tone === "working" ? [task.id, ...task.madeBy ? [task.madeBy.automationId] : []] : []))].sort().join();

/** Every automation in view in its groups, as the task list's own column shows them, and what the list says of them together. */
export function useAutomationColumn() {
  const { groups, automations, failed, retry } = useAutomationGroups();
  const order = useDeviceValue(orderKept);
  const working = useWorkspaceSelector(data => atWork(data.tasks));
  const ordered = useMemo(() => {
    const going = new Set(working.split(","));
    return groups.map(group => {
      const rows = group.rows.map((item): ColumnRow => {
        const { id, recent } = item.automation;
        return { ...item, working: going.has(id) || !!recent && (recent.running || recent.asked.some(task => going.has(task))) };
      });
      return { ...group, rows: order === "id" ? rows : rows.sort((a, b) => Number(b.working) - Number(a.working)) };
    });
  }, [groups, working, order]);
  return { groups: automations && ordered, order, unread: !!automations?.some(automation => automation.results.unread > 0), failed, retry };
}

/** What acts on the whole list of automations: its calendar, its order and its own screen. `beside` the list's tabs, the calendar is its icon alone and the order gives way. */
export function AutomationListTools({ order, sortable, beside, short, className }: {
  order: Order; sortable: boolean;
  /** In a row with other things: the calendar is its icon alone. */
  beside: boolean;
  /** The sort says only what is chosen. */
  short?: boolean; className?: string;
}) {
  const { t } = useTranslation("automations");
  const calendar = t("calendar.title");
  return <div data-automation-list-tools className={cn("flex min-w-0 items-center gap-1", className)}>
    <Button variant="quiet" size={beside ? "icon" : undefined} data-automation-calendar-open className={beside ? undefined : "-ms-3 me-auto"}
      onClick={() => openAutomationCalendar()} {...beside && { "aria-label": calendar, ...inboxTip(calendar) }}>
      <Icon name="calendar" className="size-4" />{!beside && calendar}
    </Button>
    {/* Nothing to sort keeps its place, so the row is laid out alike before and after the automations are read. */}
    <FilterMenu name="automation-order" label={t("list.order.label")} current={order} active={false} short={short} className={cn("flex-initial", !sortable && "invisible")}
      choices={orders.map(value => ({ value, name: t(`list.order.${value}`), whole: true }))} onChange={value => orderKept.set(value)} />
    <GearButton data-automations-open-screen label={t("openScreen")} {...preloadOnIntent(automationsFaceSurface)} onClick={openAutomations} />
  </div>;
}

/** The room the tools take in a shared row whichever order is chosen, unseen: choosing one never moves the row's parts to other lines. */
export function AutomationListToolsRoom({ className }: { className?: string }) {
  const { t } = useTranslation("automations");
  return <div aria-hidden className={cn("invisible flex min-w-0 items-center gap-1", className)}>
    <Button variant="quiet" size="icon" />
    <div className="grid min-w-0 grid-cols-[minmax(0,auto)]">
      {orders.map(value => <FilterButton key={value} active={false} value={t(`list.order.${value}`)} className="min-w-0 [grid-area:1/1]" />)}
    </div>
    <Button variant="quiet" size="icon" />
  </div>;
}

/** The automations in the task list's column: what each is doing now, when it moves next and how its last runs went. */
export function AutomationList({ groups, failed, retry }: Pick<ReturnType<typeof useAutomationColumn>, "groups" | "failed" | "retry">) {
  const { t } = useTranslation("automations");
  const list = useRef<HTMLElement>(null);
  useListMotion(list, [groups]);
  if (!groups) return failed ? <ReadFailure size="region" className="px-pane" what={t("list.failed")} error={failed} retry={retry} />
    : <RegionSkeleton shape="rows" />;
  return <section ref={list} data-inbox-section="automations" className="relative">
    {!groups.length && <div className="px-pane">
      <p className="m-0 py-3 text-xs text-soft">{t("list.none")}</p>
      <AutomationColumnExamples />
    </div>}
    <div className="flex flex-col gap-6">
      {groups.map(({ group, rows, open }) => <section key={group} data-automation-group={group}>
        <SectionHead id={group} variant="quiet" name={t(`group.${group}`)} mark={GROUP_MARK[group]} count={rows.length} open={open} onToggle={() => toggleAutomationGroup(group, open)} />
        <DisclosureBody open={open} release>
          <ul data-inbox-rows="automations" className="flex list-none flex-col gap-0.5 p-0 pt-0.5">
            {rows.map(item => <AutomationColumnRow key={item.automation.id} item={item} />)}
          </ul>
        </DisclosureBody>
      </section>)}
    </div>
  </section>;
}

/** One automation in the task list's frame (inbox/TaskRow): its name and when, then its state only where it is not simply well, and how its last runs went. */
function AutomationColumnRow({ item }: { item: ColumnRow }) {
  const { t } = useTranslation("automations"), { t: treeT } = useTranslation("tree");
  const { automation, label, working } = item;
  const selected = useReadAutomation() === automation.id;
  const metaId = useId(), timeId = useId(), now = useNow();
  const upcoming = useUpcoming(automation, automation.enabled), last = automation.lastRun?.at;
  const span = (ms: number) => ms >= 2 * DAY ? t("list.days", { count: Math.round(ms / DAY) }) : statsDurationText(Math.max(60_000, ms), t, treeT);
  const time = working && last ? span(now - Date.parse(last)) : !automation.enabled ? null
    : upcoming ? t("list.in", { time: span(Date.parse(upcoming) - now) }) : last ? t("list.ago", { time: span(now - Date.parse(last)) }) : null;
  const { stats, recent, results, pendingSignal } = automation;
  const usual = pendingSignal ? t("list.waiting", { calls: pendingSignal.count })
    : automation.enabled && stats && stats.calls > 0 && stats.durationMs > 0 && !takesCalls(item)
    ? [t("list.usually", { time: statsDurationText(stats.durationMs / stats.calls, t, treeT) }),
      stats.tokens > 0 && t("stats.tokenCount", { tokens: tokenText(Math.round(stats.tokens / stats.calls)) })].filter(Boolean).join(t("join")) : null;
  return <li data-row={automation.id} data-motion-key={automation.id} data-picked={selected || undefined} {...offRow(automation, selected)} className="relative isolate px-pane py-2">
    <div className="flex min-w-0 items-baseline gap-3">
      <button type="button" data-inbox-line-open aria-current={selected || undefined} aria-describedby={`${metaId} ${timeId}`}
        {...preloadOnIntent(automationWindowSurface)} onClick={() => openListedAutomation(automation.id)}
        className={cn("min-w-0 flex-1 cursor-pointer truncate text-left", ROW_COVER)}>
        <span data-inbox-row-title data-unread={results.unread > 0 || undefined} dir="auto">{automation.name}</span>
      </button>
      {time && <span id={timeId} data-inbox-row-time className={cn("flex-none text-xs tabular-nums", working && "text-working")}>{time}</span>}
    </div>
    <div id={metaId} data-inbox-row-meta className="mt-0.5 flex min-w-0 items-center gap-x-3 text-xs tabular-nums">
      <StateWord automation={automation} />
      <span className="flex-none">{automation.id}</span>
      {label && <span className="min-w-0 truncate">{label}</span>}
      {usual && <span className="min-w-0 shrink-3 truncate" title={usual}>{usual}</span>}
      {recent && <RecentMarks by={recent.by} marks={shownMarks(recent, working)} />}
    </div>
  </li>;
}

/** Said only where the automation asks for a look, or the task it made last asks for the person. */
function StateWord({ automation }: { automation: ListedAutomation }) {
  const { t } = useTranslation("automations");
  const attention = automationAttention(automation), [task] = automation.results.latest?.tasks ?? [];
  const look = useTaskLook(useMadeTaskLook(task ?? { id: "", title: "", state: null }) ?? NO_TASK);
  if (attention) return <span data-automation-attention={attention.display.label} className={cn("flex-none font-medium", attention.display.color)}>{t(attention.display.label)}</span>;
  return look.tone === "turn" ? <span className={cn("flex-none font-medium", TONE.turn)}>{look.word}</span> : null;
}

type Recent = NonNullable<ListedAutomation["recent"]>;
/** How the last runs went, a mark each, the newest at the end; a mark stands for a day where a day holds many runs. */
function RecentMarks({ by, marks }: { by: Recent["by"]; marks: readonly RecentMark[] }) {
  const { t } = useTranslation("automations");
  if (!marks.length) return null;
  const said = t(`list.recent.${by}`, { count: by === "day" ? marks.filter(mark => mark !== "active").length : marks.length });
  return <span role="img" data-automation-recent={by} title={said} aria-label={`${said}${t("colon")}${marks.map(mark => t(`list.mark.${mark}`)).join(t("listJoin"))}`}
    className="ms-auto flex flex-none items-center gap-1 ps-1">
    {marks.map((mark, index) => <Mark key={index} mark={mark} age={marks.length - 1 - index} />)}
  </span>;
}

/** Something came of it, nothing did, or it was stopped. The empty one is told apart by its shape too: a row that is off has one colour. */
const DOT = { result: "bg-done", quiet: "border-[1.5px] border-soft", stopped: "bg-stopped" } as const;
function Mark({ mark, age }: { mark: RecentMark; age: number }) {
  if (mark === "active") return <Icon name="underway" aria-hidden="true" className="size-3 text-working" strokeWidth={3} />;
  if (mark === "failed" || mark === "recovered")
    return <Icon name="close" aria-hidden="true" className={cn("size-2.5", mark === "failed" ? "text-error" : "text-soft")} strokeWidth={4} />;
  return <span aria-hidden="true" style={{ opacity: 1 - age * .1 }}
    className={cn("size-1.5 rounded-full", DOT[mark])} />;
}

