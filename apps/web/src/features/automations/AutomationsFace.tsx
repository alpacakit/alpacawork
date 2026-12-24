import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useComposedRefs } from "radix-ui/internal";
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
import { useListMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { formatClock, formatLogTime } from "@/domain/time";
import { tokenText } from "@/domain/tokens";
import { useNow } from "@/state/clock";
import { useNarrow, useViewStore } from "@/state/view-store";
import { exampleInDraft } from "@/features/coordinator/editor/draft";
import { SectionHead } from "@/features/tree/SectionHead";
import { automationAttention } from "./attention";
import { AutomationFilters, isFiltering } from "./AutomationFilters";
import { AutomationGuide } from "./AutomationGuide";
import { AttentionLabel, AutomationMark, AutomationScopeTile, BuiltinMark, LIST_ROW, ROW_COVER, shownMark } from "./AutomationMark";
import { AutomationToggle, canToggleInRow } from "./AutomationToggle";
import { useAllRuns, useUpcoming } from "./data";
import { useAiLimit, useLimitUntil } from "./home-data";
import { AUTOMATION_DOCS_ENTRY, automationDocUrl, isJapaneseLocale } from "./docs";
import { matchesResult, stateChangeText, type AutomationFacts } from "./filters";
import { toggleAutomationGroup, useAutomationListLayout } from "./list";
import { clearAutomationFilters, openAutomation, showAutomationsTab } from "./open";
import type { AutomationsPlace } from "./place";
import { RunDays } from "./RunDays";
import { RunMark, RunTasks } from "./RunParts";
import type { ListedAutomation, Run } from "./shape";
import { nextText, outcomeWord, runLine, runWeight, statsDurationText } from "./words";
import { SECTION_MARK } from "@/components/ui/section-mark";
import { measureScrollGutter } from "@/lib/scroll-gutter";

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
const ROW_GRID = "grid min-w-0 flex-1 grid-cols-[var(--lead)_minmax(0,1fr)] items-baseline gap-x-2 gap-y-0.5";
const ROW_NAME = "min-w-0 text-start text-base text-ink";

// The group asking for a look is the person's turn; its rows say which of them failed.
const GROUP_MARK = { attention: "bg-turn", on: SECTION_MARK.working, rest: SECTION_MARK.muted };

export function AutomationsFace({ place, inlineSearch = false }: { place: AutomationsPlace; inlineSearch?: boolean }) {
  const { t } = useTranslation("automations");
  const layout = useAutomationListLayout(place);
  const writeDisabled = useWriteDisabled();
  const narrow = useNarrow();
  const paneRef = useRef<HTMLElement>(null);
  const sectionRef = useComposedRefs<HTMLElement>(paneRef, measureScrollGutter);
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
  return <section ref={sectionRef} data-automations data-list-scroll aria-label={t("list.title")}
    className="@container pane-read scroll-pb-(--list-foot) scroll-body flex min-h-0 flex-1 flex-col pt-3 pb-(--list-foot) narrow:pt-2">
    <div className="max-w-[1180px] pb-8">
      <AiLimitNotice />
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
  const section = place.trigger;
  // A row switched on or off changes groups: it moves there, and the rows and headings around it make room.
  const list = useRef<HTMLDivElement>(null);
  useListMotion(list, [groups]);
  return <div ref={list} data-automation-table>
    {automations?.some(automation => automation.builtin) && <BuiltinNotice />}
    {!empty && <AutomationFilters place={place} facts={facts} query={query} count={automations && shown.length} inlineSearch={inlineSearch} onStartGuide={onStartGuide} />}
    {failed && !automations ? <ReadFailure what={t("list.failed")} error={failed} retry={retry} />
      : !automations ? <PendingRegion pending shape="automations" />
      : empty ? <AutomationsEmpty onStartGuide={onStartGuide} />
      : !shown.length ? <Message tone="empty" size="region" title={t("list.noMatches")}
        secondary={isFiltering(place, query) ? { label: t("list.clearFilters"), run: clearAutomationFilters } : undefined} />
      : place.tab === "calendar" ? <AutomationCalendar scheduled={shown} /> : <>
        <AutomationGroups groups={groups} trigger={section} compact={compact} onOpen={openAutomation} />
        {noCustom && !isFiltering(place, query) && <AutomationsEmpty compact onStartGuide={onStartGuide} />}
      </>}
  </div>;
}

export function AutomationGroups({ groups, trigger, compact, onOpen }: {
  groups: Layout["groups"]; trigger?: AutomationsPlace["trigger"]; compact: boolean; onOpen: (id: string) => void;
}) {
  const { t } = useTranslation("automations");
  const selected = useViewStore(state => state.automation?.id ?? null);
  return groups.map(({ group, rows, open }, at) =>
    <section key={group} data-automation-group={group} className={cn("*:data-section:border-b-0", at === 0 && "mt-2 narrow:mt-0")}>
      <SectionHead id={group} first={at === 0} name={t(`group.${group}`)} count={rows.length}
        mark={GROUP_MARK[group]} open={open} onToggle={() => toggleAutomationGroup(group, open)} />
      {open && <ul className="m-0 list-none p-0">
        {rows.map(item => <AutomationRow key={item.automation.id} item={item} trigger={trigger} compact={compact}
          open={item.automation.id === selected} onOpen={onOpen} />)}
      </ul>}
    </section>);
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
  return <div data-automation-empty data-motion-key="empty" className={cn("mx-auto flex w-full max-w-lg flex-col items-center", !compact && "py-4")}>
    <Message tone="empty" size="region" icon="activity" className={cn("pb-4", compact && "pt-5")}
      title={t(compact ? "empty.customTitle" : "empty.title")} description={t("empty.lead")} />
    <div data-automation-onboarding-actions className="mb-5 flex flex-wrap items-center justify-center gap-x-3 gap-y-2">
      <Button type="button" variant="outline" data-automation-guide-start onClick={onStartGuide}>
        <Icon name="play" className="size-3.5" />
        <span>{t("guide.start")}</span>
      </Button>
      <Button asChild variant="quiet" className="no-underline">
        <a href={automationDocUrl(AUTOMATION_DOCS_ENTRY)} target="_blank" rel="noreferrer" data-automation-docs-entry>
          <Icon name="file" className="size-3.5 flex-none" />
          <span>{docsLabel}</span>
        </a>
      </Button>
    </div>
    {!writeDisabled && <div data-automation-examples className="w-full text-start">
      <p className="m-0 mb-2 text-xs font-medium text-muted">{t("empty.examplesTitle")}</p>
      <ExampleList examples={examples} onPick={exampleInDraft} />
    </div>}
  </div>;
}

/** What the home's row about the AI limit opens onto: whose limit it is, and until when it holds. */
function AiLimitNotice() {
  const { t } = useTranslation("automations");
  const limit = useAiLimit(), time = useLimitUntil(limit);
  return limit && <Message data-automation-ai-limit tone="caution" size="band" className="mb-3 rounded-box"
    title={t("aiLimit.title", { count: limit.calls })}
    description={t("aiLimit.body", { time })} />;
}

function BuiltinNotice() {
  const { t } = useTranslation("automations");
  const seen = usePersonalSettings(state => state.values["automations.builtinNoticeSeen"]);
  const fresh = usePersonalSettings(state => state.fresh);
  const save = usePersonalSettings(state => state.save);
  return seen === false && <div data-automation-builtin-notice className="-mx-2 mb-2 flex items-center gap-2 rounded-box bg-hover px-2 py-1 text-sm">
    <Icon name="info" aria-hidden="true" className="size-4 flex-none text-muted" />
    <p className="m-0 min-w-0 flex-1 wrap-break-word">{t("builtin.notice")}</p>
    <Button type="button" variant="quiet" size="icon" aria-label={t("builtin.dismiss")} title={t("builtin.dismiss")} disabled={!fresh}
      data-automation-builtin-dismiss className="flex-none"
      onClick={() => { void save("automations.builtinNoticeSeen", true); }}>
      <Icon name="close" className="size-3.5" />
    </Button>
  </div>;
}

function AutomationRow({ item, trigger, open, compact, onOpen }: { item: AutomationFacts; trigger: AutomationsPlace["trigger"]; open: boolean; compact: boolean; onOpen: (id: string) => void }) {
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
  const marked = automation.builtin || shownMark(automation, attention, true);
  const marks = marked && <>{automation.builtin && <BuiltinMark />}<AutomationMark automation={automation} attention={attention} listed /></>;
  const hasRowToggle = canToggleInRow(automation);
  return <li ref={row} data-automation-row={automation.id} data-motion-key={automation.id} aria-current={open ? "true" : undefined}
    className={cn(LIST_ROW, "flex items-center gap-2 py-2 hover:bg-hover aria-[current=true]:bg-tint")}>
    <div className={ROW_GRID}>
      <span className="flex"><AutomationScopeTile project={automation.project} /></span>
      <div className="flex min-w-0 items-baseline justify-between gap-x-4">
        <div className="flex min-w-0 items-baseline gap-2">
          <button type="button" data-automation-open={automation.id} aria-describedby={meta}
            onClick={() => onOpen(automation.id)} className={cn(ROW_NAME, ROW_COVER)}>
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
    <div className={cn("flex w-8 flex-none items-center justify-end", hasRowToggle && "relative z-1")}>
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
        return automation && <AllRunsLine run={run} automation={automation} onOpen={() => openAutomation(run.automationId, "log", run.number)} />;
      }} />}
  </div>;
}

export function AllRunsLine({ run, automation, onOpen }: { run: Run; automation: ListedAutomation; onOpen: () => void }) {
  const { t } = useTranslation("automations");
  const meta = useId();
  const body = runLine(t, run);
  const folded = run.folded && run.state !== "skipped" ? t("runs.folded", { count: run.folded + 1 }) : "";
  // A run with nothing more to say says its outcome, which the mark shows.
  const line = (body ?? outcomeWord(t, run)) + folded;
  return <li data-automation-run={`${run.automationId}:${run.number}`}
    className={cn(LIST_ROW, "py-2 hover:bg-hover")}>
    <div className={ROW_GRID}>
      <span className="flex self-center"><RunMark run={run} /></span>
      <div className="flex min-w-0 items-baseline justify-between gap-x-4">
        <button type="button" aria-describedby={meta} onClick={onOpen}
          className={cn(ROW_NAME, ROW_COVER)}>
          <span dir="auto" className="line-clamp-1 wrap-anywhere">{automation.name}</span>
        </button>
        <span className="flex flex-none items-baseline gap-2 text-xs text-muted tabular-nums">
          {run.kind === "trial" && <Tag data-automation-trial>{t("origin.trial")}</Tag>}
          {formatClock(run.at)}
        </span>
      </div>
      <div id={meta} className="col-start-2 flex min-w-0 items-baseline gap-x-2 text-xs text-muted">
        <AutomationScopeTile project={automation.project} />
        <TaskId id={automation.id} className="flex-none tabular-nums" />
        <span className={cn("min-w-0 truncate", run.state === "skipped" && "text-soft")} title={line}>{line}</span>
        {run.tasks.length > 0 && <span className="ms-auto min-w-0 max-w-1/2 shrink-0 truncate"><RunTasks run={run} inline /></span>}
      </div>
    </div>
  </li>;
}
