import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { defineLazySurface } from "@/lib/lazy-surface";
import { usePersonalSettings } from "@/data/personal-settings";
import { useWriteDisabled } from "@/data/queries";
import { Button } from "@/components/ui/button";
import { ExampleList } from "@/components/ui/example-list";
import { Icon } from "@/components/ui/icon";
import { Message } from "@/components/ui/message";
import { PendingRegion, ReadFailure } from "@/components/ui/loadable";
import { Tag } from "@/components/ui/tag";
import { TaskId } from "@/components/ui/task-id";
import { useWidthBucket } from "@/lib/element-width";
import { cn } from "@/lib/utils";
import { formatClock, formatLogTime } from "@/domain/time";
import { tokenText } from "@/domain/tokens";
import { useNow } from "@/state/clock";
import { useNarrow, useViewStore } from "@/state/view-store";
import { exampleInDraft } from "@/features/coordinator/editor/draft";
import { SECTION_MARK, SectionHead } from "@/features/tree/SectionHead";
import { automationAttention } from "./attention";
import { AutomationFilters, isFiltering } from "./AutomationFilters";
import { AutomationGuide } from "./AutomationGuide";
import { AttentionLabel, AutomationMark, AutomationScopeTile, BuiltinMark, LIST_ROW, ROW_COVER, shownMark } from "./AutomationMark";
import { AutomationToggle, canToggleInRow } from "./AutomationToggle";
import { useAllRuns, useUpcoming } from "./data";
import { AUTOMATION_DOCS_ENTRY, automationDocUrl, isJapaneseLocale } from "./docs";
import { matchesResult, stateChangeText, type AutomationFacts } from "./filters";
import { toggleAutomationGroup, useAutomationListLayout } from "./list";
import { clearAutomationFilters, openAutomation, showAutomationsTab } from "./open";
import type { AutomationsPlace } from "./place";
import { RunDays } from "./RunDays";
import { RunMark, RunTasks } from "./RunParts";
import type { ListedAutomation, Run } from "./shape";
import { nextText, outcomeWord, runLine, runWeight, statsDurationText } from "./words";

const automationCalendarSurface = defineLazySurface(
  () => import("./AutomationCalendar"),
  (mod) => mod.default,
  <PendingRegion pending shape="automations" />,
);
const AutomationCalendar = automationCalendarSurface.Surface;
// Below 544px (phones and narrow split panes), a row's status and tags go under its name, so the name keeps the width.
const isCompact = (width: number) => width < 544;
type Layout = ReturnType<typeof useAutomationListLayout>;
/** The mark column every row and heading starts with, and the room between it and the words. */
const ROW_GRID = "grid min-w-0 flex-1 grid-cols-[--spacing(4)_minmax(0,1fr)] items-baseline gap-x-2 gap-y-0.5";
const ROW_NAME = "min-w-0 text-start text-base text-ink";

/** A group's square: red only where something failed; a new version waiting is the person's turn. */
function groupMark(group: Layout["groups"][number]["group"], rows: readonly AutomationFacts[]) {
  if (group !== "attention") return group === "on" ? SECTION_MARK.working : SECTION_MARK.muted;
  const shown = rows.map(row => automationAttention(row.automation)?.display);
  return shown.some(display => display?.color === "text-error") ? SECTION_MARK.error
    : shown.some(display => display?.color === "text-turn") ? "bg-turn" : SECTION_MARK.muted;
}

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
  // Headings and rows stand on two left edges: their marks on the controls' edge, their words one mark column further.
  return <section ref={paneRef} data-automations data-list-scroll aria-label={t("list.title")}
    className="@container scroll-pb-(--list-foot) pane-scroll flex min-h-0 flex-1 flex-col overflow-auto px-5 pt-3 pb-(--list-foot) narrow:px-3 narrow:pt-2 [--spacing-list-mark:--spacing(1)] [--spacing-list-text:--spacing(6)]">
    <div className="max-w-[1180px] pb-32">
      {place.tab === "runs"
        ? <AllRuns place={place} layout={layout} empty={empty} inlineSearch={inlineSearch} onStartGuide={startGuide} />
        : <AutomationDirectory place={place} layout={layout} empty={empty} noCustom={noCustom} inlineSearch={inlineSearch} compact={compact} onStartGuide={startGuide} />}
    </div>
    {guideOpen && <AutomationGuide hasExamples={hasExamples} hasRows={hasRows} onClose={() => setGuideOpen(false)} />}
  </section>;
}

function AutomationDirectory({ place, layout, empty, noCustom, inlineSearch, compact, onStartGuide }: {
  place: AutomationsPlace; layout: Layout; empty: boolean; noCustom: boolean; inlineSearch: boolean; compact: boolean; onStartGuide: () => void;
}) {
  const { t } = useTranslation("automations");
  const { automations, failed, retry, groups, facts, shown, query } = layout;
  const selected = useViewStore(state => state.automation?.id ?? null);
  const section = place.trigger;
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
          <section key={group} data-automation-group={group} className="*:data-section:border-b-0">
            <SectionHead id={group} first={at === 0} name={t(`group.${group}`)} count={rows.length}
              mark={groupMark(group, rows)} open={open} onToggle={() => toggleAutomationGroup(group, open)} />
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
  return <div data-automation-empty className={cn("mx-auto flex w-full max-w-lg flex-col items-center", !compact && "py-4")}>
    <Message tone="empty" size="region" icon="activity" className={cn("pb-4", compact && "pt-5")}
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
  return seen === false && <div data-automation-builtin-notice className="-mx-2 mb-2 flex items-center gap-2 rounded-lg bg-hover px-2 py-1 text-sm">
    <Icon name="info" aria-hidden="true" className="size-4 flex-none text-muted" />
    <p className="m-0 min-w-0 flex-1 wrap-break-word">{t("builtin.notice")}</p>
    <Button type="button" variant="ghost" size="icon" aria-label={t("builtin.dismiss")} title={t("builtin.dismiss")} disabled={!fresh}
      data-automation-builtin-dismiss className="relative flex-none after:absolute after:-inset-1.5 after:content-['']"
      onClick={() => { void save("automations.builtinNoticeSeen", true); }}>
      <Icon name="close" className="size-3.5" />
    </Button>
  </div>;
}

function AutomationRow({ item, trigger, open, compact }: { item: AutomationFacts; trigger: AutomationsPlace["trigger"]; open: boolean; compact: boolean }) {
  const { t, i18n } = useTranslation("automations");
  const { t: treeT } = useTranslation("tree");
  const { automation } = item;
  const narrow = useNarrow();
  const meta = useId();
  const row = useRef<HTMLLIElement>(null);
  // The phone reader covers the list; opening it keeps the list where the person left it.
  useEffect(() => { if (open && !narrow) row.current?.scrollIntoView({ block: "nearest" }); }, [open, narrow]);
  const upcoming = useUpcoming(automation, trigger === "schedule" && automation.enabled);
  const now = useNow();
  const next = upcoming ? nextText(t, upcoming, new Date(now), i18n.language) : null;
  const arrivals = [automation.pendingSignal?.lastAt, automation.lastRun?.lastAt];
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
  const factsLine = [first, labeledSecond, compact && statsText].filter(Boolean).join(t("join"));
  const attention = trigger === "signal" ? null : automationAttention(automation);
  const recent = recentRuns(automation, attention, trigger === "signal", t);
  const marked = automation.builtin || shownMark(automation, attention);
  const marks = marked && <>{automation.builtin && <BuiltinMark />}<AutomationMark automation={automation} attention={attention} /></>;
  const hasRowToggle = canToggleInRow(automation);
  return <li ref={row} data-automation-row={automation.id} aria-current={open ? "true" : undefined}
    className={cn(LIST_ROW, "flex items-center gap-2 py-2 hover:bg-row-hover aria-[current=true]:bg-row-picked")}>
    <div className={ROW_GRID}>
      <span className="flex"><AutomationScopeTile project={automation.project} /></span>
      <div className="flex min-w-0 items-baseline justify-between gap-x-4">
        <div className="flex min-w-0 items-baseline gap-1.5">
          <button type="button" data-automation-open={automation.id} aria-describedby={meta}
            onClick={() => openAutomation(automation.id)} className={cn(ROW_NAME, ROW_COVER, "after:rounded-lg")}>
            <span dir="auto" className={cn("wrap-anywhere", compact ? "line-clamp-2" : "line-clamp-1")}>{automation.name}</span>
          </button>
          {!compact && marks}
        </div>
        {!compact && recent}
      </div>
      {compact && (recent || marks) && <div className="col-start-2 flex min-w-0 flex-wrap items-baseline gap-x-2">{recent}{marks}</div>}
      <div id={meta} className="col-start-2 flex min-w-0 items-baseline justify-between gap-x-4 text-xs text-muted">
        <span className="min-w-0 truncate" title={factsLine || undefined}>
          <TaskId id={automation.id} className="tabular-nums" />{factsLine && `${t("join")}${factsLine}`}
        </span>
        {!compact && statsText && <span data-automation-row-stats className="flex-none whitespace-nowrap tabular-nums" title={statsTitle}>{statsText}</span>}
      </div>
    </div>
    <div className={cn("flex w-8.5 flex-none items-center justify-end", hasRowToggle && "relative z-1")}>
      <AutomationToggle automation={automation} variant="row" />
    </div>
  </li>;
}

/** What a row says of lately: what asks for a look, then the day's counts (left out where a failure or a stop is said). */
function recentRuns(automation: ListedAutomation, attention: ReturnType<typeof automationAttention>, signal: boolean,
  t: ReturnType<typeof useTranslation<"automations">>["t"]) {
  const day = attention?.band ? null : automation.day;
  const dayParts: { text: string; failed?: boolean }[] = [];
  if (day) {
    if (signal && day.arrivals) dayParts.push({ text: t("list.runs", { count: day.arrivals }) });
    if (!signal && day.done) dayParts.push({ text: t("list.dayDone", { count: day.done }) });
    if (day.failed) dayParts.push({ text: t("runs.dayFailed", { count: day.failed }), failed: true });
    if (day.tasks) dayParts.push({ text: t("list.dayTasks", { count: day.tasks }) });
    if (day.skipped) dayParts.push({ text: t("list.daySkipped", { count: day.skipped }) });
  }
  if (!attention && !dayParts.length) return null;
  const join = t("join");
  return <span data-automation-last className="flex-none whitespace-nowrap text-xs text-muted tabular-nums" title={dayParts.map(part => part.text).join(join) || undefined}>
    {attention && <AttentionLabel attention={attention} />}
    {dayParts.map(({ text, failed }, index) =>
      <Fragment key={index}>{(index > 0 || attention) && join}{failed ? <span className="font-semibold text-error">{text}</span> : text}</Fragment>)}
  </span>;
}

function AllRuns({ place, layout, empty, inlineSearch, onStartGuide }: {
  place: AutomationsPlace; layout: Layout; empty: boolean; inlineSearch: boolean; onStartGuide: () => void;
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
        return automation && <AllRunsLine run={run} automation={automation} />;
      }} />}
  </div>;
}

function AllRunsLine({ run, automation }: { run: Run; automation: ListedAutomation }) {
  const { t } = useTranslation("automations");
  const meta = useId();
  const body = runLine(t, run);
  const folded = run.folded && run.state !== "skipped" ? t("runs.folded", { count: run.folded + 1 }) : "";
  // A run with nothing more to say says its outcome, which the mark shows.
  const line = (body ?? outcomeWord(t, run)) + folded;
  return <li data-automation-run={`${run.automationId}:${run.number}`}
    className={cn(LIST_ROW, "py-2 hover:bg-row-hover")}>
    <div className={ROW_GRID}>
      <span className="flex self-center"><RunMark run={run} /></span>
      <div className="flex min-w-0 items-baseline justify-between gap-x-4">
        <button type="button" aria-describedby={meta} onClick={() => openAutomation(run.automationId, "log", run.number)}
          className={cn(ROW_NAME, ROW_COVER, "after:rounded-lg")}>
          <span dir="auto" className="line-clamp-1 wrap-anywhere">{automation.name}</span>
        </button>
        <span className="flex flex-none items-baseline gap-1.5 text-xs text-muted tabular-nums">
          {run.kind === "trial" && <Tag data-automation-trial>{t("origin.trial")}</Tag>}
          {formatClock(run.at)}
        </span>
      </div>
      <div id={meta} className="col-start-2 flex min-w-0 items-baseline gap-x-1.5 text-xs text-muted">
        <AutomationScopeTile project={automation.project} />
        <TaskId id={automation.id} className="flex-none tabular-nums" />
        <span className={cn("min-w-0 truncate", run.state === "skipped" && "text-soft")} title={line}>{line}</span>
        {run.tasks.length > 0 && <span className="ms-auto min-w-0 max-w-1/2 shrink-0 truncate"><RunTasks run={run} inline /></span>}
      </div>
    </div>
  </li>;
}
