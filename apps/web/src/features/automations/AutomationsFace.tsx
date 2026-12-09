import { lazy, Suspense, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { usePersonalSettings } from "@/data/personal-settings";
import { Message } from "@/components/ui/message";
import { PendingRegion, ReadFailure } from "@/components/ui/loadable";
import { TAB, TAB_ROW, TabLabel, TabMarker } from "@/components/ui/tabs";
import { TaskId } from "@/components/ui/task-id";
import { cn } from "@/lib/utils";
import { automationAttention } from "./attention";
import { toggleAutomationGroup, useAutomationListLayout } from "./list";
import { ENTRY_ROW } from "@/features/reader/EntryFace";
import { formatClock, formatLogTime } from "@/domain/time";
import { useNow } from "@/state/clock";
import { useNarrow, useViewStore } from "@/state/view-store";
import { RowLines, RowLineTitle } from "@/features/tree/RowLines";
import { SECTION_MARK, SectionHead } from "@/features/tree/SectionHead";
import { useAllRuns, useAutomationsInView, useUpcoming } from "./data";
import { AttentionLabel, AutomationMark, BuiltinMark } from "./AutomationMark";
import { RunDays } from "./RunDays";
import { openAutomation, showAutomationsTab } from "./open";
import type { AutomationsPlace } from "./place";
import type { Automation, Run } from "./shape";
import { nextText, outcomeWord, runLine, whenText } from "./words";
import { RunTasks } from "./RunParts";

const AutomationCalendar = lazy(() => import("./AutomationCalendar"));

const AUTOMATION_GROUP_MARK = { attention: SECTION_MARK.error, on: SECTION_MARK.working, rest: SECTION_MARK.muted };

export function AutomationsFace({ place }: { place: AutomationsPlace }) {
  const { t } = useTranslation("automations");
  return <section data-automations data-list-scroll aria-label={t("list.title")}
    className="@container scroll-pb-(--list-foot) pane-scroll flex min-h-0 flex-1 flex-col overflow-auto px-6 pt-2 pb-(--list-foot) narrow:px-3">
    <div className="max-w-[1180px]">
      <div role="group" aria-label={t("list.views")} className={cn(TAB_ROW, ENTRY_ROW, "mb-2")}>
        <TabMarker current='[aria-current="page"]' />
        <button type="button" data-automations-tab="list" aria-current={place.tab === "list" ? "page" : undefined}
          onClick={() => showAutomationsTab("list")} className={TAB}><TabLabel>{t("list.tabList")}</TabLabel></button>
        <button type="button" data-automations-tab="calendar" aria-current={place.tab === "calendar" ? "page" : undefined}
          onClick={() => showAutomationsTab("calendar")} className={TAB}><TabLabel>{t("calendar.title")}</TabLabel></button>
        <button type="button" data-automations-tab="runs" aria-current={place.tab === "runs" ? "page" : undefined}
          onClick={() => showAutomationsTab("runs")} className={TAB}><TabLabel>{t("reader:entries.history")}</TabLabel></button>
      </div>
      {place.tab === "calendar" ? <Suspense fallback={<PendingRegion pending shape="time" />}><AutomationCalendar /></Suspense>
        : place.tab === "runs" ? <AllRuns /> : <AutomationTable />}
    </div>
  </section>;
}

function AutomationTable() {
  const { t } = useTranslation("automations");
  const { automations, failed, retry, groups } = useAutomationListLayout();
  const selected = useViewStore(state => state.automation?.id ?? null);
  if (failed && !automations) return <ReadFailure what={t("list.failed")} error={failed} retry={retry} />;
  if (!automations) return <PendingRegion pending shape="time" />;
  if (!automations.length) return <Message tone="empty" size="region" title={t("list.empty")} />;
  return <div data-automation-table>
    {automations.some(automation => automation.builtin) && <BuiltinNotice />}
    {groups.map(({ group, rows, open }, at) =>
      <section key={group} data-automation-group={group}>
        <SectionHead id={group} first={at === 0} name={t(`group.${group}`)} count={rows.length}
          mark={AUTOMATION_GROUP_MARK[group]} open={open} onToggle={() => toggleAutomationGroup(group, open)} />
        {open && <ul className="m-0 list-none p-0">
          {rows.map(automation => <AutomationRow key={automation.id} automation={automation} open={automation.id === selected} />)}
        </ul>}
      </section>)}
  </div>;
}

function BuiltinNotice() {
  const { t } = useTranslation("automations");
  const seen = usePersonalSettings(state => state.values["automations.builtinNoticeSeen"]);
  const fresh = usePersonalSettings(state => state.fresh);
  const save = usePersonalSettings(state => state.save);
  return seen === false && <Message data-automation-builtin-notice tone="info" size="band" className="mb-3 rounded-md"
    title={t("builtin.notice")} action={{ label: t("builtin.dismiss"), disabled: !fresh,
      run: () => { void save("automations.builtinNoticeSeen", true); } }} />;
}

function AutomationRow({ automation, open }: { automation: Automation; open: boolean }) {
  const { t } = useTranslation("automations");
  const narrow = useNarrow();
  const { when, limits } = (automation.live ?? automation.latest).facts;
  const attention = automationAttention(automation);
  const state = automation.lastRun?.state;
  const going = state === "running" || state === "waiting";
  const status = attention?.band && !going ? attention : null;
  const row = useRef<HTMLLIElement>(null);
  // On a phone the reader covers the list; keep the list where the person left it behind the sheet.
  useEffect(() => { if (open && !narrow) row.current?.scrollIntoView({ block: "nearest" }); }, [open, narrow]);
  const press = (content: ReactNode, layout: string, describedBy?: string) => <button type="button"
    data-automation-open={automation.id} aria-describedby={describedBy} onClick={() => openAutomation(automation.id)}
    className={cn(layout, "after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring")}>
    {content}
  </button>;
  const id = <TaskId id={automation.id} className="flex-none text-xs text-muted tabular-nums" />;
  const mark = <AutomationMark automation={automation} showingAttention={!!status} />;
  const builtin = automation.builtin && <BuiltinMark />;
  const last = <LastRun automation={automation} status={status} going={going} />;
  return <li ref={row} data-automation-row={automation.id} aria-current={open ? "true" : undefined}
    className="relative border-b border-rule hover:bg-row-hover aria-[current=true]:bg-row-picked">
    {narrow ? <RowLines title={press} name={<RowLineTitle>{automation.name}</RowLineTitle>}>
      {id}{builtin}{mark}<span aria-hidden className="ms-auto w-0 text-sm">{"\u200b"}</span>{last}
    </RowLines> : <div className="grid h-8 grid-cols-[minmax(0,3fr)_minmax(0,2fr)_minmax(0,2fr)] items-center gap-x-4 pr-2 pl-list-text">
      <div className="flex min-w-0 items-baseline gap-1.5">
        {press(<>{id}<span dir="auto" className="min-w-0 truncate">{automation.name}</span></>, "flex min-w-0 items-baseline gap-1.5 text-start text-base")}
        {builtin}{mark}
      </div>
      <span className="truncate text-sm text-muted">{whenText(t, when, limits.timezone, true)}</span>
      {last}
    </div>}
  </li>;
}

function LastRun({ automation, status, going }: { automation: Automation; status: ReturnType<typeof automationAttention>; going: boolean }) {
  const { t, i18n } = useTranslation("automations");
  const now = new Date(useNow());
  const last = automation.lastRun;
  const upcoming = useUpcoming(automation, automation.enabled);
  return <span data-automation-last className="min-w-0 truncate text-sm text-muted tabular-nums narrow:text-xs">
    {automation.disabledReason === "ai_unavailable" ? <span data-automation-builtin-off>{t("reason.builtinAiUnavailable")}</span>
      : status ? <AttentionLabel attention={status} />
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
