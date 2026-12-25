import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Disclosure } from "@/components/ui/disclosure";
import { Seg } from "@/components/ui/tabs";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { checkCatalogAddress } from "@/domain/viewer-target";
import { CheckFolderTag } from "@/features/reader/turns/Checklist";
import { cn } from "@/lib/utils";
import { useViewStore } from "@/state/view-store";
import type { AnalysisCompareRow } from "@alpacawork/contract/analysis-compare";
import { ChangesOf } from "./ChangeParts";
import { FilterBar } from "./CompareFilters";
import { CompareTable, FEW, ModelKey, pagesOf, QualityTag, Rate, Section, shareText, usd, type Column } from "./CompareParts";
import type { CompareView } from "./contract";
import { useCheckDetail, useCompare } from "./data";
import { dayLabel, format, duration, instant, numberText, spanLabel } from "./format";
import { DetailHeading, PageTail, SubjectRow, TaskLink, detailDrill } from "./DetailRows";
import { setFilters as setFaceFilters } from "./open";
import { BarList, CutText, Figure, InfoCard, LinkButton, Meanings, SectionSkeleton } from "./OverviewParts";
import { ReadPart, tip, useReadSet, Value } from "./parts";
import type { AnalysisPlace, CheckMetric, CompareFilters } from "./place";

type OpenNg = (criteria: CheckMetric) => void;
const convergence = ["firstOk", "oneNgThenOk", "multipleNgThenOk", "endedNg"] as const;

/** One check: how often it gets NG and what that costs, what the NGs said, where they come from, and how they end. */
export function CheckPane({ place, project }: { place: AnalysisPlace; project: string | null }) {
  const { t } = useTranslation("analysis");
  const [filters, setFilters] = useState<CompareFilters>({ size: place.filters?.size, model: place.filters?.model });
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
  const folded = (name: string, total: string, body: ReactNode) => <Disclosure className="border-t border-line py-1" rowClassName="[--hang:0px] min-h-9 text-sm" bodyClassName="pt-1 pb-3"
    summary={metric(name)} count={total}>{body}</Disclosure>;
  return <div className="@container/analysis pb-5" data-analysis-detail="check" data-read-in-order>
    <DetailHeading title={<><span className="me-2 font-mono text-base font-normal text-soft">{check.key}</span>{check.label}</>} days={head.period} />
    <CheckProblems place={place} project={project} check={check.key} ng={ng} filters={filters} setFilters={setFilters} />
    <Section name="checkTurns" note={filters.size || filters.model ? t("issues.reasonsWhole") : undefined}>
      <h4 className="mb-1 text-sm text-soft">{metric("instructionResults")}</h4>
      <BarList items={convergence.map(key => ({ key, label: metric(key), value: view.convergence[key], text: count(view.convergence[key]) }))} />
      <div className="my-4">
        <Figure label={metric("callsPerTurn")} value={rate(calls.perTurn.value)} />
        <Figure label={metric("callsPerTask")} value={rate(calls.perTask.value)} />
        <Figure label={<span className="inline-flex items-center">{metric("followUp")}<InfoCard inline name={metric("followUp")}>
          <p>{t("overview.info.followUp")}</p>
          {(["measured", "tokensUnknown", "live", "overlappingRuns", "endedTimeUnknown"] as const).map(key =>
            <Figure key={key} label={metric(key)} value={count(followUp[key])} />)}
        </InfoCard></span>} value={[
          followUp.tokens.value === null ? "—" : format("tokens", followUp.tokens.value),
          followUp.runMs.value === null ? "—" : duration(followUp.runMs.value),
        ].join(t("sep"))} />
      </div>
      {folded("modelSequences", format("tasks", view.topModelSequences.length), view.topModelSequences.map((row, at) => <Figure key={at}
        label={row.sequence.map(part => `${model(part.identity)} ${part.verdict.toUpperCase()}`).join(" → ")} value={count(row.items)} />))}
      {folded("skills", format("tasks", view.skills.rows.length), <>
        <Figure label={metric("recorded")} value={`${view.skills.recordedRuns}/${view.skills.runs}`} />
        {view.skills.rows.map(row => <Figure key={row.name} label={row.name} value={format("times", row.runs)} />)}</>)}
      {folded("comparisons", format("tasks", view.comparisons.total), <>
        <ul>{pages.flatMap(page => page.comparisons.rows.map(row => <SubjectRow key={row.event} row={row} zone={head.timeZone} />))}</ul>
        {!view.comparisons.total && <p className="text-sm text-muted">{t("overview.empty")}</p>}
        <PageTail query={query} /></>)}
    </Section>
  </div>;
}

/** NG notes read at a time: enough to see what repeats, few enough that the sections under them stay near. */
const NOTES = 5;

/** What passes, how often it did not and what that cost, what the NGs said, and by which model, reviewer and skill; the page's own filters hold the work still. */
function CheckProblems({ place, project, check, ng, filters, setFilters }: {
  place: AnalysisPlace; project: string | null; check: string; ng: OpenNg; filters: CompareFilters; setFilters: (filters: CompareFilters) => void;
}) {
  const { t } = useTranslation("analysis");
  const metric = (name: string) => t(`overview.metric.${name}`);
  const [notes, setNotes] = useState<"all" | "first">("all");
  const read = useCompare(project, place.span, { by: "check", key: check, ...filters, firstOnly: notes === "first" ? "true" : undefined, limit: String(NOTES) });
  const set = useReadSet("checkProblems", [read]);
  const owner = useViewStore(state => state.project);
  // The lists of tasks behind the numbers are of the whole period: a filtered number does not open them.
  const whole = !filters.size && !filters.model;
  const opens = (criteria: CheckMetric, value: number) => whole && value ? () => ng(criteria) : undefined;
  return <ReadPart set={set} skeleton={<SectionSkeleton shape="analysisOverview" />}>{([data]) => {
    const pages = pagesOf(data, "check"), { rows: [row], detail: found, head } = pages[0]!;
    const detail = found?.by === "check" ? found : null;
    const written = pages.flatMap(page => page.detail?.by === "check" ? page.detail.notes.rows : []);
    return <>
      {row?.folder && <p className="mb-3 flex"><CheckFolderTag path={row.folder} /></p>}
      <div className="mb-4 text-sm text-soft">
        <h4 className="font-medium">{t("issues.pass")}</h4>
        {detail?.pass ? <CutText lines="line-clamp-3">{detail.pass}</CutText> : <p>{t("issues.noPass")}</p>}
        {owner && <div><LinkButton onClick={() => useViewStore.getState().setView(checkCatalogAddress(owner, { check }))}>{t("issues.catalog")}</LinkButton></div>}
      </div>
      <FilterBar names={["size", "model"]} project={project} span={place.span} filters={filters} set={change => setFilters({ ...filters, ...change })} />
      {!row || !detail ? <p className="mb-5 text-sm text-muted">{t("compare.none")}</p> : <>
        <div className="grid gap-x-8 gap-y-3 pb-6 @min-[40rem]/analysis:grid-cols-2">
          <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
            <div>
              <h4 className="flex items-center text-sm text-soft">{metric("firstNg")}<InfoCard inline name={metric("firstNg")}>
                <Meanings of={[...(["firstNg", "repeated", "regressed"] as const).map(key => ({ key, name: metric(key) })), { key: "rework", name: t("issues.rework") }]} /></InfoCard></h4>
              <Value kind="percent" value={row.judged ? row.firstNg / row.judged : null} big onOpen={whole ? () => ng("firstNg") : undefined} />
              <p className="text-xs text-soft">{row.firstNg}/{format("tasks", row.judged)}</p>
            </div>
            <Weeks weeks={row.weeks} />
          </div>
          <div>
            <Figure label={t("issues.ngCount")} value={<>{format("times", row.ng)}<Aside>{t("issues.most", { count: row.mostNg })}</Aside></>} open={undefined} />
            <Figure label={metric("repeated")} value={format("tasks", row.repeated)} open={opens("repeated", row.repeated)} />
            <Figure label={metric("regressed")} value={format("tasks", row.regressed)} open={opens("regressed", row.regressed)} />
            <Figure label={t("issues.rework")} value={<>{usd(row.rework.total)}<Aside>{t("issues.reworkMedian", { cost: usd(row.rework.median) })}</Aside></>} open={undefined} />
          </div>
        </div>
        <Section name="ngNotes">
          <Seg label={t("overview.row.ngNotes")} value={notes} onChange={setNotes} items={[["all", t("issues.allNotes")], ["first", t("issues.firstNotes")]]} />
          <ul className="mt-2">{written.map(note => <li key={`${note.task} ${note.at}`} className="border-b border-line pt-3 pb-1">
            {note.note ? <CutText lines="line-clamp-4">{note.note}</CutText> : <p className="text-muted">{t("issues.noNote")}</p>}
            <p className="mt-1 flex flex-wrap gap-x-3 text-xs text-soft"><span>{instant(note.at, head.timeZone)}</span>{note.maker && <span>{t("issues.maker", { model: note.maker })}</span>}
              {note.reviewer && <span>{t("issues.reviewer", { model: note.reviewer })}</span>}</p>
            <TaskLink task={note.task} title={note.title} /></li>)}</ul>
          {!written.length && <p className="text-sm text-muted">{t("issues.noNg")}</p>}
          <PageTail query={read} />
        </Section>
        {detail.costly.length > 0 && <Section name="costlyFixes"><ul>{detail.costly.map(task => <li key={task.task}><TaskLink task={task.task} title={task.title}
          note={<span className="text-(--sent-back)">{t("compare.work.ng", { count: task.ng })}</span>}><b className="shrink-0 text-xs font-medium tabular-nums">{usd(task.cost)}</b></TaskLink></li>)}</ul></Section>}
        <NgBy check={check} detail={detail} />
      </>}
      <Section name="checkChanges"><ChangesOf project={project} span={place.span} kind="check" target={check} /></Section>
    </>;
  }}</ReadPart>;
}

/** What goes with a figure's number, quieter than it. */
const Aside = ({ children }: { children: ReactNode }) => <small className="ms-2 text-xs font-normal text-soft">{children}</small>;

type CheckDetail = Extract<NonNullable<Extract<CompareView, { by: "check" }>["detail"]>, { by: "check" }>;
type By = "makers" | "reviewers" | "skills";

/** The first NGs by who made the work, who judged it, and which skill was read for it: one of the three at a time. */
function NgBy({ check, detail }: { check: string; detail: CheckDetail }) {
  const { t } = useTranslation("analysis");
  const [chosen, setBy] = useState<By>("makers");
  const names = { makers: t("compare.makers"), reviewers: t("compare.reviewers"), skills: t("compare.filter.skill") };
  const kinds = (["makers", "reviewers", "skills"] as const).filter(kind => detail[kind].length > 0);
  if (!kinds.length) return null;
  const by = kinds.includes(chosen) ? chosen : kinds[0]!;
  type Maker = CheckDetail["makers"][number]; type Reviewer = CheckDetail["reviewers"][number]; type Skill = CheckDetail["skills"][number];
  const ngShare = <T extends { judged: number; firstNg: number }>(): Column<T> => ({ key: "ng", label: t("overview.metric.firstNg"),
    cell: each => <Rate part={each.firstNg} whole={each.judged} />, sort: each => each.firstNg / each.judged });
  const compare = (words: string, reviewers?: string) => <LinkButton onClick={() => setFaceFilters({ check, reviewers }, "model")}>{t(words)}</LinkButton>;
  return <Section name="checkBy">
    <Seg label={t("overview.row.checkBy")} value={by} onChange={setBy} items={kinds.map(kind => [kind, names[kind]])} />
    <div className="mt-2">
      {by === "makers" && <><CompareTable<Maker> inline label={names.makers} heading={t("overview.metric.model")} rows={detail.makers} rowKey={maker => maker.model} sort="ng" faint={maker => maker.judged < FEW}
        name={maker => <ModelKey name={maker.model} />} columns={[ngShare(), { key: "rework", label: t("issues.reworkOne"), cell: maker => usd(maker.rework), sort: maker => maker.rework }]} />
        {compare("issues.compareMakers")}</>}
      {by === "reviewers" && <><CompareTable<Reviewer> inline label={names.reviewers} heading={t("overview.metric.model")} rows={detail.reviewers} rowKey={reviewer => reviewer.model} sort="ng"
        faint={reviewer => reviewer.judged < FEW} name={reviewer => <ModelKey name={reviewer.model} />} columns={[ngShare()]} />
        {compare("issues.compareReviewers", "1")}</>}
      {by === "skills" && <CompareTable<Skill> inline label={names.skills} heading={names.skills} rows={detail.skills} rowKey={skill => skill.skill} sort="used" faint={skill => skill.used.judged < FEW || skill.unused.judged < FEW}
        name={skill => <>{skill.skill}{skill.quality !== "unclear" && <QualityTag value={skill.quality} />}</>} go={skill => setFaceFilters({ skill: skill.skill, check }, "skill")}
        columns={(["used", "unused"] as const).map(key => ({ key, label: t(`skills.${key}`), cell: skill => <Rate part={skill[key].firstNg} whole={skill[key].judged} />, sort: skill => skill[key].judged ? skill[key].firstNg / skill[key].judged : null }))} />}
    </div>
  </Section>;
}

/** The share that got NG first, week by week: beside the whole's share while its bars have room there, under it when they are many. */
function Weeks({ weeks }: { weeks: AnalysisCompareRow<"check">["weeks"] }) {
  const { t } = useTranslation("analysis");
  const shown = weeks.slice(-8);
  if (shown.length < 2) return null;
  return <ol aria-label={t("issues.weeks")} className={cn("grid min-w-0 flex-1 auto-cols-[minmax(0,3.5rem)] grid-flow-col justify-end gap-x-1.5 text-center text-xs", shown.length > 5 && "basis-full")}>{shown.map(week => <li key={week.from}
    data-tip-tap="" {...tip(`${spanLabel(week.from, week.to)}  ${shareText(week.firstNg, week.judged)} ${week.firstNg}/${week.judged}`)}>
    <b className="block font-medium">{shareText(week.firstNg, week.judged)}</b>
    <span className="flex h-12 items-end border-b border-line"><i style={{ height: `${week.judged ? week.firstNg / week.judged * 100 : 0}%` }} className="block w-full rounded-t-mark bg-turn" /></span>
    <span className="block truncate pt-0.5 text-soft">{dayLabel(week.from)}</span></li>)}</ol>;
}
