import { Fragment, useEffect, useLayoutEffect, useId, useMemo, useRef, useState } from "react";
import { useComposedRefs } from "radix-ui/internal";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { usePersonalSettings } from "@/data/personal-settings";
import { useWriteDisabled } from "@/data/queries";
import { Button } from "@/components/ui/button";
import { FeatureEmpty } from "@/components/ui/feature-empty";
import { Icon } from "@/components/ui/icon";
import { Message } from "@/components/ui/message";
import { PendingRegion, ReadFailure } from "@/components/ui/loadable";
import { TaskId } from "@/components/ui/task-id";
import { useWidthBucket } from "@/lib/element-width";
import { useHeldPress } from "@/lib/held-press";
import { useListMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { formatLogTime } from "@/domain/time";
import { tokenText } from "@/domain/tokens";
import { useNow } from "@/state/clock";
import { useNarrow, useViewStore } from "@/state/view-store";
import { exampleInDraft } from "@/features/coordinator/editor/draft";
import { automationRequest } from "@/features/guide/guides";
import { startGuide } from "@/features/guide/guide-state";
import { useVisibleTaskTab } from "@/features/inbox/desk-tabs";
import { SectionHead } from "@/features/tree/SectionHead";
import { automationAttention } from "./attention";
import { AutomationCalendar } from "./AutomationCalendar";
import { AutomationFilters, isFiltering } from "./AutomationFilters";
import { AutomationLifecycle } from "./AutomationLifecycle";
import { AttentionLabel, AutomationMark, AutomationScopeTile, BuiltinMark, LIST_ROW, ROW_COVER, shownMarks } from "./AutomationMark";
import { AutomationToggle } from "./AutomationToggle";
import { useAllResults, useUpcoming } from "./data";
import { useAiLimit, useLimitUntil } from "./home-data";
import { AUTOMATION_DOCS_ENTRY, automationDocUrl, isJapaneseLocale } from "./docs";
import type { AutomationFacts } from "./filters";
import { hasStage } from "./lifecycle";
import { toggleAutomationGroup, startsText, useAutomationListLayout } from "./list";
import { clearAutomationFilters, moveCalendar, openAutomation } from "./open";
import type { AutomationsPlace, OpenAutomation } from "./place";
import { RunResults, resultView } from "./RunResults";
import { nextText, statsDurationText } from "./words";
import { SECTION_MARK } from "@/components/ui/section-mark";
import { Sentences } from "@/components/ui/sentences";
import { measureScrollGutter } from "@/lib/scroll-gutter";

// Below 544px (phones and narrow split panes), a row's status and tags go under its name, so the name keeps the width.
const isCompact = (width: number) => width < 544;
type Layout = ReturnType<typeof useAutomationListLayout>;
/** The mark column every row and heading starts with, and the room between it and the words. */
const ROW_GRID = "grid min-w-0 flex-1 grid-cols-[var(--lead)_minmax(0,1fr)] items-baseline gap-x-2 gap-y-0.5";
/** The room over what the face shows. Each view holds its own, so that the calendar's heading keeps it while it stands still.
 *  The views come first in all of them and any notice under them, so that going from one to the next leaves them in place. */
const FACE_TOP = "pt-3 narrow:pt-2";
const ROW_NAME = "min-w-0 text-start text-base text-ink";

// The group asking for a look is the person's turn; its rows say which of them failed.
const GROUP_MARK = { attention: "bg-turn", on: SECTION_MARK.working, rest: SECTION_MARK.muted };

export function AutomationsFace({ place, inlineSearch = false }: { place: AutomationsPlace; inlineSearch?: boolean }) {
  const { t } = useTranslation("automations");
  const layout = useAutomationListLayout(place);
  const narrow = useNarrow();
  const paneRef = useRef<HTMLElement>(null), [pane, setPane] = useState<HTMLElement | null>(null);
  const sectionRef = useComposedRefs<HTMLElement>(paneRef, setPane, measureScrollGutter);
  useHeldPress(pane);
  const compact = useWidthBucket(paneRef, isCompact, { initialWidth: narrow ? 360 : 960, ignoreZero: true });
  // A view opens at its top, whatever the one before was read down to.
  useLayoutEffect(() => { if (paneRef.current) paneRef.current.scrollTop = 0; }, [place.tab]);
  const empty = !!layout.automations && !layout.automations.length;
  const noCustom = !!layout.automations && !empty && !layout.automations.some(automation => !automation.builtin);
  // Headings and rows stand on two left edges: their marks on the controls' edge, their words one mark column further.
  return <section ref={sectionRef} data-automations data-list-scroll aria-label={t("list.title")}
    className="@container pane-read scroll-pb-(--list-foot) scroll-body flex min-h-0 flex-1 flex-col pb-(--list-foot)">
    <div className="max-w-[1180px] pb-8">
      {place.tab === "runs"
        ? <AllRuns place={place} layout={layout} empty={empty} inlineSearch={inlineSearch} />
        : place.tab === "calendar" ? <Calendar place={place} layout={layout} empty={empty} inlineSearch={inlineSearch} />
        : place.tab === "lifecycle" ? <Lifecycle place={place} layout={layout} empty={empty} inlineSearch={inlineSearch} />
        : <AutomationDirectory place={place} layout={layout} empty={empty} noCustom={noCustom} inlineSearch={inlineSearch} compact={compact} />}
    </div>
  </section>;
}

function AutomationDirectory({ place, layout, empty, noCustom, inlineSearch, compact }: {
  place: AutomationsPlace; layout: Layout; empty: boolean; noCustom: boolean; inlineSearch: boolean; compact: boolean;
}) {
  const { t } = useTranslation("automations");
  const { automations, failed, retry, groups, facts, shown, query } = layout;
  const section = place.trigger;
  // A row switched on or off changes groups: it moves there, and the rows and headings around it make room.
  const list = useRef<HTMLDivElement>(null);
  useListMotion(list, [groups]);
  return <div ref={list} data-automation-table className={cn("relative", FACE_TOP)}>
    {!empty && <AutomationFilters place={place} facts={facts} query={query} count={automations && shown.length} inlineSearch={inlineSearch} />}
    <AiLimitNotice />
    {automations?.some(automation => automation.builtin) && <BuiltinNotice />}
    {failed && !automations ? <ReadFailure what={t("list.failed")} error={failed} retry={retry} />
      : !automations ? <PendingRegion pending shape="automations" />
      : empty ? <AutomationsEmpty />
      : !shown.length ? <Message tone="empty" size="region" title={t("list.noMatches")}
        secondary={isFiltering(place, query) ? { label: t("list.clearFilters"), run: clearAutomationFilters } : undefined} />
      : <>
        {/* Over the list: under it, a phone would not show it without scrolling. */}
        {noCustom && !isFiltering(place, query) && <AutomationsEmpty />}
        <AutomationGroups groups={groups} trigger={section} compact={compact} onOpen={openAutomation} />
      </>}
  </div>;
}

/** The automation open over the face, whose rows are marked: on the desk its tab outlives a move to another tab of the face. */
function useOpenAutomation(): OpenAutomation | null {
  const opened = useViewStore(state => state.automation);
  const { value } = useVisibleTaskTab("automations", ref => ref.kind === "automation-preview" ? ref : undefined);
  return value ?? opened;
}

function Calendar({ place, layout, empty, inlineSearch }: { place: AutomationsPlace; layout: Layout; empty: boolean; inlineSearch: boolean }) {
  const { facts, query } = layout, open = useOpenAutomation();
  if (empty) return <div className={FACE_TOP}><AiLimitNotice /><AutomationsEmpty /></div>;
  const views = <AutomationFilters place={place} facts={facts} query={query} count={undefined} inlineSearch={inlineSearch} />;
  return <AutomationCalendar place={place} onMove={moveCalendar} onClear={clearAutomationFilters} listed={layout} open={open} onOpen={openAutomation}
    views={<div className={FACE_TOP}>{views}</div>} notice={<AiLimitNotice />} />;
}

function Lifecycle({ place, layout, empty, inlineSearch }: { place: AutomationsPlace; layout: Layout; empty: boolean; inlineSearch: boolean }) {
  const { t } = useTranslation("automations");
  const { automations, query, failed, retry } = layout;
  const open = useOpenAutomation()?.id;
  const facts = useMemo(() => layout.facts.filter(each => hasStage(each, { tab: "lifecycle" })), [layout.facts]);
  const shown = useMemo(() => layout.shown.filter(each => hasStage(each, place)), [layout.shown, place]);
  const filtering = isFiltering(place, query);
  return <div className={FACE_TOP}>
    {!empty && <AutomationFilters place={place} facts={facts} query={query} count={automations && shown.length} inlineSearch={inlineSearch} />}
    <AiLimitNotice />
    {failed && !automations ? <ReadFailure what={t("list.failed")} error={failed} retry={retry} />
      : !automations ? <PendingRegion pending shape="rows" />
      : empty ? <AutomationsEmpty />
      : !shown.length ? <Message tone="empty" size="region" title={t(filtering ? "list.noMatches" : "lifecycle.empty")}
        secondary={filtering ? { label: t("list.clearFilters"), run: clearAutomationFilters } : undefined} />
      : <AutomationLifecycle place={place} shown={shown} open={open} onOpen={id => openAutomation(id, { pane: "about" })} />}
  </div>;
}

function AutomationGroups({ groups, trigger, compact, onOpen }: {
  groups: Layout["groups"]; trigger?: AutomationsPlace["trigger"]; compact: boolean; onOpen: (id: string) => void;
}) {
  const { t } = useTranslation("automations");
  const selected = useOpenAutomation()?.id;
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

const EMPTY_EXAMPLES = ["schedule", "task", "signal"] as const;

function AutomationsEmpty() {
  const { t, i18n } = useTranslation("automations");
  const { t: tree } = useTranslation("tree");
  const writeDisabled = useWriteDisabled();
  const japanese = isJapaneseLocale(i18n.language);
  const docsLabel = japanese ? t("docs.overview") : t("docs.japaneseLabel", { label: t("docs.overview") });
  const request = automationRequest(tree as TFunction);
  const asks = EMPTY_EXAMPLES.map(kind => {
    const words = t(`empty.examples.${kind}`);
    return { name: kind, label: words, words };
  });
  const box = "flex min-w-0 flex-1 flex-col gap-2 rounded-inner bg-raised p-3";
  return <div data-automation-empty data-motion-key="empty" className="w-full py-4">
    <FeatureEmpty lead={t("empty.lead")} exampleMark={t("empty.example")} onPick={exampleInDraft}
      asks={writeDisabled ? undefined : { title: t("empty.examplesTitle"), examples: asks }}
      example={<div className="flex items-stretch gap-2 narrow:flex-col narrow:items-stretch">
        <div className={box}>
          <span className="text-xs font-medium text-muted">{t("empty.request")}</span>
          <p className="m-0 flex-1 text-sm text-ink"><Sentences words={request} /></p>
          {!writeDisabled && <Button type="button" data-automation-guide-start className="self-start"
            onClick={() => startGuide("automation")}>{t("empty.try")}</Button>}
        </div>
        <Icon name="right" className="size-4 flex-none self-center text-soft narrow:rotate-90" />
        <div className={box}>
          <span className="text-xs font-medium text-muted">{t("empty.made")}</span>
          <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
            <dt className="text-muted">{t("empty.madeWhen")}</dt><dd className="m-0">{t("empty.madeWhenValue")}</dd>
            <dt className="text-muted">{t("empty.madeDoes")}</dt><dd className="m-0"><Sentences words={t("empty.madeDoesValue")} /></dd>
            <dt className="text-muted">{t("empty.madeCode")}</dt><dd className="m-0 text-muted"><Sentences words={t("empty.madeCodeValue")} /></dd>
          </dl>
        </div>
      </div>}
      actions={<Button asChild variant="quiet" className="no-underline">
        <a href={automationDocUrl(AUTOMATION_DOCS_ENTRY)} target="_blank" rel="noreferrer" data-automation-docs-entry>
          <Icon name="file" className="size-3.5 flex-none" />
          <span>{docsLabel}</span>
        </a>
      </Button>} />
  </div>;
}

/** What the home's row about the AI limit opens onto: whose limit it is, and until when it holds. */
function AiLimitNotice() {
  const { t } = useTranslation("automations");
  const limit = useAiLimit(), time = useLimitUntil(limit);
  return limit && <Message data-automation-ai-limit tone="caution" size="band" className="my-2 rounded-box"
    title={t("aiLimit.title", { count: limit.calls })}
    description={t("aiLimit.body", { time })} />;
}

function BuiltinNotice() {
  const { t } = useTranslation("automations");
  const seen = usePersonalSettings(state => state.values["automations.builtinNoticeSeen"]);
  const fresh = usePersonalSettings(state => state.fresh);
  const save = usePersonalSettings(state => state.save);
  return seen === false && <div data-automation-builtin-notice className="-mx-2 my-2 flex items-center gap-2 rounded-box bg-hover px-2 py-1 text-sm">
    <Icon name="info" aria-hidden="true" className="size-4 flex-none text-muted" />
    <p className="m-0 min-w-0 flex-1 wrap-break-word"><Sentences words={t("builtin.notice", { badge: t("builtin.badge") })} /></p>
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
  const { label } = item;
  const first = trigger === "signal" ? item.hook.toUpperCase()
    : !trigger && item.withCondition ? [label, t("filter.condition.with")].join(t("join")) : label;
  const second = trigger === "schedule" ? next
    : trigger === "signal" ? last ?? t("list.notArrived")
    : trigger ? condition : action;
  const labeledSecond = trigger === "schedule" ? next && t("list.nextAt", { time: next })
    : trigger === "signal" && last ? t("list.lastArrivedAt", { time: last }) : second;
  const stats = automation.stats;
  const total = stats && startsText(t, item, stats.calls);
  const statsParts = stats && (stats.calls > 0 || stats.durationMs > 0 || stats.tokens > 0)
    ? [total, stats.durationMs > 0 ? statsDurationText(stats.durationMs, t, treeT) : null, stats.tokens > 0 ? tokenText(stats.tokens) : null].filter(Boolean) as string[]
    : [];
  const statsText = statsParts.join(t("join"));
  const statsTitle = stats && statsParts.length
    ? [
        `${t("stats.calls")}${t("colon")}${total}`,
        `${t("stats.duration")}${t("colon")}${statsDurationText(stats.durationMs, t, treeT)}`,
        `${t("stats.tokens")}${t("colon")}${stats.tokens > 0 ? tokenText(stats.tokens) : "—"}`,
      ].join(t("join"))
    : undefined;
  const factsLine = [first, labeledSecond, compact && statsText].filter(Boolean).join(t("join"));
  const attention = trigger === "signal" ? null : automationAttention(automation);
  const recent = recentRuns(item, attention, trigger === "signal", t);
  const marked = automation.builtin || shownMarks(automation, attention, true).length > 0;
  const marks = marked && <>{automation.builtin && <BuiltinMark />}<AutomationMark automation={automation} attention={attention} switched /></>;
  return <li ref={row} data-automation-row={automation.id} data-motion-key={automation.id} aria-current={open ? "true" : undefined}
    className={cn(LIST_ROW, "flex items-center gap-2 py-2 aria-[current=true]:[--row-ground:var(--tint)]")}>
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
    <div className="relative z-1 flex w-8 flex-none items-center justify-end">
      <AutomationToggle automation={automation} variant="row" />
    </div>
  </li>;
}

/** What a row says of lately: what asks for a look, then the day's counts (left out where a failure or a stop is said). */
function recentRuns(item: AutomationFacts, attention: ReturnType<typeof automationAttention>, signal: boolean,
  t: ReturnType<typeof useTranslation<"automations">>["t"]) {
  const day = attention?.band ? null : item.automation.day;
  const dayParts: { text: string; failed?: boolean }[] = [];
  if (day) {
    if (signal && day.arrivals) dayParts.push({ text: startsText(t, item, day.arrivals) });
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

function AllRuns({ place, layout, empty, inlineSearch }: {
  place: AutomationsPlace; layout: Layout; empty: boolean; inlineSearch: boolean;
}) {
  const { t } = useTranslation("automations");
  const { automations, facts, shown, query, failed, retry } = layout;
  const project = useViewStore(state => state.project);
  const names = useMemo(() => new Map(shown.map(({ automation }) => [automation.id, automation.name])), [shown]);
  const ids = useMemo(() => automations && project === null && shown.length === automations.length ? null : [...names.keys()], [automations, names, project, shown.length]);
  const read = useAllResults(project, ids, place.result ?? "all", !!automations);
  const filtering = isFiltering(place, query);
  return <div data-automation-runs-all className={FACE_TOP}>
    {!empty && <AutomationFilters place={place} facts={facts} query={query} count={undefined} inlineSearch={inlineSearch} />}
    <AiLimitNotice />
    {failed && !automations ? <ReadFailure what={t("list.failed")} error={failed} retry={retry} />
      : empty ? <AutomationsEmpty />
      : <div className="pt-2"><RunResults read={read} names={names} onOpen={result => openAutomation(result.automationId, resultView(result))}
        empty={<Message tone="empty" size="region" title={t(filtering ? "runs.emptyFiltered" : "runs.empty")}
          secondary={filtering ? { label: t("list.clearFilters"), run: clearAutomationFilters } : undefined} />} /></div>}
  </div>;
}
