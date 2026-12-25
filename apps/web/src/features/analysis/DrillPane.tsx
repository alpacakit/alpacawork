import { useTranslation } from "react-i18next";
import { analysisDrillSources } from "@alpacawork/contract/analysis-place";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { Seg } from "@/components/ui/tabs";
import { openInboxCheck, openInboxDeliverable, openInboxTurns } from "@/features/inbox/state";
import { CheckFolderTag } from "@/features/reader/turns/Checklist";
import { useDrilldown } from "./data";
import type { DrilldownView } from "./contract";
import { DetailHeading, PageTail, SubjectRow, TaskLink, detailDrill, openAnalysisItem } from "./DetailRows";
import { duration, format, instant } from "./format";
import { Figure } from "./OverviewParts";
import { ReadPart } from "./parts";
import { FAILURE_CAUSES, type AnalysisPlace, type DrilldownSelection, type DrillPlace, type FailureCause } from "./place";
import { EFFORT_NONE } from "./series";

const details = (row: { count?: number; tokens: number | null; runMs: number | null }) => [
  row.count === undefined || row.count === 1 ? null : format("times", row.count),
  row.tokens === null ? null : format("tokens", row.tokens),
  row.runMs === null ? null : duration(row.runMs),
].filter(Boolean).join(" · ");

function RunFilters({ selection, dimension, update }: {
  selection: DrillPlace; dimension: DrilldownView["dimension"]; update: (patch: Partial<DrilldownSelection>) => void;
}) {
  const { t } = useTranslation("analysis");
  const failures = selection.source === "runFailures";
  const axisModel = selection.by === "model" ? dimension?.label : undefined;
  const axisEffort = selection.by === "effort" && dimension
    ? dimension.status === "unrecorded" ? EFFORT_NONE : dimension.label : undefined;
  const model = selection.model ?? axisModel ?? "";
  const effort = selection.effort ?? axisEffort ?? "";
  return <form className="mb-3 grid grid-cols-2 gap-2" key={`${model}|${effort}|${selection.cause}`}
    onSubmit={event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const nextModel = String(fields.get("model") ?? "").trim();
      const nextEffort = fields.get("effortMissing") ? EFFORT_NONE : String(fields.get("effort") ?? "").trim();
      const replacedAxis = (selection.by === "model" && nextModel !== model) || (selection.by === "effort" && nextEffort !== effort);
      update({ by: replacedAxis ? undefined : selection.by, key: replacedAxis ? undefined : selection.key,
        model: !replacedAxis && axisModel ? null : nextModel || null,
        effort: !replacedAxis && axisEffort ? null : nextEffort || null, cause: (fields.get("cause") || null) as FailureCause | null });
    }}>
    {failures && <label className="col-span-2 text-xs text-muted">
      <span>{t("overview.metric.cause")}</span>
      <NativeSelect name="cause" defaultValue={selection.cause ?? ""} className="mt-1 block w-full text-ink">
        <option value="">{t("overview.allCauses")}</option>
        {FAILURE_CAUSES.map(cause => <option key={cause} value={cause}>{t(`overview.failure.${cause}`)}</option>)}
      </NativeSelect>
    </label>}
    <label className="min-w-0 text-xs text-muted">{t("overview.metric.model")}
      <Input name="model" className="mt-1" defaultValue={model} placeholder={t("overview.allModels")} />
    </label>
    <label className="min-w-0 text-xs text-muted">{t("overview.metric.effort")}
      <Input name="effort" className="mt-1" defaultValue={effort === EFFORT_NONE ? "" : effort}
        placeholder={t("overview.allEfforts")} />
    </label>
    <label className="flex items-center gap-1.5 text-xs text-muted"><input type="checkbox" name="effortMissing"
      defaultChecked={effort === EFFORT_NONE} />{t("usage.effortNone")}</label>
    <Button type="submit" variant="outline" className="justify-self-end">{t("overview.filters")}</Button>
  </form>;
}

export function DrillPane({ place, project }: { place: AnalysisPlace; project: string | null }) {
  const { t } = useTranslation("analysis");
  const selection = place.drill!;
  const query = useDrilldown(project, place.span, selection);
  const pages = query.data?.pages ?? [];
  const first = pages[0];
  const title = t(`overview.source.${selection.source}`);
  const current = first && !query.isPlaceholderData ? first : undefined;
  const dimension = current?.dimension;
  const axisLabel = dimension?.status === "noRun" ? t("overview.metric.noRun")
    : dimension?.status === "unrecorded" ? t("usage.effortNone") : dimension?.label;
  const facts = [
    selection.check,
    selection.metric && t(`overview.metric.${selection.metric}`),
    selection.facet && t(`overview.metric.${selection.facet === "corrected" && selection.source === "acceptance" ? "withCorrections" : selection.facet}`),
    selection.cause && t(`overview.failure.${selection.cause}`),
    selection.decisionBy && t(`overview.metric.${selection.decisionBy}`),
    selection.decisionCode && t(`overview.decision.${selection.decisionCode}`),
    selection.decisionCause && t(`cause.${selection.decisionCause}`),
    selection.decisionAspect && t(`aspect.${selection.decisionAspect}`),
  ].filter(Boolean);
  const update = (patch: Partial<DrilldownSelection>) => detailDrill(place, { ...selection, ...patch });
  const tabs = analysisDrillSources[selection.source].tabs;
  const total = current?.total ?? null;
  const days = current?.head.period ?? selection.days ?? ("from" in place.span ? place.span : null);
  return <div className="space-y-3 pb-5" data-analysis-detail="drill">
    {days && <DetailHeading title={title} days={days} named>
      {facts.length > 0 && <p className="mt-1 break-words text-xs text-muted">{facts.join(" · ")}</p>}
    </DetailHeading>}
    {!days && <h3 className="text-xl font-semibold narrow:hidden">{title}</h3>}
    {selection.by && <div className="flex items-center gap-2 text-sm text-muted">
      <span className="min-w-0 break-words">{[t(`usage.by.${selection.by}`), axisLabel].filter(Boolean).join(" · ")}</span>
      <Button type="button" variant="quiet" onClick={() => update({
        source: selection.source === "dimensionAcceptance" ? "acceptance" : selection.source, by: undefined, key: undefined,
      })}>{t("overview.clearDimension")}</Button>
    </div>}
    {tabs.length > 1 && <Seg label={title} value={selection.tab} onChange={tab => update({ tab, subjectMissing: false })}
      items={tabs.map(tab => [tab, t(`overview.tab.${tab}`)])} />}
    {(selection.source === "runFailures" || selection.source === "launches") && (!selection.by || current) &&
      <RunFilters selection={selection} dimension={dimension} update={update} />}
    {selection.source === "checkNg" && selection.tab === "history" &&
      <label className="flex items-center gap-2 text-sm text-muted">
        <input type="checkbox" name="subjectMissing" checked={selection.subjectMissing} onChange={event => update({ subjectMissing: event.target.checked })} />
        {t("overview.metric.subjectMissing")}
      </label>}
    {!current ? <ReadPart set={{ data: null, current: false, reads: [query] }} skeleton={<RegionSkeleton shape="analysisList" />}>
      {() => null}
    </ReadPart> : <>
      <Figure label={t(`overview.tab.${current.tab}`)} value={format("plain", total!)} />
      {current.tab === "tasks" && current.matches !== undefined && current.matches !== total &&
        <Figure label={t("overview.metric.matchedRecords")} value={format("plain", current.matches)} />}
      {current.tab === "subjects" && <div className="grid gap-x-4 rounded-control border border-line p-2 sm:grid-cols-2">
        {Object.entries(current.outcomes).map(([kind, count]) =>
          <Figure key={kind} label={t(`overview.metric.${kind}`)} value={format("plain", count)} />)}
        <Figure label={t("overview.metric.subjectMissing")} value={format("plain", current.withoutSubject)}
          open={current.withoutSubject ? () => update({ tab: "history", subjectMissing: true }) : undefined} />
      </div>}
      {total === 0 && <p className="text-sm text-muted">{t("overview.empty")}</p>}
      <ul className="divide-y divide-line">{pages.filter(page => page.tab === current.tab).map((page, at) => <DrillRows key={at} page={page} />)}</ul>
      <PageTail query={query} total={total!} shown={pages.reduce((sum, page) => sum + page.rows.length, 0)} />
    </>}
  </div>;
}

function DrillRows({ page }: { page: DrilldownView }) {
  const { t } = useTranslation("analysis");
  const zone = page.head.timeZone;
  switch (page.tab) {
    case "tasks": return <>{page.rows.map(row => <li key={row.task}>
      <TaskLink task={row.task} title={row.title}>
        <span className="max-w-[40%] shrink-0 self-start text-end text-xs tabular-nums text-muted">{details(row)}</span>
      </TaskLink>
    </li>)}</>;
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
    case "deliverables": return <>{page.rows.map(row => <li key={row.id} className="flex items-baseline gap-x-2 py-1">
      <Button type="button" variant="quiet" className="h-auto min-w-0 flex-1 items-baseline justify-start gap-x-2 px-0 whitespace-normal text-start text-ink"
        onClick={() => openAnalysisItem(row.task, () => openInboxDeliverable(row.task, row.id, { version: Number(row.latest.split("@")[1]) }))}>
        <span className="min-w-[8ch] shrink-0 font-mono text-xs text-muted">{row.latest}</span><span className="min-w-0 break-words">{row.name}</span>
      </Button>
      <span className="shrink-0 text-xs tabular-nums text-muted">{format("plain", row.versions)}</span>
    </li>)}</>;
    case "runs":
    case "launches": return <>{page.rows.map(row => <li key={row.run} className="py-2">
      <TaskLink task={row.task} title={row.model}><span className="shrink-0 font-mono text-xs text-muted">{row.run}</span></TaskLink>
      <p className="break-words text-xs text-muted">{instant(row.startedAt, zone)} · {"cause" in row ? t(`overview.failure.${row.cause}`) : t(`overview.runState.${row.state}`)} · {details(row)}</p>
      {"followUp" in row && row.followUp && <p className="mt-1 text-xs text-muted">
        {t(`overview.metric.${row.followUp.relation}`)} · {row.followUp.run}
      </p>}
    </li>)}</>;
    case "turns": return <>{page.rows.map(row => <li key={row.turn} className="py-1">
      <Button type="button" variant="quiet" className="h-auto w-full items-baseline justify-start gap-x-2 px-0 whitespace-normal text-start text-ink"
        onClick={() => openAnalysisItem(row.task, () => openInboxTurns(row.task, row.historyTurn ?? row.turn))}>
        <span className="min-w-[5ch] shrink-0 font-mono text-xs text-muted">{row.task}</span><span className="min-w-0 break-words">{row.title}</span>
      </Button>
      <p className="text-xs text-muted">{instant(row.from, zone)} · {details({ ...row, count: row.launches })}</p>
    </li>)}</>;
  }
}
