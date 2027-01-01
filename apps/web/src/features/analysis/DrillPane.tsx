import { useTranslation } from "react-i18next";
import { analysisDrillSources } from "@alpacawork/contract/analysis-place";
import { Button } from "@/components/ui/button";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { Seg } from "@/components/ui/tabs";
import { openInboxCheck, openInboxDeliverable, openInboxTurns } from "@/features/inbox/state";
import { CheckFolderTag } from "@/features/reader/turns/Checklist";
import { FilterChip } from "./CompareFilters";
import { Note } from "./CompareParts";
import { useDrilldown, useUsageChoices } from "./data";
import type { DrilldownView } from "./contract";
import { ItemRow, PageTail, RowId, SubjectRow, TaskLink, detailDrill, openAnalysisItem } from "./DetailRows";
import { format, instant, spanLabel } from "./format";
import { choicePage, LaunchChips, type SeriesBy } from "./launch-choices";
import { costColumn, drillMeasure, drillWords, heading, listCount, showsDays } from "./lists";
import { openLayer } from "./open";
import { amounts, Figure, LinkButton } from "./OverviewParts";
import { ReadPart, Shown } from "./parts";
import { FAILURE_CAUSES, type AnalysisPlace, type DrilldownSelection, type DrillPlace, type FailureCause } from "./place";
import { EFFORT_NONE } from "./series";
import { Swap, WaitFor } from "./swap";
import { TaskList, useArranged } from "./TaskList";

/** What a tab's rows are: launches and turns are times, the rest are things. */
const rowsOf = (tab: DrilldownView["tab"]) => tab === "runs" || tab === "launches" || tab === "turns" || tab === "sendBacks" ? "times" : "tasks";
/** The dimensions a chip narrows the launches by; the others are said on a line of their own. */
const CHIPS: ReadonlySet<string> = new Set(["model", "effort"]);

function RunFilters({ project, selection, dimension, update }: {
  project: string | null; selection: DrillPlace; dimension: DrilldownView["dimension"]; update: (patch: Partial<DrilldownSelection>) => void;
}) {
  const { t } = useTranslation("analysis");
  const reads = { model: useUsageChoices(project, "model"), effort: useUsageChoices(project, "effort") };
  // A row of a breakdown narrows as its own filter would; its value is named by the answer.
  const valueOf = (by: SeriesBy) => selection[by] ?? (selection.by !== by ? null
    : !dimension ? "…" : dimension.status === "unrecorded" ? EFFORT_NONE : dimension.label);
  const page = (by: SeriesBy) => reads[by].data ? choicePage(by, reads[by].data, reads[by]) : null;
  return <div role="group" aria-label={t("overview.filters")} className="flex flex-wrap gap-2">
    {selection.source === "runFailures" && <FilterChip label={t("overview.metric.cause")} value={selection.cause ?? undefined} none={t("overview.allCauses")}
      choices={FAILURE_CAUSES.map(cause => ({ key: cause, label: t(`overview.failure.${cause}`) }))} onChange={cause => update({ cause: (cause ?? null) as FailureCause | null })} />}
    <LaunchChips filter={{ model: valueOf("model"), effort: valueOf("effort") }} pages={{ model: page("model"), effort: page("effort") }}
      onChange={(by, value) => update({ ...selection.by === by ? { by: undefined, key: undefined } : {}, [by]: value })} />
  </div>;
}

export function DrillPane({ place, project }: { place: AnalysisPlace; project: string | null }) {
  const chosen = place.drill!;
  return <Swap choice={{ project, span: place.span, filters: {}, drill: chosen }}>{({ project, span, drill }) =>
    <Drill place={{ ...place, span }} project={project} selection={drill} chosen={chosen} />}</Swap>;
}

/** `selection`: the one whose records are drawn; `chosen`: the one its controls are set to. */
function Drill({ place, project, selection, chosen }: { place: AnalysisPlace; project: string | null; selection: DrillPlace; chosen: DrillPlace }) {
  const { t } = useTranslation("analysis");
  const arranged = useArranged();
  const query = useDrilldown(project, place.span, selection, selection.tab === "tasks" ? arranged : undefined);
  const pages = query.data?.pages ?? [], current = pages[0];
  const { title, about } = drillWords(selection);
  const dimension = current?.dimension;
  const axisLabel = dimension?.status === "noRun" ? t("overview.metric.noRun")
    : dimension?.status === "unrecorded" ? t("usage.effortNone") : dimension?.label;
  const update = (patch: Partial<DrilldownSelection>) => detailDrill(place, { ...chosen, ...patch });
  const tabs = analysisDrillSources[selection.source].tabs;
  const days = current?.head.period ?? selection.days ?? ("from" in place.span ? place.span : null);
  const count = current && (current.tab === "tasks" ? listCount(current.total) : format(rowsOf(current.tab), current.total));
  // How many records the tasks hold, where a task holds more than one; a search counts only the tasks it finds.
  const records = current?.tab === "tasks" && !arranged.text && current.matches !== undefined && current.matches !== current.total
    ? `${t("overview.metric.matchedRecords")} ${format("tasks", current.matches)}` : null;
  const runs = selection.source === "runFailures" || selection.source === "launches";
  return <div className="space-y-3 pb-5" data-analysis-detail="drill">
    <header>
      <h3 className="mb-1 text-xl font-semibold break-words narrow:hidden">{count ? heading(title, count) : title}</h3>
      <p className="text-xs text-pretty text-soft">{count && <span className="hidden narrow:inline">{count}{t("sep")}</span>}{[days && spanLabel(days.from, days.to), ...about, records].filter(Boolean).join(t("sep"))}</p>
    </header>
    {selection.by && !(runs && CHIPS.has(selection.by)) && <div className="flex items-center gap-2 text-sm text-muted">
      <span className="min-w-0 break-words">{[t(`usage.by.${selection.by}`), axisLabel].filter(Boolean).join(t("sep"))}</span>
      <Button type="button" variant="quiet" onClick={() => update({
        source: selection.source === "dimensionAcceptance" ? "acceptance" : selection.source, by: undefined, key: undefined,
      })}>{t("overview.clearDimension")}</Button>
    </div>}
    {tabs.length > 1 && <Seg label={title} value={chosen.tab} onChange={tab => update({ tab, subjectMissing: false })}
      items={tabs.map(tab => [tab, t(`overview.tab.${tab}`)])} />}
    {runs && <RunFilters project={project} selection={chosen} dimension={dimension} update={update} />}
    {selection.source === "checkNg" && selection.tab === "history" &&
      <label className="flex items-center gap-2 text-sm text-muted">
        <input type="checkbox" name="subjectMissing" checked={chosen.subjectMissing} onChange={event => update({ subjectMissing: event.target.checked })} />
        {t("overview.metric.subjectMissing")}
      </label>}
    {!current ? <ReadPart whole reads={[query]} skeleton={<RegionSkeleton shape="analysisList" />}>
      {() => null}
    </ReadPart> : <>
      {current.tab === "subjects" && <div className="grid gap-x-4 rounded-control border border-line p-2 sm:grid-cols-2">
        {Object.entries(current.outcomes).map(([kind, count]) =>
          <Figure key={kind} label={t(`overview.metric.${kind}`)} value={format("tasks", count)} />)}
        <Figure label={t("overview.metric.subjectMissing")} value={format("tasks", current.withoutSubject)}
          open={current.withoutSubject ? () => update({ tab: "history", subjectMissing: true }) : undefined} />
      </div>}
      {current.tab === "tasks" ? <DrillTasks key={JSON.stringify(selection)} selection={selection} query={query} pages={pages} arranged={arranged} days={days} /> : <Shown current={!query.isPlaceholderData && !query.behind} className="space-y-3">
        {current.total === 0 && <p className="text-sm text-muted">{t("overview.empty")}</p>}
        <ul className="divide-y divide-line">{pages.map((page, at) => <DrillRows key={at} page={page} />)}</ul>
        <PageTail query={query} total={current.total} shown={pages.reduce((sum, page) => sum + page.rows.length, 0)} />
      </Shown>}
      <WaitFor reads={[query]} />
    </>}
  </div>;
}

function DrillTasks({ selection, query, pages, arranged, days }: {
  selection: DrillPlace; query: ReturnType<typeof useDrilldown>; pages: DrilldownView[]; arranged: ReturnType<typeof useArranged>; days: { from: string; to: string } | null;
}) {
  const { t } = useTranslation("analysis");
  const { head, total } = pages[0]!, measure = drillMeasure(selection);
  const rows = pages.flatMap(page => page.tab === "tasks" ? page.rows.map(row => ({ ...row, id: row.task })) : []);
  // What each accepted task cost stops at its first acceptance, so it may be less than what the task cost in the days shown.
  const costs = selection.facet === "cost";
  return <>
    {costs && <div>
      <Note className="text-xs">{t("list.acceptedCostNote")}</Note>
      <LinkButton onClick={() => openLayer({ list: { set: "used", value: "cost", group: null, member: null, ...selection.days && { days: selection.days } } })}>{t("list.openPeriodCost")}</LinkButton>
    </div>}
    <TaskList query={query} rows={rows} total={total} zone={head.timeZone} arranged={arranged} cost={costs ? null : costColumn(selection.source === "launches")}
    days={showsDays({ set: analysisDrillSources[selection.source].set === "used" ? "used" : "accepted" }, days)}
    amount={measure ? { label: measure.column, sorted: true, cell: measure.write } : undefined}
    note={measure && !measure.amount ? row => amounts({ tokens: row.tokens, ms: row.runMs }) : undefined} />
  </>;
}

function DrillRows({ page }: { page: DrilldownView }) {
  const { t } = useTranslation("analysis");
  const zone = page.head.timeZone;
  switch (page.tab) {
    case "tasks": return null;
    case "subjects": return <>{page.rows.map(row => <SubjectRow key={row.event} row={row} zone={zone} />)}</>;
    case "history": return <>{page.rows.map(row => <li key={row.event} className="py-2">
      <TaskLink task={row.task} title={row.text} note={row.folder && <CheckFolderTag path={row.folder} />} event={String(row.event)}>
        <span className="shrink-0 font-mono text-xs text-muted">{row.item} · {row.verdict.toUpperCase()}</span>
      </TaskLink>
      <p className="text-xs text-muted">{instant(row.at, zone)}{row.run && ` · ${row.run}`}</p>
      {row.note && <p className="mt-1 whitespace-pre-wrap break-words text-sm">{row.note}</p>}
      {!row.hasSubject && <p className="mt-1 text-xs text-muted">{t("overview.metric.subjectMissing")}</p>}
      <Button type="button" variant="quiet" onClick={() => openAnalysisItem(row.task, () => openInboxCheck(row.task, row.item, row.event))}>
        {t("overview.metric.history")}
      </Button>
    </li>)}</>;
    case "sendBacks": return <>{page.rows.map(row => <li key={row.event}><TaskLink task={row.task} event={row.event} title={instant(row.at, zone)} /></li>)}</>;
    case "deliverables": return <>{page.rows.map(row => <li key={row.id}>
      <ItemRow id={<span className="min-w-[8ch] shrink-0 font-mono text-xs text-muted">{row.latest}</span>} title={row.name}
        onOpen={() => openAnalysisItem(row.task, () => openInboxDeliverable(row.task, row.id, { version: Number(row.latest.split("@")[1]) }))}>
        <span className="shrink-0 text-xs tabular-nums text-muted">{t("list.versions", { count: row.versions })}</span></ItemRow>
    </li>)}</>;
    case "runs":
    case "launches": return <>{page.rows.map(row => <li key={row.run} className="py-2">
      <TaskLink task={row.task} title={row.model}><span className="shrink-0 font-mono text-xs text-muted">{row.run}</span></TaskLink>
      <p className="break-words text-xs text-muted">{instant(row.startedAt, zone)} · {"cause" in row ? t(`overview.failure.${row.cause}`) : t(`overview.runState.${row.state}`)} · {amounts({ tokens: row.tokens, ms: row.runMs })}</p>
      {"followUp" in row && row.followUp && <p className="mt-1 text-xs text-muted">
        {t(`overview.metric.${row.followUp.relation}`)} · {row.followUp.run}
      </p>}
    </li>)}</>;
    case "turns": return <>{page.rows.map(row => <li key={row.turn}>
      <ItemRow id={<RowId id={row.task} />} title={row.title} note={<>{instant(row.from, zone)} · {amounts({ times: row.launches, tokens: row.tokens, ms: row.runMs })}</>}
        onOpen={() => openAnalysisItem(row.task, () => openInboxTurns(row.task, row.historyTurn ?? row.turn))} />
    </li>)}</>;
  }
}
