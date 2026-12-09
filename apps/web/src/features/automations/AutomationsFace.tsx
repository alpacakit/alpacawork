import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Message } from "@/components/ui/message";
import { PendingRegion, ReadFailure } from "@/components/ui/loadable";
import { TAB, TAB_ROW, TabLabel, TabMarker } from "@/components/ui/tabs";
import { TaskId } from "@/components/ui/task-id";
import { cn } from "@/lib/utils";
import { groupOf, type AutomationGroup } from "@/domain/automations";
import { formatClock, formatLogTime } from "@/domain/time";
import { useNow } from "@/state/clock";
import { useNarrow, useViewStore } from "@/state/view-store";
import { useListNavigationSource } from "@/features/tree/list-navigation";
import { RowLines, RowLineTitle } from "@/features/tree/RowLines";
import { SectionHead } from "@/features/tree/SectionHead";
import { attentionOf, useAllRuns, useAutomationsInView, useUpcoming } from "./data";
import { AutomationMark } from "./AutomationMark";
import { RunDays } from "./RunDays";
import { openAutomation, showAutomationsTab } from "./open";
import type { AutomationsPlace } from "./place";
import type { Automation, Run } from "./shape";
import { nextText, outcomeWord, runLine, whenText } from "./words";
import { RunTasks } from "./RunParts";

export function AutomationsFace({ place }: { place: AutomationsPlace }) {
  const { t } = useTranslation("automations");
  return <section data-automations data-list-scroll aria-label={t("list.title")}
    className="@container scroll-pb-(--list-foot) pane-scroll flex min-h-0 flex-1 flex-col overflow-auto px-6 pt-2 pb-(--list-foot) narrow:px-3">
    <div className="max-w-[1180px]">
      <div role="group" aria-label={t("list.views")} className={cn(TAB_ROW, "-mx-1 mb-2 py-1.5 narrow:py-2")}>
        <TabMarker current='[aria-current="page"]' />
        <button type="button" data-automations-tab="list" aria-current={place.tab === "list" ? "page" : undefined}
          onClick={() => showAutomationsTab("list")} className={TAB}><TabLabel>{t("list.tabList")}</TabLabel></button>
        <button type="button" data-automations-tab="runs" aria-current={place.tab === "runs" ? "page" : undefined}
          onClick={() => showAutomationsTab("runs")} className={TAB}><TabLabel>{t("reader:entries.history")}</TabLabel></button>
      </div>
      {place.tab === "runs" ? <AllRuns /> : <AutomationTable />}
    </div>
  </section>;
}

const GROUP_MARK = { attention: "bg-turn", on: "bg-working", rest: "bg-muted" } as const;

function AutomationTable() {
  const { t } = useTranslation("automations");
  const { automations, failed, retry } = useAutomationsInView();
  const selected = useViewStore(state => state.automation?.id ?? null);
  const [closed, setClosed] = useState<Partial<Record<AutomationGroup, boolean>>>({});
  const groups = useMemo(() => {
    const by: Record<AutomationGroup, Automation[]> = { attention: [], on: [], rest: [] };
    for (const automation of automations ?? []) by[groupOf(automation)].push(automation);
    return by;
  }, [automations]);
  const ids = useMemo(() => (["attention", "on", "rest"] as const).flatMap(group =>
    closed[group] ? [] : groups[group].map(automation => automation.id)), [groups, closed]);
  useListNavigationSource(useMemo(() => ({ ids, open: openAutomation }), [ids]));
  if (failed && !automations) return <ReadFailure what={t("list.failed")} error={failed} retry={retry} />;
  if (!automations) return <PendingRegion pending shape="time" />;
  if (!automations.length) return <Message tone="empty" size="region" title={t("list.empty")} />;
  return <div data-automation-table>
    {(["attention", "on", "rest"] as const).filter(group => groups[group].length > 0).map((group, at) =>
      <section key={group} data-automation-group={group}>
        <SectionHead id={group} first={at === 0} name={t(`group.${group}`)} count={groups[group].length}
          mark={GROUP_MARK[group]} open={!closed[group]} onToggle={() => setClosed(previous => ({ ...previous, [group]: !previous[group] }))} />
        {!closed[group] && <ul className="m-0 list-none p-0">
          {groups[group].map(automation => <AutomationRow key={automation.id} automation={automation} open={automation.id === selected} />)}
        </ul>}
      </section>)}
  </div>;
}

function AutomationRow({ automation, open }: { automation: Automation; open: boolean }) {
  const { t } = useTranslation("automations");
  const narrow = useNarrow();
  const { when, limits } = (automation.live ?? automation.latest).facts;
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => { if (open) row.current?.scrollIntoView({ block: "nearest" }); }, [open]);
  const press = (content: ReactNode, layout: string, describedBy?: string) => <button type="button"
    data-automation-open={automation.id} aria-describedby={describedBy} onClick={() => openAutomation(automation.id)}
    className={cn(layout, "after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring")}>
    {content}
  </button>;
  const id = <TaskId id={automation.id} className="flex-none text-xs text-muted tabular-nums" />;
  const mark = <AutomationMark automation={automation} />;
  return <li ref={row} data-automation-row={automation.id} aria-current={open ? "true" : undefined}
    className="relative border-b border-rule hover:bg-row-hover aria-[current=true]:bg-row-picked">
    {narrow ? <RowLines title={press} name={<RowLineTitle>{automation.name}</RowLineTitle>}>
      {id}{mark}<span aria-hidden className="ms-auto w-0 text-sm">{"\u200b"}</span><LastRun automation={automation} />
    </RowLines> : <div className="grid h-8 grid-cols-[minmax(0,3fr)_minmax(0,2fr)_minmax(0,2fr)] items-center gap-x-4 pr-2 pl-list-text">
      {press(<>{id}<span dir="auto" className="min-w-0 truncate">{automation.name}</span>{mark}</>, "flex min-w-0 items-baseline gap-1.5 text-start text-base")}
      <span className="truncate text-sm text-muted">{whenText(t, when, limits.timezone, true)}</span>
      <LastRun automation={automation} />
    </div>}
  </li>;
}

function LastRun({ automation }: { automation: Automation }) {
  const { t, i18n } = useTranslation("automations");
  const now = new Date(useNow());
  const last = automation.lastRun;
  const attention = attentionOf(automation);
  const going = last?.state === "running" || last?.state === "waiting";
  const failure = !going && (attention?.kind === "failed" || attention?.kind === "disabled") ? attention : null;
  const upcoming = useUpcoming(automation, automation.enabled);
  return <span data-automation-last className="min-w-0 truncate text-sm text-muted tabular-nums narrow:text-xs">
    {failure ? <><span className="font-semibold text-error">{t("runs.state.failed")}</span> {formatLogTime(failure.at, i18n.language)}</>
      : automation.enabled && upcoming && !going ? nextText(t, upcoming, now, i18n.language)
      : last ? <>{outcomeWord(t, last)} {formatLogTime(last.at, i18n.language)}</> : "—"}
  </span>;
}

function AllRuns() {
  const { t } = useTranslation("automations");
  const { automations } = useAutomationsInView();
  const project = useViewStore(state => state.project);
  const runs = useAllRuns(useMemo(() => project === null ? null : (automations ?? []).map(automation => automation.id), [project, automations]));
  const named = new Map((automations ?? []).map(automation => [automation.id, automation]));
  const shown = (runs.data ?? []).filter(run => named.has(run.automationId));
  return <div data-automation-runs-all>
    {runs.error && !runs.data ? <ReadFailure what={t("runs.failed")} error={runs.error} retry={() => runs.refetch()} />
      : !runs.data || !automations ? <PendingRegion pending shape="reports" />
      : !shown.length ? <Message tone="empty" size="line" title={t("runs.empty")} />
      : <RunDays runs={shown} row={run => <AllRunsLine run={run} automation={named.get(run.automationId)!} />} />}
  </div>;
}

function AllRunsLine({ run, automation }: { run: Run; automation: Automation }) {
  const { t } = useTranslation("automations");
  return <li data-automation-run={`${run.automationId}:${run.number}`}
    className="relative grid grid-cols-[3.5rem_minmax(0,14rem)_auto_minmax(0,1fr)] items-baseline gap-x-3 border-b border-rule py-2 text-sm hover:bg-row-hover narrow:grid-cols-[3rem_minmax(0,1fr)_auto] narrow:py-2.5">
    <span className="tabular-nums">{formatClock(run.at)}</span>
    <button type="button" onClick={() => openAutomation(run.automationId, "log")} className="min-w-0 truncate text-start after:absolute after:inset-0 after:content-['']">
      <TaskId id={automation.id} className="text-xs text-muted tabular-nums" /> {automation.name}</button>
    <span className={cn("text-xs", run.state === "failed" ? "font-semibold text-error" : "text-muted")}>{outcomeWord(t, run)}</span>
    <span className={cn("min-w-0 narrow:col-start-2 narrow:col-end-4", run.state === "skipped" && "text-muted")}>
      {runLine(t, run)}<RunTasks run={run} />
    </span>
  </li>;
}
