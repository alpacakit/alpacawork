import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { defineLazySurface } from "@/lib/lazy-surface";
import { usePersonalSettings } from "@/data/personal-settings";
import { useWriteDisabled } from "@/data/queries";
import { Button } from "@/components/ui/button";
import { ExampleList } from "@/components/ui/example-list";
import { Icon } from "@/components/ui/icon";
import { Message } from "@/components/ui/message";
import { PendingRegion, ReadFailure } from "@/components/ui/loadable";
import { TaskId } from "@/components/ui/task-id";
import { useWidthBucket } from "@/lib/element-width";
import { cn } from "@/lib/utils";
import { formatClock, formatLogTime } from "@/domain/time";
import { tokenText } from "@/domain/tokens";
import { useNow } from "@/state/clock";
import { useNarrow, useViewStore } from "@/state/view-store";
import { exampleInDraft } from "@/features/coordinator/editor/draft";
import { RowLines, RowLineTitle } from "@/features/tree/RowLines";
import { SECTION_MARK, SectionHead } from "@/features/tree/SectionHead";
import { automationAttention } from "./attention";
import { AutomationFilters, isFiltering } from "./AutomationFilters";
import { AutomationGuide } from "./AutomationGuide";
import { AttentionLabel, AutomationMark, AutomationScopeTile, BuiltinMark, ROW_COVER } from "./AutomationMark";
import { AutomationToggle, canToggleInRow } from "./AutomationToggle";
import { useAllRuns, useUpcoming } from "./data";
import { AUTOMATION_DOCS_ENTRY, automationDocUrl, isJapaneseLocale } from "./docs";
import { matchesResult, stateChangeText, type AutomationFacts } from "./filters";
import { toggleAutomationGroup, useAutomationListLayout } from "./list";
import { clearAutomationFilters, openAutomation, showAutomationsTab } from "./open";
import type { AutomationsPlace } from "./place";
import { RunDays } from "./RunDays";
import { RunTasks, runOutcomeTone } from "./RunParts";
import type { ListedAutomation, Run } from "./shape";
import { nextText, outcomeWord, runLine, runWeight, statsDurationText } from "./words";

const automationCalendarSurface = defineLazySurface(
  () => import("./AutomationCalendar"),
  (mod) => mod.default,
  <PendingRegion pending shape="automations" />,
);
const AutomationCalendar = automationCalendarSurface.Surface;
const AUTOMATION_GROUP_MARK = { attention: SECTION_MARK.error, on: SECTION_MARK.working, rest: SECTION_MARK.muted };
// Below 544px (phones and narrow split panes), both list and all-runs switch to the stacked RowLines layout shared with task lists.
const isCompact = (width: number) => width < 544;
type Layout = ReturnType<typeof useAutomationListLayout>;

export function AutomationsFace({ place, inlineSearch = false }: { place: AutomationsPlace; inlineSearch?: boolean }) {
  const { t } = useTranslation("automations");
  const layout = useAutomationListLayout(place);
  const writeDisabled = useWriteDisabled();
  const narrow = useNarrow();
  const paneRef = useRef<HTMLElement>(null);
  const compact = useWidthBucket(paneRef, isCompact, { initialWidth: narrow ? 360 : 960, ignoreZero: true });
  const [guideOpen, setGuideOpen] = useState(false);
  const startGuide = useCallback(() => {
    if (place.tab !== "list") showAutomationsTab("list");
    setGuideOpen(true);
  }, [place.tab]);
  const empty = !!layout.automations && !layout.automations.length;
  const noCustom = !!layout.automations && !empty && !layout.automations.some(automation => !automation.builtin);
  const hasExamples = !writeDisabled && (empty || (noCustom && !isFiltering(place, layout.query)));
  const hasRows = !!layout.automations && layout.shown.length > 0 && place.tab === "list";
  return <section ref={paneRef} data-automations data-list-scroll aria-label={t("list.title")}
    className="@container scroll-pb-(--list-foot) pane-scroll flex min-h-0 flex-1 flex-col overflow-auto px-6 pt-2 pb-(--list-foot) narrow:px-3">
    <div className="max-w-[1180px] pb-32">
      {place.tab === "runs"
        ? <AllRuns place={place} layout={layout} inlineSearch={inlineSearch} compact={compact} onStartGuide={startGuide} />
        : <AutomationDirectory place={place} layout={layout} inlineSearch={inlineSearch} compact={compact} onStartGuide={startGuide} />}
    </div>
    {guideOpen && <AutomationGuide hasExamples={hasExamples} hasRows={hasRows} onClose={() => setGuideOpen(false)} />}
  </section>;
}

function AutomationDirectory({ place, layout, inlineSearch, compact, onStartGuide }: {
  place: AutomationsPlace; layout: Layout; inlineSearch: boolean; compact: boolean; onStartGuide: () => void;
}) {
  const { t } = useTranslation("automations");
  const { automations, failed, retry, groups, facts, shown, query } = layout;
  const selected = useViewStore(state => state.automation?.id ?? null);
  const section = place.trigger;
  const empty = automations && !automations.length;
  const noCustom = !!automations && !empty && !automations.some(automation => !automation.builtin);
  return <div data-automation-table>
    {automations?.some(automation => automation.builtin) && <BuiltinNotice />}
    {!empty && <AutomationFilters place={place} facts={facts} query={query} count={automations && shown.length} inlineSearch={inlineSearch} onStartGuide={onStartGuide} />}
    {failed && !automations ? <ReadFailure what={t("list.failed")} error={failed} retry={retry} />
      : !automations ? <PendingRegion pending shape="automations" />
      : empty ? <AutomationsEmpty onStartGuide={onStartGuide} />
      : !shown.length ? <Message tone="empty" size="region" title={t("list.noMatches")}
        secondary={isFiltering(place, query) ? { label: t("list.clearFilters"), run: clearAutomationFilters } : undefined} />
      : place.tab === "calendar" ? <AutomationCalendar scheduled={shown} /> : <>
        {groups.map(({ group, rows, open }, at) =>
          <section key={group} data-automation-group={group}>
            <SectionHead id={group} first={at === 0} name={t(`group.${group}`)} count={rows.length}
              mark={AUTOMATION_GROUP_MARK[group]} open={open} onToggle={() => toggleAutomationGroup(group, open)} />
            {open && <ul className="m-0 list-none p-0">
              {rows.map(item => <AutomationRow key={item.automation.id} item={item} trigger={section} compact={compact} open={item.automation.id === selected} />)}
            </ul>}
          </section>)}
        {noCustom && !isFiltering(place, query) && <AutomationsEmpty compact onStartGuide={onStartGuide} />}
      </>}
  </div>;
}

const EMPTY_EXAMPLES = ["schedule", "state", "signal"] as const;

function AutomationsEmpty({ compact = false, onStartGuide }: { compact?: boolean; onStartGuide: () => void }) {
  const { t, i18n } = useTranslation("automations");
  const writeDisabled = useWriteDisabled();
  const japanese = isJapaneseLocale(i18n.language);
  const docsLabel = japanese ? t("docs.overview") : t("docs.japaneseLabel", { label: t("docs.overview") });
  const examples = EMPTY_EXAMPLES.map(kind => {
    const words = t(`empty.examples.${kind}`);
    return { name: kind, label: words, shows: t(`filter.trigger.${kind}`), words };
  });
  return <div data-automation-empty className={cn("mx-auto flex w-full max-w-lg flex-col items-center", compact ? "mt-6 pt-2" : "py-4")}>
    <Message tone="empty" size="region" icon="activity" className="pb-4"
      title={t(compact ? "empty.customTitle" : "empty.title")} description={t("empty.lead")} />
    <div data-automation-onboarding-actions className="mb-5 flex flex-wrap items-center justify-center gap-x-3 gap-y-2">
      <Button type="button" variant="outline" data-automation-guide-start onClick={onStartGuide}
        className="min-h-9 px-3.5 text-sm narrow:min-h-10">
        <Icon name="play" className="size-3.5" />
        <span>{t("guide.start")}</span>
      </Button>
      <a href={automationDocUrl(AUTOMATION_DOCS_ENTRY)} target="_blank" rel="noreferrer" data-automation-docs-entry
        className="inline-flex min-h-9 items-center gap-1.5 rounded-md px-2.5 text-sm text-muted no-underline transition-colors hover:bg-row-hover hover:text-ink narrow:min-h-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <Icon name="file" className="size-3.5 flex-none" />
        <span>{docsLabel}</span>
      </a>
    </div>
    {!writeDisabled && <div data-automation-examples className="w-full text-start">
      <p className="m-0 mb-2 text-xs font-medium text-muted">{t("empty.examplesTitle")}</p>
      <ExampleList examples={examples} onPick={exampleInDraft} />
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

function AutomationRow({ item, trigger, open, compact }: { item: AutomationFacts; trigger: AutomationsPlace["trigger"]; open: boolean; compact: boolean }) {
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
  const labeledSecond = trigger === "schedule" ? next && t("list.nextAt", { time: next })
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
  const factsLine = [first, labeledSecond].filter(Boolean).join(t("join"));
  const compactFacts = [factsLine, statsText].filter(Boolean).join(t("join"));
  const press = (content: ReactNode, layout: string, describedBy?: string) => <button type="button"
    data-automation-open={automation.id} aria-describedby={describedBy} onClick={() => openAutomation(automation.id)}
    className={cn(layout, ROW_COVER)}>
    {content}
  </button>;
  const scope = <AutomationScopeTile project={automation.project} />;
  const id = <TaskId id={automation.id} className="flex-none text-xs text-muted tabular-nums" />;
  const marks = <>{automation.builtin && <BuiltinMark />}<AutomationMark automation={automation} showingAttention /></>;
  const recent = <RecentRuns automation={automation} signal={trigger === "signal"} />;
  const hasRowToggle = canToggleInRow(automation);
  const toggleRail = <div className={cn("flex w-8.5 flex-none items-center justify-end", hasRowToggle && "relative z-1")}>
    <AutomationToggle automation={automation} variant="row" />
  </div>;
  return <li ref={row} data-automation-row={automation.id} aria-current={open ? "true" : undefined}
    className={cn("relative flex items-center border-b border-rule hover:bg-row-hover aria-[current=true]:bg-row-picked",
      compact ? "py-1 pr-3" : "gap-4 py-2 pr-2 pl-list-text")}>
    {compact ? <>
      <RowLines title={press} name={<RowLineTitle lines={2}>{automation.name}</RowLineTitle>}
        detail={compactFacts && <span className="truncate">{compactFacts}</span>}>
        {scope}{id}{marks}<span aria-hidden className="ms-auto w-0 text-sm">{"\u200b"}</span>{recent}
      </RowLines>
      {toggleRail}
    </> : <>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-baseline justify-between gap-x-4">
          <div className="flex min-w-0 items-baseline gap-1.5">
            {press(<>{scope}{id}<span dir="auto" className="min-w-0 truncate text-ink">{automation.name}</span></>, "flex min-w-0 items-baseline gap-1.5 text-start text-base")}
            {marks}
          </div>
          {recent}
        </div>
        {(factsLine || statsText) && <div className="flex min-w-0 items-baseline justify-between gap-x-4 text-xs text-muted">
          <span className="min-w-0 truncate" title={factsLine || undefined}>{factsLine}</span>
          {statsText && <span data-automation-row-stats className="flex-none whitespace-nowrap tabular-nums" title={statsTitle}>{statsText}</span>}
        </div>}
      </div>
      {toggleRail}
    </>}
  </li>;
}

function RecentRuns({ automation, signal }: { automation: ListedAutomation; signal: boolean }) {
  const { t } = useTranslation("automations");
  const attention = !signal ? automationAttention(automation) : null;
  const day = automation.day;
  const dayParts: { text: string; failed?: boolean }[] = [];
  if (day) {
    if (signal && day.arrivals) dayParts.push({ text: t("list.runs", { count: day.arrivals }) });
    if (!signal && day.done) dayParts.push({ text: t("list.dayDone", { count: day.done }) });
    if (day.failed) dayParts.push({ text: t("runs.dayFailed", { count: day.failed }), failed: true });
    if (day.tasks) dayParts.push({ text: t("list.dayTasks", { count: day.tasks }) });
    if (day.skipped) dayParts.push({ text: t("list.daySkipped", { count: day.skipped }) });
  }
  if (!attention?.band && !dayParts.length) return null;
  const join = t("join");
  return <span data-automation-last className="flex-none whitespace-nowrap text-xs text-muted tabular-nums" title={dayParts.map(part => part.text).join(join) || undefined}>
    {attention?.band ? <AttentionLabel attention={attention} /> : dayParts.map(({ text, failed }, index) =>
      <Fragment key={index}>{index > 0 && join}{failed ? <span className="font-semibold text-error">{text}</span> : text}</Fragment>)}
  </span>;
}

function AllRuns({ place, layout, inlineSearch, compact, onStartGuide }: {
  place: AutomationsPlace; layout: Layout; inlineSearch: boolean; compact: boolean; onStartGuide: () => void;
}) {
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
      count={filtered?.reduce((sum, run) => sum + runWeight(run), 0)} inlineSearch={inlineSearch} onStartGuide={onStartGuide} />}
    {failed && !automations ? <ReadFailure what={t("list.failed")} error={failed} retry={retry} />
      : empty ? <AutomationsEmpty onStartGuide={onStartGuide} />
      : runs.error && !runs.data ? <ReadFailure what={t("runs.failed")} error={runs.error} retry={() => runs.refetch()} />
      : !filtered || !automations ? <PendingRegion pending shape="reports" />
      : !filtered.length ? <Message tone="empty" size="region" title={t(all?.length || isFiltering(place, query) ? "runs.emptyFiltered" : "runs.empty")}
        secondary={isFiltering(place, query) ? { label: t("list.clearFilters"), run: clearAutomationFilters } : undefined} />
      : <RunDays runs={filtered} directory row={run => {
        const automation = named.get(run.automationId);
        return automation && <AllRunsLine run={run} automation={automation} compact={compact} />;
      }} />}
  </div>;
}

function AllRunsLine({ run, automation, compact }: { run: Run; automation: ListedAutomation; compact: boolean }) {
  const { t } = useTranslation("automations");
  const body = runLine(t, run);
  const folded = run.folded && run.state !== "skipped" ? t("runs.folded", { count: run.folded + 1 }) : "";
  const line = (body ?? "") + folded;
  const outcome = run.kind === "trial" && run.state !== "failed" ? t("origin.trial") : outcomeWord(t, run);
  const tone = runOutcomeTone(run);
  const press = (content: ReactNode, layout: string, describedBy?: string) => <button type="button"
    aria-describedby={describedBy} onClick={() => openAutomation(run.automationId, "log", run.number)}
    className={cn(layout, ROW_COVER)}>
    {content}
  </button>;
  if (compact) {
    return <li data-automation-run={`${run.automationId}:${run.number}`}
      className="relative border-b border-rule py-1 hover:bg-row-hover">
      <RowLines title={press} name={<RowLineTitle>{automation.name}</RowLineTitle>}
        detail={(line || run.tasks.length > 0) && <>
          <span className={cn("min-w-0 truncate", run.state === "skipped" && "text-soft")} title={line || undefined}>{line}</span>
          {run.tasks.length > 0 && <span className="min-w-0 max-w-1/2 shrink-0 truncate"><RunTasks run={run} inline /></span>}
        </>}>
        <span className="flex-none text-muted">{formatClock(run.at)}</span>
        <AutomationScopeTile project={automation.project} />
        <TaskId id={automation.id} className="flex-none text-muted" />
        <span className={cn("ms-auto flex-none whitespace-nowrap", tone)}>{outcome}</span>
      </RowLines>
    </li>;
  }
  return <li data-automation-run={`${run.automationId}:${run.number}`}
    className="relative flex flex-col gap-0.5 border-b border-rule py-2 pr-2 pl-list-text hover:bg-row-hover">
    <div className="flex min-w-0 items-baseline justify-between gap-x-4">
      {press(<>
        <span className="flex-none text-xs text-muted tabular-nums">{formatClock(run.at)}</span>
        <AutomationScopeTile project={automation.project} />
        <TaskId id={automation.id} className="flex-none text-xs text-muted tabular-nums" />
        <span dir="auto" className="min-w-0 truncate text-ink">{automation.name}</span>
      </>, "flex min-w-0 items-baseline gap-1.5 text-start text-base")}
      <span className={cn("flex-none whitespace-nowrap text-xs tabular-nums", tone)}>{outcome}</span>
    </div>
    {(line || run.tasks.length > 0) && <div className="flex min-w-0 items-center justify-between gap-x-4 text-xs text-muted">
      <span className={cn("min-w-0 truncate", run.state === "skipped" && "text-soft")} title={line || undefined}>{line}</span>
      {run.tasks.length > 0 && <span className="flex-none"><RunTasks run={run} inline /></span>}
    </div>}
  </li>;
}
