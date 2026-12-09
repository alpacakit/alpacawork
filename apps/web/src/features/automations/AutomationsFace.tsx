import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { usePersonalSettings } from "@/data/personal-settings";
import { Icon } from "@/components/ui/icon";
import { Message } from "@/components/ui/message";
import { PendingRegion, ReadFailure } from "@/components/ui/loadable";
import { TAB, TAB_ROW, TabLabel, TabMarker } from "@/components/ui/tabs";
import { Tag } from "@/components/ui/tag";
import { TaskId } from "@/components/ui/task-id";
import { createsTasks, triggerCategory, type TriggerCategory } from "@/domain/automations";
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
import { nextText, outcomeWord, runLine, runWeight, whenText } from "./words";
import { RunTasks } from "./RunParts";

const AutomationCalendar = lazy(() => import("./AutomationCalendar"));

const AUTOMATION_GROUP_MARK = { attention: SECTION_MARK.error, on: SECTION_MARK.working, rest: SECTION_MARK.muted };
type ListCategory = "all" | TriggerCategory;
type AllRunsFilter = "ran" | "failed" | "tasks" | "all";

export function AutomationsFace({ place }: { place: AutomationsPlace }) {
  const { t } = useTranslation("automations");
  const isRuns = place.tab === "runs";
  return <section data-automations data-list-scroll aria-label={t("list.title")}
    className="@container scroll-pb-(--list-foot) pane-scroll flex min-h-0 flex-1 flex-col overflow-auto px-6 pt-2 pb-(--list-foot) narrow:px-3">
    <div className="max-w-[1180px] pb-32">
      <div role="group" aria-label={t("list.views")} className={cn(TAB_ROW, ENTRY_ROW, "mb-2")}>
        <TabMarker current='[aria-current="page"]' />
        <button type="button" data-automations-tab="list" aria-current={!isRuns ? "page" : undefined}
          onClick={() => showAutomationsTab("list")} className={TAB}><TabLabel>{t("list.tabList")}</TabLabel></button>
        <button type="button" data-automations-tab="runs" aria-current={isRuns ? "page" : undefined}
          onClick={() => showAutomationsTab("runs")} className={TAB}><TabLabel>{t("reader:entries.history")}</TabLabel></button>
      </div>
      {isRuns ? <AllRuns /> : <AutomationDirectory calendar={place.tab === "calendar"} />}
    </div>
  </section>;
}

function AutomationDirectory({ calendar }: { calendar: boolean }) {
  const { t } = useTranslation("automations");
  const { automations, failed, retry, groups } = useAutomationListLayout();
  const selected = useViewStore(state => state.automation?.id ?? null);
  const [category, setCategory] = useState<ListCategory>(() => calendar ? "schedule" : "all");
  const [tasksOnly, setTasksOnly] = useState(false);
  const [query, setQuery] = useState("");
  const activeCategory: ListCategory = calendar ? "schedule" : category;

  const counts = useMemo(() => {
    const all = automations ?? [];
    const by: Record<ListCategory, number> = { all: all.length, schedule: 0, task: 0, signal: 0 };
    let taskMakers = 0;
    for (const item of all) {
      by[triggerCategory((item.live ?? item.latest).facts.when.event)]++;
      if (createsTasks(item)) taskMakers++;
    }
    return { by, taskMakers };
  }, [automations]);

  const filteredGroups = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return groups.map(group => ({
      ...group,
      rows: group.rows.filter(item => {
        const version = item.live ?? item.latest;
        if (activeCategory !== "all" && triggerCategory(version.facts.when.event) !== activeCategory) return false;
        if (tasksOnly && !createsTasks(item)) return false;
        if (needle) {
          const trigger = triggerLabel(t, item).toLowerCase();
          if (!item.name.toLowerCase().includes(needle) && !item.id.toLowerCase().includes(needle) && !trigger.includes(needle)) return false;
        }
        return true;
      }),
    })).filter(group => group.rows.length > 0);
  }, [activeCategory, groups, query, t, tasksOnly]);

  const selectCategory = (next: ListCategory) => {
    setCategory(next);
    if (calendar && next !== "schedule") showAutomationsTab("list");
  };

  if (failed && !automations) return <ReadFailure what={t("list.failed")} error={failed} retry={retry} />;
  if (!automations) return <PendingRegion pending shape="time" />;
  if (!automations.length) return <Message tone="empty" size="region" title={t("list.empty")} />;

  const filtering = activeCategory !== "all" || tasksOnly || query.trim().length > 0;
  return <div data-automation-table>
    {automations.some(automation => automation.builtin) && <BuiltinNotice />}
    <div data-automation-filters className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-2 border-b border-rule pb-2.5">
      <div role="group" aria-label={t("list.categoryLabel")} className="flex flex-wrap items-center gap-1">
        {(["all", "schedule", "task", "signal"] as const).map(key =>
          <button key={key} type="button" data-automation-category={key} aria-pressed={activeCategory === key}
            onClick={() => selectCategory(key)}
            className={cn("rounded-sm px-2 py-1 text-xs transition-colors narrow:min-h-9",
              activeCategory === key ? "bg-hover font-medium text-ink" : "text-muted hover:bg-row-hover hover:text-ink")}>
            {t(`list.category.${key}`)} <span className="tabular-nums opacity-75">{counts.by[key]}</span>
          </button>)}
      </div>
      {counts.taskMakers > 0 && !calendar && <button type="button" data-automation-filter-tasks aria-pressed={tasksOnly}
        onClick={() => setTasksOnly(!tasksOnly)}
        className={cn("rounded-sm border px-2 py-1 text-xs transition-colors narrow:min-h-9",
          tasksOnly ? "border-ink/30 bg-hover font-medium text-ink" : "border-line text-muted hover:bg-row-hover hover:text-ink")}>
        {t("list.createsTasks")} <span className="tabular-nums opacity-75">{counts.taskMakers}</span>
      </button>}
      {counts.by.schedule > 0 && (activeCategory === "schedule" || calendar) && <div role="group" aria-label={t("list.scheduleView")}
        className="flex items-center rounded-sm border border-line p-0.5 text-xs">
        <button type="button" data-schedule-view="list" aria-pressed={!calendar}
          onClick={() => showAutomationsTab("list")}
          className={cn("rounded-xs px-2 py-0.5 narrow:min-h-8", !calendar ? "bg-hover font-medium text-ink" : "text-muted hover:text-ink")}>
          {t("list.viewList")}
        </button>
        <button type="button" data-schedule-view="calendar" aria-pressed={calendar}
          onClick={() => showAutomationsTab("calendar")}
          className={cn("rounded-xs px-2 py-0.5 narrow:min-h-8", calendar ? "bg-hover font-medium text-ink" : "text-muted hover:text-ink")}>
          {t("calendar.title")}
        </button>
      </div>}
      {!calendar && <label className="relative ms-auto flex min-w-44 flex-1 items-center sm:max-w-60 narrow:w-full narrow:flex-none">
        <Icon name="search" aria-hidden="true" className="pointer-events-none absolute start-2 size-3.5 text-muted" />
        <input type="search" data-automation-search value={query} onChange={event => setQuery(event.currentTarget.value)}
          placeholder={t("list.searchPlaceholder")} aria-label={t("list.searchPlaceholder")}
          className="h-7 w-full rounded-sm border border-line bg-bg ps-7 pe-2 text-xs text-ink placeholder:text-muted focus:border-ring focus:outline-none narrow:h-9" />
      </label>}
    </div>

    {calendar ? <Suspense fallback={<PendingRegion pending shape="time" />}><AutomationCalendar /></Suspense>
      : !filteredGroups.length ? <Message tone="empty" size="region" title={t("list.noMatches")}
        secondary={filtering ? { label: t("list.clearFilters"), run: () => { setCategory("all"); setTasksOnly(false); setQuery(""); } } : undefined} />
      : <>
        <div aria-hidden="true" className="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)_minmax(0,2fr)] gap-x-4 border-b border-rule pb-1.5 pr-2 pl-list-text text-xs text-muted narrow:hidden">
          <span>{t("list.colName")}</span>
          <span>{t("list.colTrigger")}</span>
          <span>{t("list.colRecent")}</span>
        </div>
        {filteredGroups.map(({ group, rows, open }, at) =>
          <section key={group} data-automation-group={group}>
            <SectionHead id={group} first={at === 0} name={t(`group.${group}`)} count={rows.length}
              mark={AUTOMATION_GROUP_MARK[group]} open={open} onToggle={() => toggleAutomationGroup(group, open)} />
            {open && <ul className="m-0 list-none p-0">
              {rows.map(automation => <AutomationRow key={automation.id} automation={automation} open={automation.id === selected} />)}
            </ul>}
          </section>)}
      </>}
  </div>;
}

function BuiltinNotice() {
  const { t } = useTranslation("automations");
  const seen = usePersonalSettings(state => state.values["automations.builtinNoticeSeen"]);
  const fresh = usePersonalSettings(state => state.fresh);
  const save = usePersonalSettings(state => state.save);
  return seen === false && <Message data-automation-builtin-notice tone="info" size="band" className="mb-3"
    title={t("builtin.notice")} action={{ label: t("builtin.dismiss"), disabled: !fresh,
      run: () => { void save("automations.builtinNoticeSeen", true); } }} />;
}

function triggerLabel(t: ReturnType<typeof useTranslation<"automations">>["t"], automation: Automation): string {
  const { when, limits } = (automation.live ?? automation.latest).facts;
  if (triggerCategory(when.event) === "signal") return t(automation.hook.exists ? "trigger.signalHttp" : "trigger.signalCli");
  return whenText(t, when, limits.timezone, true);
}

function AutomationRow({ automation, open }: { automation: Automation; open: boolean }) {
  const { t } = useTranslation("automations");
  const narrow = useNarrow();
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
  const taskTag = createsTasks(automation) && <Tag data-automation-makes-tasks>{t("list.taskBadge")}</Tag>;
  const trigger = triggerLabel(t, automation);
  const last = <LastRun automation={automation} status={status} going={going} />;
  return <li ref={row} data-automation-row={automation.id} aria-current={open ? "true" : undefined}
    className="relative border-b border-rule hover:bg-row-hover aria-[current=true]:bg-row-picked">
    {narrow ? <RowLines title={press} name={<span className="flex min-w-0 flex-1 flex-col">
      <RowLineTitle>{automation.name}</RowLineTitle>
      <span className="mt-0.5 truncate text-xs text-muted">{trigger}</span>
    </span>}>
      {id}{builtin}{taskTag}{mark}<span aria-hidden className="ms-auto w-0 text-sm">{"\u200b"}</span>{last}
    </RowLines> : <div className="grid h-8 grid-cols-[minmax(0,3fr)_minmax(0,2fr)_minmax(0,2fr)] items-center gap-x-4 pr-2 pl-list-text">
      <div className="flex min-w-0 items-baseline gap-1.5">
        {press(<>{id}<span dir="auto" className="min-w-0 truncate">{automation.name}</span></>, "flex min-w-0 items-baseline gap-1.5 text-start text-base")}
        {builtin}{taskTag}{mark}
      </div>
      <span className="truncate text-sm text-muted">{trigger}</span>
      {last}
    </div>}
  </li>;
}

function LastRun({ automation, status, going }: { automation: Automation; status: ReturnType<typeof automationAttention>; going: boolean }) {
  const { t, i18n } = useTranslation("automations");
  const now = new Date(useNow());
  const last = automation.lastRun;
  const upcoming = useUpcoming(automation, automation.enabled);
  const day = automation.day;
  const dayParts: string[] = [];
  if (day) {
    if (day.tasks > 0) dayParts.push(t("list.dayTasks", { count: day.tasks }));
    if (day.done > 0) dayParts.push(t("list.dayDone", { count: day.done }));
    else if (day.skipped > 0 && !upcoming) dayParts.push(t("list.daySkipped", { count: day.skipped }));
  }
  return <span data-automation-last className="min-w-0 truncate text-sm text-muted tabular-nums narrow:text-xs">
    {automation.disabledReason === "ai_unavailable" ? <span data-automation-builtin-off>{t("reason.builtinAiUnavailable")}</span>
      : status ? <AttentionLabel attention={status} />
      : automation.enabled && upcoming && !going ? <>
        {nextText(t, upcoming, now, i18n.language)}
        {day && day.done > 0 && <span className="text-muted">{t("join")}{t("list.dayDone", { count: day.done })}</span>}
      </>
      : going && last ? <>{outcomeWord(t, last)} {formatLogTime(last.at, i18n.language)}</>
      : dayParts.length > 0 ? dayParts.join(t("join"))
      : last ? <>{outcomeWord(t, last)} {formatLogTime(last.at, i18n.language)}</> : "—"}
  </span>;
}

function AllRuns() {
  const { t } = useTranslation("automations");
  const { automations } = useAutomationsInView();
  const project = useViewStore(state => state.project);
  const runs = useAllRuns(useMemo(() => project === null ? null : (automations ?? []).map(automation => automation.id), [project, automations]));
  const [filter, setFilter] = useState<AllRunsFilter>("ran");
  const named = new Map((automations ?? []).map(automation => [automation.id, automation]));
  const all = (runs.data ?? []).filter(run => named.has(run.automationId));
  const ran = all.filter(run => run.state !== "skipped");
  const failed = all.filter(run => run.state === "failed");
  const withTasks = all.filter(run => run.tasks.length > 0);
  const sum = (items: readonly Run[]) => items.reduce((total, run) => total + runWeight(run), 0);
  const effective: AllRunsFilter = filter === "ran" && ran.length === 0 && all.length > 0 ? "all" : filter;
  const shown = effective === "failed" ? failed : effective === "tasks" ? withTasks : effective === "ran" ? ran : all;
  return <div data-automation-runs-all>
    {all.length > 0 && <div role="group" aria-label={t("runs.filterLabel")} className="mb-3 flex flex-wrap items-center gap-1 border-b border-rule pb-2">
      {([["ran", sum(ran)], ["failed", sum(failed)], ["tasks", sum(withTasks)], ["all", sum(all)]] as const).map(([key, count]) =>
        <button key={key} type="button" data-all-runs-filter={key} aria-pressed={effective === key} onClick={() => setFilter(key)}
          className={cn("rounded-sm px-2 py-1 text-xs transition-colors narrow:min-h-9",
            effective === key ? "bg-hover font-medium text-ink" : "text-muted hover:bg-row-hover hover:text-ink")}>
          {t(`runs.filter.${key}`)} <span className="tabular-nums opacity-75">{count}</span>
        </button>)}
    </div>}
    {runs.error && !runs.data ? <ReadFailure what={t("runs.failed")} error={runs.error} retry={() => runs.refetch()} />
      : !runs.data || !automations ? <PendingRegion pending shape="reports" />
      : !all.length ? <Message tone="empty" size="line" title={t("runs.empty")} />
      : !shown.length ? <Message tone="empty" size="line" title={t("runs.emptyFiltered")} />
      : <RunDays runs={shown} row={run => <AllRunsLine run={run} automation={named.get(run.automationId)!} />} />}
  </div>;
}

function AllRunsLine({ run, automation }: { run: Run; automation: Automation }) {
  const { t } = useTranslation("automations");
  return <li data-automation-run={`${run.automationId}:${run.number}`}
    className="relative grid grid-cols-[3.5rem_minmax(0,14rem)_auto_minmax(0,1fr)] items-baseline gap-x-3 border-b border-rule py-2 text-sm hover:bg-row-hover narrow:grid-cols-[3rem_minmax(0,1fr)_auto] narrow:py-2.5">
    <span className="tabular-nums text-muted">{formatClock(run.at)}</span>
    <button type="button" onClick={() => openAutomation(run.automationId, "log", run.number)} className="min-w-0 truncate text-start after:absolute after:inset-0 after:content-['']">
      <TaskId id={automation.id} className="text-xs text-muted tabular-nums" /> {automation.name}</button>
    <span className={cn("text-xs", run.state === "failed" ? "font-semibold text-error" : "text-muted")}>{outcomeWord(t, run)}</span>
    <span className={cn("min-w-0 narrow:col-start-2 narrow:col-end-4", run.state === "skipped" && "text-muted")}>
      {runLine(t, run)}<RunTasks run={run} />
    </span>
  </li>;
}
