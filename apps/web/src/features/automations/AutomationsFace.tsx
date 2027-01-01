import { Fragment, useEffect, useLayoutEffect, useId, useMemo, useRef, useState, type ComponentProps, type Ref } from "react";
import { useComposedRefs } from "radix-ui/internal";
import { useTranslation } from "react-i18next";
import { LIST_ROW, ROW_COVER } from "@/components/ui/list-row";
import { Words } from "@/components/ui/words";
import { useWorkspaceWritable } from "@/data/queries";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Message } from "@/components/ui/message";
import { PendingRegion, ReadFailure } from "@/components/ui/loadable";
import { TaskId } from "@/components/ui/task-id";
import { useWidthBucket } from "@/lib/element-width";
import { useHeldPress } from "@/lib/held-press";
import { useListMotion } from "@/lib/motion";
import type { DataAttributes } from "@/lib/data-attributes";
import { cn } from "@/lib/utils";
import { offRow } from "@/domain/automations";
import { formatLogTime } from "@/domain/time";
import { tokenText } from "@/domain/tokens";
import { automationViewOf } from "@/domain/viewer-target";
import { useNow } from "@/state/clock";
import { useNarrow, useViewStore } from "@/state/view-store";
import { startGuide } from "@/features/guide/guide-state";
import { useVisibleTaskTab } from "@/features/inbox/desk-tabs";
import { SectionHead } from "@/features/tree/SectionHead";
import { automationAttention } from "./attention";
import { AutomationCalendar } from "./AutomationCalendar";
import { AutomationFilters, isFiltering } from "./AutomationFilters";
import { AutomationLifecycle } from "./AutomationLifecycle";
import { AttentionLabel, AutomationMark, AutomationScopeTile, isCompact, shownMarks } from "./AutomationMark";
import { AutomationsEmpty } from "./AutomationsEmpty";
import { AutomationToggle } from "./AutomationToggle";
import { useAllResults, useUpcoming } from "./data";
import { useAiLimit, useLimitUntil } from "./home-data";
import { AUTOMATION_DOCS_ENTRY, automationDocUrl, isJapaneseLocale } from "./docs";
import type { AutomationFacts } from "./filters";
import { byEvent, hasStage } from "./lifecycle";
import { GROUP_MARK, toggleAutomationGroup, startsText, useAutomationListLayout } from "./list";
import { openListedAutomation } from "@/features/inbox/state";
import type { AutomationsPlace, OpenAutomation } from "./place";
import { RunResults, resultView } from "./RunResults";
import { clearFilters, type AutomationsStand } from "./stand";
import { nextText, statsDurationText } from "./words";
import { measureScrollGutter } from "@/lib/scroll-gutter";

type Layout = ReturnType<typeof useAutomationListLayout>;
/** The mark column every row and heading starts with, and the room between it and the words. */
const ROW_GRID = "grid min-w-0 flex-1 grid-cols-[var(--lead)_minmax(0,1fr)] items-baseline gap-x-2 gap-y-0.5";
/** The room over what the face shows. Each view holds its own, so that the calendar's heading keeps it while it stands still. */
const FACE_TOP = "pt-3 narrow:pt-2";
const ROW_NAME = "min-w-0 text-start text-base text-ink";

const moveFace: AutomationsStand["move"] = (place, query) => {
  const { showAutomations, setQuery } = useViewStore.getState();
  showAutomations(place);
  if (query !== undefined) setQuery(query);
};

/** The automations as a face of the app, narrowed by its search. */
export function AutomationsFace({ place, inlineSearch = false }: { place: AutomationsPlace; inlineSearch?: boolean }) {
  const query = useViewStore(state => state.query), search = useViewStore(state => state.setQuery), opened = useOpenAutomation("automations");
  return <AutomationsBoard stand={{ place, query, appSearch: true, move: moveFace, search, open: openListedAutomation, opened }} inlineSearch={inlineSearch}
    data-list-scroll className="pane-read" />;
}

/** The automations in their views, wherever they stand. */
export function AutomationsBoard({ stand, inlineSearch, className, ref, ...port }: {
  stand: AutomationsStand; inlineSearch: boolean; className?: string; ref?: Ref<HTMLElement>;
} & DataAttributes) {
  const { t } = useTranslation("automations");
  const { place } = stand, layout = useAutomationListLayout(stand);
  const narrow = useNarrow();
  const paneRef = useRef<HTMLElement>(null), [pane, setPane] = useState<HTMLElement | null>(null);
  const sectionRef = useComposedRefs<HTMLElement>(paneRef, setPane, measureScrollGutter, ref);
  useHeldPress(pane);
  const compact = useWidthBucket(paneRef, isCompact, { initialWidth: narrow ? 360 : 960, ignoreZero: true });
  // A view opens at its top, whatever the one before was read down to.
  const viewed = useRef(place.tab);
  useLayoutEffect(() => {
    if (viewed.current === place.tab) return;
    viewed.current = place.tab;
    if (paneRef.current) paneRef.current.scrollTop = 0;
  }, [place.tab]);
  const view: View = { stand, layout, empty: !!layout.automations && !layout.automations.length, inlineSearch };
  // Headings and rows stand on two left edges: their marks on the controls' edge, their words one mark column further.
  return <section {...port} ref={sectionRef} data-automations aria-label={t("list.title")}
    className={cn("@container scroll-pb-(--list-foot) scroll-body flex min-h-0 flex-1 flex-col pb-(--list-foot)", className)}>
    <div className="max-w-[1180px] pb-8">
      {place.tab === "runs"
        ? <AllRuns view={view} />
        : place.tab === "calendar" ? <Calendar view={view} />
        : place.tab === "lifecycle" ? <Lifecycle view={view} />
        : <AutomationDirectory view={view} compact={compact} />}
    </div>
  </section>;
}

type View = { stand: AutomationsStand; layout: Layout; /** No automation has been made yet. */ empty: boolean; inlineSearch: boolean };

/** The ways to the other views and what narrows this one. `count`: how many are left, where the view says so. */
function ViewFilters({ view: { stand, layout, inlineSearch }, count }: { view: View; count?: number }) {
  return <AutomationFilters stand={stand} facts={layout.facts} query={layout.query} count={count} inlineSearch={inlineSearch} />;
}

/**
 * One view of the face. The ways to the others come first and any notice under them, so that going from one to the next
 * leaves them in place; then what stands in for `children` until there are automations to show. `pending`: what is
 * drawn while they are read, where the view does not draw that itself.
 */
function ViewFrame({ view, count, pending, className, children, ...rest }: ComponentProps<"div"> & {
  view: View; count?: number; pending?: ComponentProps<typeof PendingRegion>["shape"];
}) {
  const { t } = useTranslation("automations");
  const { layout: { automations, failed, retry }, empty } = view;
  return <div {...rest} className={cn(FACE_TOP, className)}>
    {!empty && <ViewFilters view={view} count={count} />}
    <AiLimitNotice />
    {failed && !automations ? <ReadFailure size="pane" what={t("list.failed")} error={failed} retry={retry} />
      : !automations && pending ? <PendingRegion pending shape={pending} />
      : empty ? <NoAutomations />
      : children}
  </div>;
}

/** Said where a view has nothing to show: `narrowed` where that is for what it is narrowed by, which is let go of there. */
function NothingShown({ view: { stand }, narrowed, otherwise }: { view: View; narrowed: string; otherwise: string }) {
  const { t } = useTranslation("automations");
  const filtering = isFiltering(stand);
  return <Message tone="empty" size="region" title={filtering ? narrowed : otherwise}
    secondary={filtering ? { label: t("list.clearFilters"), run: () => clearFilters(stand) } : undefined} />;
}

function AutomationDirectory({ view, compact }: { view: View; compact: boolean }) {
  const { t } = useTranslation("automations");
  const { stand, layout: { automations, groups, shown } } = view;
  // A row switched on or off changes groups: it moves there, and the rows and headings around it make room.
  const list = useRef<HTMLDivElement>(null);
  useListMotion(list, [groups]);
  return <ViewFrame ref={list} data-automation-table className="relative" view={view} count={automations && shown.length} pending="automations">
    {shown.length ? <AutomationGroups groups={groups} trigger={stand.place.trigger} compact={compact} selected={stand.opened?.id} onOpen={stand.open} />
      : <NothingShown view={view} narrowed={t("list.noMatches")} otherwise={t("list.noMatches")} />}
  </ViewFrame>;
}

/** The automation open beside the list, whose rows are marked: on a desk its tab outlives a move to another view of the list. */
export function useOpenAutomation(desk: string): OpenAutomation | null {
  const opened = useViewStore(state => state.automation);
  const { value } = useVisibleTaskTab(desk, ref => ref.kind === "automation-preview" || ref.kind === "automation" ? ref : undefined);
  return useMemo(() => !value ? opened : value.kind === "automation" ? { id: value.automationId, ...automationViewOf(value) } : value, [value, opened]);
}

function Calendar({ view }: { view: View }) {
  const { stand } = view, { place, move, open, opened } = stand;
  if (view.empty) return <ViewFrame view={view} />;
  // It is shown beside a task too, and says itself what could not be read: its heading stays over that.
  return <AutomationCalendar place={place} onMove={change => move({ ...place, ...change })} onClear={() => clearFilters(stand)} listed={view.layout} open={opened} onOpen={open}
    views={<div className={FACE_TOP}><ViewFilters view={view} /></div>} notice={<AiLimitNotice />} />;
}

function Lifecycle({ view }: { view: View }) {
  const { t } = useTranslation("automations");
  const { stand: { place, open, opened }, layout } = view;
  const facts = useMemo(() => layout.facts.filter(each => hasStage(each, { tab: "lifecycle" })), [layout.facts]);
  const shown = useMemo(() => layout.shown.filter(each => hasStage(each, place)), [layout.shown, place]);
  const registered = useMemo(() => layout.facts.some(byEvent), [layout.facts]);
  return <ViewFrame view={{ ...view, layout: { ...layout, facts } }} pending="rows">
    {!registered ? <AutomationsEmpty of="event" title={t("lifecycle.empty")} />
      : shown.length ? <AutomationLifecycle place={place} shown={shown} open={opened?.id} onOpen={id => open(id, { pane: "about" })} />
      : <NothingShown view={view} narrowed={t("list.noMatches")} otherwise={t("lifecycle.empty")} />}
  </ViewFrame>;
}

function AutomationGroups({ groups, trigger, compact, selected, onOpen }: {
  groups: Layout["groups"]; trigger?: AutomationsPlace["trigger"]; compact: boolean; selected: string | undefined; onOpen: (id: string) => void;
}) {
  const { t } = useTranslation("automations");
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

/** No automation at all, whichever view is open: with none, the views and the help in their bar are not drawn. */
function NoAutomations() {
  const { t, i18n } = useTranslation("automations");
  const writable = useWorkspaceWritable();
  const docsLabel = isJapaneseLocale(i18n.language) ? t("docs.overview") : t("docs.japaneseLabel", { label: t("docs.overview") });
  return <AutomationsEmpty of="any" title={t("list.none")} description={t("examples.about")} actions={<>
    {writable && <Button type="button" variant="quiet" data-automation-guide-start onClick={() => startGuide("automation")}>
      <Icon name="play" className="size-3.5 flex-none" />{t("help.tour")}
    </Button>}
    <Button asChild variant="quiet" className="no-underline">
      <a href={automationDocUrl(AUTOMATION_DOCS_ENTRY)} target="_blank" rel="noreferrer" data-automation-docs-entry>
        <Icon name="file" className="size-3.5 flex-none" />
        <Words>{docsLabel}</Words>
      </a>
    </Button>
  </>} />;
}

/** What the home's row about the AI limit opens onto: whose limit it is, and until when it holds. */
function AiLimitNotice() {
  const { t } = useTranslation("automations");
  const limit = useAiLimit(), time = useLimitUntil(limit);
  return limit && <Message data-automation-ai-limit tone="caution" size="band" className="my-2 rounded-box"
    title={t("aiLimit.title", { count: limit.calls })}
    description={t("aiLimit.body", { time })} />;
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
  const marks = shownMarks(automation, attention, true).length > 0 && <AutomationMark automation={automation} attention={attention} switched />;
  return <li ref={row} data-automation-row={automation.id} data-motion-key={automation.id} aria-current={open ? "true" : undefined} {...offRow(automation, open)}
    className={cn(LIST_ROW, "flex items-center gap-3 py-2 narrow:gap-2 aria-[current=true]:[--row-ground:var(--tint)]")}>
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
    <div className="relative z-1 flex flex-none items-center">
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

function AllRuns({ view }: { view: View }) {
  const { t } = useTranslation("automations");
  const { stand: { place, open }, layout: { automations, shown } } = view;
  const project = useViewStore(state => state.project);
  const names = useMemo(() => new Map(shown.map(({ automation }) => [automation.id, automation.name])), [shown]);
  const ids = useMemo(() => automations && project === null && shown.length === automations.length ? null : [...names.keys()], [automations, names, project, shown.length]);
  const read = useAllResults(project, ids, place.result ?? "all", !!automations);
  return <ViewFrame data-automation-runs-all view={view}>
    <div className="pt-2"><RunResults read={read} names={names} onOpen={result => open(result.automationId, resultView(result))}
      empty={<NothingShown view={view} narrowed={t("runs.emptyFiltered")} otherwise={t("runs.empty")} />} /></div>
  </ViewFrame>;
}
