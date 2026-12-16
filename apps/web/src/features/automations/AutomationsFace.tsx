import { Fragment, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { defineLazySurface } from "@/lib/lazy-surface";
import { usePersonalSettings } from "@/data/personal-settings";
import { useWriteDisabled } from "@/data/queries";
import { ExampleList } from "@/components/ui/example-list";
import { Message } from "@/components/ui/message";
import { PendingRegion, ReadFailure } from "@/components/ui/loadable";
import { TaskId } from "@/components/ui/task-id";
import { cn } from "@/lib/utils";
import { formatClock, formatLogTime } from "@/domain/time";
import { tokenText } from "@/domain/tokens";
import { useNow } from "@/state/clock";
import { useNarrow, useViewStore } from "@/state/view-store";
import { automationInDraft, exampleInDraft } from "@/features/coordinator/editor/draft";
import { RowLines, RowLineTitle } from "@/features/tree/RowLines";
import { SECTION_MARK, SectionHead } from "@/features/tree/SectionHead";
import { automationAttention } from "./attention";
import { AutomationFilters, isFiltering } from "./AutomationFilters";
import { AttentionLabel, AutomationMark, AutomationScopeTile, BuiltinMark, ROW_COVER } from "./AutomationMark";
import { useAllRuns, useUpcoming } from "./data";
import { matchesResult, stateChangeText, type AutomationFacts } from "./filters";
import { toggleAutomationGroup, useAutomationListLayout } from "./list";
import { clearAutomationFilters, openAutomation } from "./open";
import type { AutomationsPlace } from "./place";
import { RunDays } from "./RunDays";
import { RunTasks } from "./RunParts";
import type { ListedAutomation, Run } from "./shape";
import { nextText, outcomeWord, runLine, runWeight, statsDurationText } from "./words";

const automationCalendarSurface = defineLazySurface(
  () => import("./AutomationCalendar"),
  (mod) => mod.default,
  <PendingRegion pending shape="automations" />,
);
const AutomationCalendar = automationCalendarSurface.Surface;
const AUTOMATION_GROUP_MARK = { attention: SECTION_MARK.error, on: SECTION_MARK.working, rest: SECTION_MARK.muted };
const LIST_COLUMNS = "grid-cols-[minmax(0,2.8fr)_minmax(0,1.7fr)_minmax(0,1.6fr)_minmax(0,1.5fr)_minmax(0,1.8fr)]";
const CONDITION_COLUMNS = "grid-cols-[minmax(0,2.4fr)_minmax(0,1.4fr)_minmax(0,2.4fr)_minmax(0,1.4fr)_minmax(0,1.8fr)]";
const RUN_COLUMNS = "grid-cols-[3rem_minmax(0,2.6fr)_3.5rem_minmax(0,5fr)]";
const CELL = "min-w-0 truncate text-sm text-muted";
type Layout = ReturnType<typeof useAutomationListLayout>;

export function AutomationsFace({ place, inlineSearch = false }: { place: AutomationsPlace; inlineSearch?: boolean }) {
  const { t } = useTranslation("automations");
  const layout = useAutomationListLayout(place);
  return <section data-automations data-list-scroll aria-label={t("list.title")}
    className="@container scroll-pb-(--list-foot) pane-scroll flex min-h-0 flex-1 flex-col overflow-auto px-6 pt-2 pb-(--list-foot) narrow:px-3">
    <div className="max-w-[1180px] pb-32">
      {place.tab === "runs"
        ? <AllRuns place={place} layout={layout} inlineSearch={inlineSearch} />
        : <AutomationDirectory place={place} layout={layout} inlineSearch={inlineSearch} />}
    </div>
  </section>;
}

function Columns({ grid, labels }: { grid: string; labels: string[] }) {
  return <div aria-hidden className={cn("grid gap-x-4 border-b border-rule pb-1.5 pr-2 pl-list-text text-xs text-muted narrow:hidden", grid)}>
    {labels.map((label, index) => <span key={index} className="truncate">{label}</span>)}
  </div>;
}

function AutomationDirectory({ place, layout, inlineSearch }: { place: AutomationsPlace; layout: Layout; inlineSearch: boolean }) {
  const { t } = useTranslation("automations");
  const { automations, failed, retry, groups, facts, shown, query } = layout;
  const selected = useViewStore(state => state.automation?.id ?? null);
  const section = place.trigger;
  const grid = section === "state" || section === "message" || section === "run" ? CONDITION_COLUMNS : LIST_COLUMNS;
  const labels = section === "schedule" ? [t("list.col.when"), t("list.col.next")]
    : section === "state" ? [t("list.col.change"), t("list.col.condition")]
    : section === "signal" ? [t("list.col.hook"), t("list.col.lastArrived")]
    : section === "message" || section === "run" ? [t("list.col.trigger"), t("list.col.condition")]
    : [t("list.col.trigger"), t("list.col.action")];
  const empty = automations && !automations.length;
  const noCustom = !!automations && !empty && !automations.some(automation => !automation.builtin);
  return <div data-automation-table>
    {automations?.some(automation => automation.builtin) && <BuiltinNotice />}
    {!empty && <AutomationFilters place={place} facts={facts} query={query} count={automations && shown.length} inlineSearch={inlineSearch} />}
    {failed && !automations ? <ReadFailure what={t("list.failed")} error={failed} retry={retry} />
      : !automations ? <PendingRegion pending shape="automations" />
      : empty ? <AutomationsEmpty />
      : !shown.length ? <Message tone="empty" size="region" title={t("list.noMatches")}
        secondary={isFiltering(place, query) ? { label: t("list.clearFilters"), run: clearAutomationFilters } : undefined} />
      : place.tab === "calendar" ? <AutomationCalendar scheduled={shown} /> : <>
        <Columns grid={grid} labels={[t("list.colName"), ...labels, t("list.col.recent"), t("list.col.stats")]} />
        {groups.map(({ group, rows, open }, at) =>
          <section key={group} data-automation-group={group}>
            <SectionHead id={group} first={at === 0} name={t(`group.${group}`)} count={rows.length}
              mark={AUTOMATION_GROUP_MARK[group]} open={open} onToggle={() => toggleAutomationGroup(group, open)} />
            {open && <ul className="m-0 list-none p-0">
              {rows.map(item => <AutomationRow key={item.automation.id} item={item} trigger={section} grid={grid} open={item.automation.id === selected} />)}
            </ul>}
          </section>)}
        {noCustom && !isFiltering(place, query) && <AutomationsEmpty compact />}
      </>}
  </div>;
}

const EMPTY_EXAMPLES = ["schedule", "state", "signal"] as const;

function AutomationsEmpty({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation("automations");
  const writeDisabled = useWriteDisabled();
  const examples = EMPTY_EXAMPLES.map(kind => {
    const words = t(`empty.examples.${kind}`);
    return { name: kind, label: words, shows: t(`filter.trigger.${kind}`), words };
  });
  return <div data-automation-empty className={cn("mx-auto flex w-full max-w-lg flex-col items-center", compact ? "mt-6 pt-2" : "py-4")}>
    <Message tone="empty" size="region" icon="activity"
      title={t(compact ? "empty.customTitle" : "empty.title")} description={t("empty.lead")}
      action={{ label: t("empty.create"), disabled: writeDisabled, data: { "data-automation-empty-create": "" },
        run: () => { automationInDraft("new", { pressed: true }); } }} />
    {!writeDisabled && <div className="mt-2 w-full text-start">
      <p className="m-0 mb-2 text-xs font-medium text-muted">{t("empty.examplesTitle")}</p>
      <ExampleList examples={examples} onPick={words => { automationInDraft("new", { pressed: true }); exampleInDraft(words); }} />
    </div>}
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

function AutomationRow({ item, trigger, open, grid }: { item: AutomationFacts; trigger: AutomationsPlace["trigger"]; open: boolean; grid: string }) {
  const { t, i18n } = useTranslation("automations");
  const { t: treeT } = useTranslation("tree");
  const { automation } = item;
  const narrow = useNarrow();
  const row = useRef<HTMLLIElement>(null);
  // The phone reader covers the list; opening it keeps the list where the person left it.
  useEffect(() => { if (open && !narrow) row.current?.scrollIntoView({ block: "nearest" }); }, [open, narrow]);
  const upcoming = useUpcoming(automation, trigger === "schedule" && automation.enabled);
  const now = useNow();
  const next = upcoming ? nextText(t, upcoming, new Date(now), i18n.language) : null;
  const arrivals = [automation.pendingSignal?.lastAt, automation.lastRun?.lastAt ?? automation.lastRun?.at];
  const lastAt = arrivals.reduce<string | undefined>((newest, at) => at && (!newest || at > newest) ? at : newest, undefined);
  const last = lastAt ? formatLogTime(lastAt, i18n.language) : null;
  const condition = item.notes.join(t("join")) || (item.withCondition ? t("filter.condition.with") : null);
  const action = item.action.map(value => t(`filter.action.${value}`)).join(t("join"));
  const label = item.trigger === "state" ? stateChangeText(t, item) : item.label;
  const first = trigger === "signal" ? item.hook.toUpperCase()
    : !trigger && item.withCondition ? [label, t("filter.condition.with")].join(t("join")) : label;
  const second = trigger === "schedule" ? next
    : trigger === "signal" ? last ?? t("list.notArrived")
    : trigger ? condition : action;
  const smallSecond = trigger === "schedule" ? next && t("list.nextAt", { time: next })
    : trigger === "signal" && last ? t("list.lastArrivedAt", { time: last }) : second;
  const stats = automation.stats;
  const statsParts = stats && (stats.calls > 0 || stats.durationMs > 0 || stats.tokens > 0)
    ? [t("list.runs", { count: stats.calls }), stats.durationMs > 0 ? statsDurationText(stats.durationMs, t, treeT) : null, stats.tokens > 0 ? tokenText(stats.tokens) : null].filter(Boolean) as string[]
    : [];
  const statsText = statsParts.join(t("join"));
  const statsTitle = stats && statsParts.length
    ? [
        `${t("stats.calls")}${t("colon")}${t("list.runs", { count: stats.calls })}`,
        `${t("stats.duration")}${t("colon")}${statsDurationText(stats.durationMs, t, treeT)}`,
        `${t("stats.tokens")}${t("colon")}${stats.tokens > 0 ? tokenText(stats.tokens) : "—"}`,
      ].join(t("join"))
    : undefined;
  const smallFacts = [first, smallSecond, statsText].filter(Boolean).join(t("join"));
  const press = (content: ReactNode, layout: string, describedBy?: string) => <button type="button"
    data-automation-open={automation.id} aria-describedby={describedBy} onClick={() => openAutomation(automation.id)}
    className={cn(layout, ROW_COVER)}>
    {content}
  </button>;
  const scope = <AutomationScopeTile project={automation.project} />;
  const id = <TaskId id={automation.id} className="flex-none text-xs text-muted tabular-nums" />;
  const marks = <>{automation.builtin && <BuiltinMark />}<AutomationMark automation={automation} showingAttention /></>;
  const recent = <RecentRuns automation={automation} signal={trigger === "signal"} />;
  return <li ref={row} data-automation-row={automation.id} aria-current={open ? "true" : undefined}
    className="relative border-b border-rule hover:bg-row-hover aria-[current=true]:bg-row-picked narrow:py-1">
    {narrow ? <RowLines title={press} name={<span className="flex min-w-0 flex-1 flex-col">
      <RowLineTitle>{automation.name}</RowLineTitle>
      <span className="mt-0.5 truncate text-xs text-muted">{smallFacts}</span>
    </span>}>
      {scope}{id}{marks}<span aria-hidden className="ms-auto w-0 text-sm">{"​"}</span>{recent}
    </RowLines> : <div className={cn("grid h-8 items-center gap-x-4 pr-2 pl-list-text", grid)}>
      <div className="flex min-w-0 items-baseline gap-1.5">
        {press(<>{scope}{id}<span dir="auto" className="min-w-0 truncate">{automation.name}</span></>, "flex min-w-0 items-baseline gap-1.5 text-start text-base")}
        {marks}
      </div>
      <span className={CELL} title={first}>{first}</span>
      <span className={CELL} title={second ?? undefined}>{second ?? "—"}</span>
      {recent}
      <span data-automation-row-stats className={cn(CELL, "tabular-nums")} title={statsTitle}>{statsText || "—"}</span>
    </div>}
  </li>;
}

function RecentRuns({ automation, signal }: { automation: ListedAutomation; signal: boolean }) {
  const { t } = useTranslation("automations");
  const attention = automationAttention(automation);
  const day = automation.day;
  const dayParts: { text: string; failed?: boolean }[] = [];
  if (day) {
    if (signal && day.arrivals) dayParts.push({ text: t("list.runs", { count: day.arrivals }) });
    if (!signal && day.done) dayParts.push({ text: t("list.dayDone", { count: day.done }) });
    if (day.failed) dayParts.push({ text: t("runs.dayFailed", { count: day.failed }), failed: true });
    if (day.tasks) dayParts.push({ text: t("list.dayTasks", { count: day.tasks }) });
    if (day.skipped) dayParts.push({ text: t("list.daySkipped", { count: day.skipped }) });
  }
  const join = t("join");
  return <span data-automation-last className={cn(CELL, "tabular-nums narrow:text-xs")} title={dayParts.map(part => part.text).join(join) || undefined}>
    {!signal && attention?.band ? <AttentionLabel attention={attention} /> : !dayParts.length ? "—" : dayParts.map(({ text, failed }, index) =>
      <Fragment key={index}>{index > 0 && join}{failed ? <span className="font-semibold text-error">{text}</span> : text}</Fragment>)}
  </span>;
}

function AllRuns({ place, layout, inlineSearch }: { place: AutomationsPlace; layout: Layout; inlineSearch: boolean }) {
  const { t } = useTranslation("automations");
  const { automations, facts, shown, query, failed, retry } = layout;
  const project = useViewStore(state => state.project);
  const named = useMemo(() => new Map(shown.map(item => [item.automation.id, item.automation])), [shown]);
  const ids = useMemo(() => automations && project === null && shown.length === automations.length ? null
    : [...named.keys()], [automations, named, project, shown.length]);
  const runs = useAllRuns(project, ids, !!automations);
  const all = runs.data?.filter(run => named.has(run.automationId));
  const filtered = all?.filter(run => matchesResult(run, place.result));
  const empty = automations && !automations.length;
  return <div data-automation-runs-all>
    {!empty && <AutomationFilters place={place} facts={facts} query={query} runs={all}
      count={filtered?.reduce((sum, run) => sum + runWeight(run), 0)} inlineSearch={inlineSearch} />}
    {failed && !automations ? <ReadFailure what={t("list.failed")} error={failed} retry={retry} />
      : empty ? <AutomationsEmpty />
      : runs.error && !runs.data ? <ReadFailure what={t("runs.failed")} error={runs.error} retry={() => runs.refetch()} />
      : !filtered || !automations ? <PendingRegion pending shape="reports" />
      : !filtered.length ? <Message tone="empty" size="region" title={t(all?.length || isFiltering(place, query) ? "runs.emptyFiltered" : "runs.empty")}
        secondary={isFiltering(place, query) ? { label: t("list.clearFilters"), run: clearAutomationFilters } : undefined} />
      : <>
        <Columns grid={RUN_COLUMNS} labels={[t("runs.col.time"), t("list.colName"), t("filter.stage.result"), t("runs.col.body")]} />
        <RunDays runs={filtered} directory row={run => {
          const automation = named.get(run.automationId);
          return automation && <AllRunsLine run={run} automation={automation} />;
        }} />
      </>}
  </div>;
}

function AllRunsLine({ run, automation }: { run: Run; automation: ListedAutomation }) {
  const { t } = useTranslation("automations");
  const narrow = useNarrow();
  const body = runLine(t, run);
  const folded = run.folded && run.state !== "skipped" ? t("runs.folded", { count: run.folded + 1 }) : "";
  const line = (body ?? "") + folded;
  const outcome = run.kind === "trial" && run.state !== "failed" ? t("origin.trial") : outcomeWord(t, run);
  if (narrow) {
    return <li data-automation-run={`${run.automationId}:${run.number}`}
      className="relative border-b border-rule py-2 hover:bg-row-hover">
      <div className="flex min-w-0 items-baseline gap-1.5 text-xs tabular-nums">
        <span className="flex-none text-muted">{formatClock(run.at)}</span>
        <AutomationScopeTile project={automation.project} />
        <TaskId id={automation.id} className="flex-none text-muted" />
        <span className={cn("ms-auto flex-none whitespace-nowrap", run.state === "failed" ? "font-semibold text-error" : run.state === "skipped" ? "text-soft" : "text-muted")}>{outcome}</span>
      </div>
      <button type="button" onClick={() => openAutomation(run.automationId, "log", run.number)}
        className={cn("mt-0.5 block w-full min-w-0 truncate text-start text-base text-ink", ROW_COVER)}>
        <span dir="auto">{automation.name}</span>
      </button>
      {(line || run.tasks.length > 0) && <div className={cn("mt-0.5 flex min-w-0 items-baseline text-xs", run.state === "skipped" ? "text-soft" : "text-muted")}>
        <span className="min-w-0 truncate" title={line || undefined}>{line}</span>
        {run.tasks.length > 0 && <span className="min-w-0 max-w-1/2 shrink-0 truncate"><RunTasks run={run} inline /></span>}
      </div>}
    </li>;
  }
  return <li data-automation-run={`${run.automationId}:${run.number}`}
    className={cn("relative grid h-8 items-center gap-x-4 border-b border-rule pr-2 pl-list-text text-sm hover:bg-row-hover", RUN_COLUMNS)}>
    <span className="tabular-nums text-muted">{formatClock(run.at)}</span>
    <button type="button" onClick={() => openAutomation(run.automationId, "log", run.number)}
      className={cn("flex min-w-0 items-baseline gap-1.5 text-start text-base", ROW_COVER)}>
      <AutomationScopeTile project={automation.project} />
      <TaskId id={automation.id} className="flex-none text-xs text-muted tabular-nums" />
      <span className="truncate" dir="auto">{automation.name}</span></button>
    <span className={cn("truncate", run.state === "failed" ? "font-semibold text-error" : run.state === "skipped" ? "text-soft" : "text-muted")}>{outcome}</span>
    <span className={cn("flex min-w-0 items-baseline", run.state === "skipped" && "text-muted")}>
      <span className="truncate" title={line || undefined}>{line}</span>
      {run.tasks.length > 0 && <span className="min-w-0 max-w-1/2 shrink-0 truncate"><RunTasks run={run} inline /></span>}
    </span>
  </li>;
}
