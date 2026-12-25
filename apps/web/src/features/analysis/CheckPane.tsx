import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Seg } from "@/components/ui/tabs";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { checkCatalogAddress } from "@/domain/viewer-target";
import { CheckFolderTag } from "@/features/reader/turns/Checklist";
import { useViewStore } from "@/state/view-store";
import type { AnalysisCompareRow } from "@alpacawork/contract/analysis-compare";
import { ChangesOf } from "./ChangeParts";
import { FilterBar } from "./CompareFilters";
import { CompareTable, FEW, ModelKey, pagesOf, QualityTag, Rate, Section, shareText, usd, type Column } from "./CompareParts";
import { useCheckDetail, useCompare } from "./data";
import { dayLabel, format, duration, instant, numberText } from "./format";
import { DetailHeading, PageTail, SubjectRow, TaskLink, detailDrill } from "./DetailRows";
import { setFilters as setFaceFilters } from "./open";
import { Figure, InfoCard, LinkButton, SectionSkeleton } from "./OverviewParts";
import { ReadPart, useReadSet, Value } from "./parts";
import type { AnalysisPlace, CheckMetric, CompareFilters } from "./place";
import { Lead, Leads } from "./rows";

type OpenNg = (criteria: CheckMetric) => void;
const convergence = ["firstOk", "oneNgThenOk", "multipleNgThenOk", "endedNg"] as const;

export function CheckPane({ place, project }: { place: AnalysisPlace; project: string | null }) {
  const { t } = useTranslation("analysis");
  const query = useCheckDetail(project, place.span, place.check ?? null);
  const pages = query.data?.pages ?? [];
  const view = pages[0];
  if (!view || query.isPlaceholderData) return <ReadPart set={{ data: null, current: false, reads: [query] }}
    skeleton={<RegionSkeleton shape="analysisList" />}>{() => null}</ReadPart>;
  const { check, calls, followUp, head } = view;
  const count = (value: number) => format("plain", value);
  const metric = (name: string) => t(`overview.metric.${name}`);
  const rate = (value: number | null) => value === null ? "—" : numberText(value);
  const model = (row: typeof view.topModelSequences[number]["sequence"][number]["identity"]) =>
    row ? [row.model, row.effort].filter(Boolean).join(" · ") : metric("modelUnrecorded");
  const ng: OpenNg = criteria =>
    detailDrill(place, { source: "checkNg", check: check.key, metric: criteria, tab: "tasks" });
  return <div className="@container/analysis pb-5" data-analysis-detail="check" data-read-in-order>
    <DetailHeading title={<><span className="me-2 font-mono text-base font-normal text-soft">{check.key}</span>{check.label}</>} days={head.period} />
    <CheckProblems place={place} project={project} check={check.key} ng={ng} />
    <Section name="checkTurns"><div className="@container space-y-4">
    <div className="grid gap-x-4 rounded-box border border-line p-3 @min-[32rem]:grid-cols-2">
      <Figure label={metric("callsPerTurn")} value={rate(calls.perTurn.value)} />
      <Figure label={metric("callsPerTask")} value={rate(calls.perTask.value)} />
      <Figure label={<span className="inline-flex items-center gap-1">{metric("followUp")}<InfoCard name={metric("followUp")}>
        <p>{t("overview.info.followUp")}</p>
        {(["measured", "tokensUnknown", "live", "overlappingRuns", "endedTimeUnknown"] as const).map(key =>
          <Figure key={key} label={metric(key)} value={count(followUp[key])} />)}
      </InfoCard></span>} value={[
        followUp.tokens.value === null ? "—" : format("tokens", followUp.tokens.value),
        followUp.runMs.value === null ? "—" : duration(followUp.runMs.value),
      ].join(" · ")} />
      <Figure label={metric("repeated")} value={count(check.repeated)} open={check.repeated ? () => ng("repeated") : undefined} />
    </div>
    <section>
      <h4 className="mb-1 font-semibold">{metric("instructionResults")} · {count(convergence.reduce((sum, key) => sum + view.convergence[key], 0))}</h4>
      <div className="grid gap-x-4 @min-[32rem]:grid-cols-2">
        {convergence.map(key => <Figure key={key} label={metric(key)} value={count(view.convergence[key])} />)}
      </div>
    </section>
    <section>
      <h4 className="mb-1 font-semibold">{metric("modelSequences")}</h4>
      {view.topModelSequences.map((row, at) => <Figure key={at}
        label={row.sequence.map(part => `${model(part.identity)} ${part.verdict.toUpperCase()}`).join(" → ")} value={count(row.items)} />)}
    </section>
    <section>
      <h4 className="mb-1 font-semibold">{metric("skills")}</h4>
      <Figure label={metric("recorded")} value={`${view.skills.recordedRuns}/${view.skills.runs}`} />
      {view.skills.rows.map(row => <Figure key={row.name} label={row.name} value={format("times", row.runs)} />)}
    </section>
    <section>
      <h4 className="mb-1 font-semibold">{metric("comparisons")} · {count(view.comparisons.total)}</h4>
      <ul>{pages.flatMap(page => page.comparisons.rows.map(row => <SubjectRow key={row.event} row={row} zone={head.timeZone} />))}</ul>
      {!view.comparisons.total && <p className="text-muted">{t("overview.empty")}</p>}
      <PageTail query={query} />
    </section>
    </div></Section>
  </div>;
}

/** NG notes read at a time: enough to see what repeats, few enough that the sections under them stay near. */
const NOTES = 5;

/**
 * What the check catches and what it costs to fix: its own words, how often it got NG, the notes, and by which model,
 * reviewer and skill. The page's own filters hold the work still.
 */
function CheckProblems({ place, project, check, ng }: { place: AnalysisPlace; project: string | null; check: string; ng: OpenNg }) {
  const { t } = useTranslation("analysis");
  const [filters, setFilters] = useState<CompareFilters>({ size: place.filters?.size, model: place.filters?.model });
  const [notes, setNotes] = useState<"all" | "first">("all");
  const read = useCompare(project, place.span, { by: "check", key: check, ...filters, firstOnly: notes === "first" ? "true" : undefined, limit: String(NOTES) });
  const set = useReadSet("checkProblems", [read]);
  const owner = useViewStore(state => state.project);
  // The lists of tasks behind the numbers are of the whole period: a filtered number does not open them.
  const whole = !filters.size && !filters.model || undefined;
  return <>
    <FilterBar names={["size", "model"]} project={project} span={place.span} filters={filters} set={change => setFilters({ ...filters, ...change })} />
    <ReadPart set={set} skeleton={<SectionSkeleton shape="analysisOverview" />}>{([data]) => {
      const pages = pagesOf(data, "check"), { rows: [row], detail, head } = pages[0]!;
      if (!row || detail?.by !== "check") return <p className="mb-5 text-sm text-muted">{t("compare.none")}</p>;
      const written = pages.flatMap(page => page.detail?.by === "check" ? page.detail.notes.rows : []);
      type Maker = typeof detail.makers[number]; type Reviewer = typeof detail.reviewers[number]; type Skill = typeof detail.skills[number];
      const ngShare = <T extends { judged: number; firstNg: number }>(): Column<T> => ({ key: "ng", label: t("overview.metric.firstNg"),
        cell: each => <Rate part={each.firstNg} whole={each.judged} />, sort: each => each.firstNg / each.judged });
      const toModels = (reviewers?: string) => () => setFaceFilters({ check, reviewers }, "model");
      return <>
        {row.folder && <p className="mb-3 flex"><CheckFolderTag path={row.folder} /></p>}
        <h4 className="text-sm text-soft">{t("issues.pass")}</h4>
        <p dir="auto" className="[overflow-wrap:anywhere]">{detail.pass ?? t("issues.noPass")}</p>
        {owner && <LinkButton onClick={() => useViewStore.getState().setView(checkCatalogAddress(owner, { check }))}>{t("issues.catalog")}</LinkButton>}
        <div className="my-5"><Leads>
          <Lead name={t("overview.metric.firstNg")} value={<Value kind="percent" value={row.judged ? row.firstNg / row.judged : null} big onOpen={whole && (() => ng("firstNg"))} />} note={`${row.firstNg}/${format("tasks", row.judged)}`} />
          <Lead name={t("issues.ngCount")} value={<Value kind="times" value={row.ng} big />} note={t("issues.most", { count: row.mostNg })} />
          <Lead name={t("overview.metric.regressed")} value={<Value kind="tasks" value={row.regressed} big onOpen={whole && (() => ng("regressed"))} />} note={t("compare.outOf", { part: row.regressed, count: row.judged })} />
          <Lead name={t("issues.rework")} value={<Value kind="money" value={row.rework.total} big />} note={t("issues.reworkMedian", { cost: usd(row.rework.median) })} />
        </Leads></div>
        <Weeks weeks={row.weeks} />
        <Section name="checkChanges"><ChangesOf project={project} span={place.span} kind="check" target={check} /></Section>
        <Section name="ngNotes">
          <Seg label={t("overview.row.ngNotes")} value={notes} onChange={setNotes} items={[["all", t("issues.allNotes")], ["first", t("issues.firstNotes")]]} />
          <ul className="mt-2">{written.map(note => <li key={`${note.task} ${note.at}`} className="border-b border-line py-2">
            <p className="flex flex-wrap gap-x-3 text-xs text-soft"><span>{instant(note.at, head.timeZone)}</span>{note.maker && <span>{t("issues.maker", { model: note.maker })}</span>}
              {note.reviewer && <span>{t("issues.reviewer", { model: note.reviewer })}</span>}</p>
            <p dir="auto" className="[overflow-wrap:anywhere]">{note.note ?? t("issues.noNote")}</p>
            <TaskLink task={note.task} title={note.title} /></li>)}</ul>
          {!written.length && <p className="text-sm text-muted">{t("issues.noNg")}</p>}
          <PageTail query={read} />
        </Section>
        {detail.costly.length > 0 && <Section name="costlyFixes"><ul>{detail.costly.map(task => <li key={task.task}><TaskLink task={task.task} title={task.title}
          note={<span className="text-(--sent-back)">{t("compare.work.ng", { count: task.ng })}</span>}><b className="shrink-0 text-xs font-medium tabular-nums">{usd(task.cost)}</b></TaskLink></li>)}</ul></Section>}
        <Section name="checkMakers">
          <CompareTable<Maker> label={t("overview.row.checkMakers")} heading={t("overview.metric.model")} rows={detail.makers} rowKey={maker => maker.model} sort="ng" faint={maker => maker.judged < FEW}
            name={maker => <ModelKey name={maker.model} />} columns={[ngShare(), { key: "rework", label: t("issues.reworkOne"), cell: maker => usd(maker.rework), sort: maker => maker.rework }]} />
          <LinkButton onClick={toModels()}>{t("issues.compareMakers")}</LinkButton>
        </Section>
        {detail.reviewers.length > 0 && <Section name="checkReviewers">
          <CompareTable<Reviewer> label={t("overview.row.checkReviewers")} heading={t("overview.metric.model")} rows={detail.reviewers} rowKey={reviewer => reviewer.model} sort="ng"
            faint={reviewer => reviewer.judged < FEW} name={reviewer => <ModelKey name={reviewer.model} />} columns={[ngShare()]} />
          <LinkButton onClick={toModels("1")}>{t("issues.compareReviewers")}</LinkButton>
        </Section>}
        {detail.skills.length > 0 && <Section name="checkSkills">
          <CompareTable<Skill> label={t("overview.row.checkSkills")} heading={t("compare.filter.skill")} rows={detail.skills} rowKey={skill => skill.skill} sort="used" faint={skill => skill.used.judged < FEW || skill.unused.judged < FEW}
            name={skill => <>{skill.skill}<QualityTag value={skill.quality} /></>} go={skill => setFaceFilters({ skill: skill.skill, check }, "skill")}
            columns={(["used", "unused"] as const).map(key => ({ key, label: t(`skills.${key}`), cell: skill => <Rate part={skill[key].firstNg} whole={skill[key].judged} />, sort: skill => skill[key].judged ? skill[key].firstNg / skill[key].judged : null }))} />
        </Section>}
      </>;
    }}</ReadPart>
  </>;
}

/** The share that got NG first, week by week. */
function Weeks({ weeks }: { weeks: AnalysisCompareRow<"check">["weeks"] }) {
  const shown = weeks.slice(-8);
  if (shown.length < 2) return null;
  return <ol className="mb-6 grid auto-cols-[minmax(0,1fr)] grid-flow-col gap-x-2 text-xs">{shown.map(week => <li key={week.from}>
    <span className="flex h-12 items-end border-b border-line"><i style={{ height: `${week.judged ? week.firstNg / week.judged * 100 : 0}%` }} className="block w-full rounded-t-mark bg-turn" /></span>
    <b className="block pt-1 font-semibold">{shareText(week.firstNg, week.judged)}</b><span className="block text-soft">{week.firstNg}/{week.judged}</span>
    <span className="block truncate text-soft">{dayLabel(week.from)}</span></li>)}</ol>;
}
