import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Seg } from "@/components/ui/tabs";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { CheckFolderTag } from "@/features/reader/turns/Checklist";
import { cn } from "@/lib/utils";
import { useNarrow, useViewStore } from "@/state/view-store";
import type { AnalysisCompareRow } from "@alpacawork/contract/analysis-compare";
import { ChangesOf } from "./ChangeParts";
import { FilterBar } from "./CompareFilters";
import { CompareTable, FEW, ModelKey, Note, pagesOf, QualityTag, Section, usd, type Column } from "./CompareParts";
import type { CompareView } from "./contract";
import { useCheckDetail, useCompare } from "./data";
import { dayLabel, format, instant, numberText, partOf, shareOf, spanLabel } from "./format";
import { PageTail, SubjectRow, TaskLink, detailDrill } from "./DetailRows";
import { KeptDisclosure, KeptSeg, useKept } from "./kept";
import { openCheckSettings, setFilters as setFaceFilters, setFiltersHere, setSpanHere } from "./open";
import { amounts, Aside, BarList, BlockTitle, CutText, Explained, Figure, LinkButton, Meanings, Rate, SectionSkeleton, Uncounted } from "./OverviewParts";
import { ReadPart, tip, Value } from "./parts";
import { PERIODS, type AnalysisPlace, type CheckMetric, type CompareFilters, type Period } from "./place";
import { rememberCheck } from "./seen-checks";
import { Swap, useChosenNow } from "./swap";

type Notes = "all" | "first";
type OpenNg = (criteria: CheckMetric) => void;
const convergence = ["firstOk", "oneNgThenOk", "multipleNgThenOk", "endedNg"] as const;

/** One check: how often it gets NG and what that costs, what the NGs said, where they come from, and how they end. */
export function CheckPane({ place, project }: { place: AnalysisPlace; project: string | null }) {
  useEffect(() => rememberCheck(place.check!), [place.check]);
  return <div className="@container/analysis pb-5" data-analysis-detail="check" data-read-in-order>
    <Swap choice={{ project, span: place.span, filters: { size: place.filters?.size, model: place.filters?.model }, check: place.check }}>{({ project, span, filters, check }) =>
      <CheckDetails place={{ ...place, span, check }} project={project} filters={filters} />}</Swap>
  </div>;
}

function CheckDetails({ place, project, filters }: { place: AnalysisPlace; project: string | null; filters: CompareFilters }) {
  const { t } = useTranslation("analysis");
  const narrow = useNarrow();
  const query = useCheckDetail(project, place.span, place.check ?? null), { span: chosen } = useChosenNow();
  const [notes] = useKept<Notes>("notes", "all");
  const problems = useCompare(project, place.span, { by: "check", key: place.check, ...filters, firstOnly: notes === "first" ? "true" : undefined, limit: String(NOTES) });
  const view = query.data?.pages[0];
  // The heading and its days stand while the days hold nothing of the check, so they can be stepped through; until its name is known a heading would grow and push them down.
  const [named, setNamed] = useState({ check: place.check, label: "" });
  const label = (query.isPlaceholderData ? undefined : view?.check?.label) ?? (named.check === place.check ? named.label : "");
  if (named.check !== place.check || named.label !== label) setNamed({ check: place.check, label });
  return <>
    {(label || view) && <header className="mb-4">
      {/* A phone's sheet names the check over it: only the check's own words are left to head the detail. */}
      {(label || !narrow) && <h3 className="mb-1.5 break-words text-xl font-semibold">
        {!narrow && <span className="me-2 font-mono text-base font-normal text-soft">{place.check}</span>}{label}
      </h3>}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {/* Beside the face its own days are in sight; a phone's sheet covers them. */}
        <Seg className="hidden narrow:flex" label={t("period.label")} value={"period" in chosen ? chosen.period : ""} onChange={period => setSpanHere({ period: period as Period })}
          items={PERIODS.map(each => [each, t(`period.${each}`)] as const)} />
        <span className="text-xs text-soft">{view && spanLabel(view.head.period.from, view.head.period.to)}</span>
      </div>
    </header>}
    <ReadPart whole reads={[query]} skeleton={<RegionSkeleton shape="analysisList" />}>{([data]) =>
      <CheckFound place={place} project={project} filters={filters} pages={(data as NonNullable<typeof query.data>).pages} query={query} problems={problems} />}</ReadPart>
  </>;
}

type CheckRead = ReturnType<typeof useCheckDetail>;

function CheckFound({ place, project, filters, pages, query, problems }: { place: AnalysisPlace; project: string | null; filters: CompareFilters;
  pages: NonNullable<CheckRead["data"]>["pages"]; query: CheckRead; problems: ReturnType<typeof useCompare> }) {
  const { t } = useTranslation("analysis");
  const view = pages[0]!;
  if (!view.check) return <p className="text-sm text-muted">{t("empty.period")}</p>;
  const { check, calls, followUp, head } = view, comparisons = pages.flatMap(page => page.comparisons.rows);
  const count = (value: number) => format("tasks", value);
  const metric = (name: string) => t(`overview.metric.${name}`);
  const rate = (value: number | null) => value === null ? <Uncounted kind="times" /> : numberText(value);
  const model = (row: typeof view.topModelSequences[number]["sequence"][number]["identity"]) =>
    row ? [row.model, row.effort].filter(Boolean).join(" · ") : metric("modelUnrecorded");
  const ng: OpenNg = criteria =>
    detailDrill(place, { source: "checkNg", check: check.key, metric: criteria, tab: "tasks" });
  const whole = !filters.size && !filters.model;
  return <>
    <CheckProblems place={place} project={project} read={problems} check={check.key} ng={ng} filters={filters} course={<div>
      <BlockTitle name="checkTurns" />
      {/* An item two instructions had judged is two here and one in the share beside it. */}
      <p className="text-xs text-soft">{t("issues.perInstruction", { total: count(convergence.reduce((sum, key) => sum + view.convergence[key], 0)) })}</p>
      <BarList items={convergence.map(key => ({ key, label: metric(key), value: view.convergence[key], text: count(view.convergence[key]) }))} />
      {!whole && <Note className="mt-1 text-xs">{t("issues.reasonsWhole")}</Note>}
    </div>} />
    {!whole && <Note className="mt-4 mb-1 text-xs">{t("issues.belowWhole")}</Note>}
    <Folded name="verdicts" title={t("issues.verdicts")}>
      <Figure label={metric("callsPerTurn")} value={rate(calls.perTurn.value)} />
      <Figure label={metric("callsPerTask")} value={rate(calls.perTask.value)} />
      <Figure label={<Explained name={metric("followUp")}>
        <p>{t("overview.info.followUp")}</p>
        {(["measured", "tokensUnknown", "live", "overlappingRuns", "endedTimeUnknown"] as const).map(key =>
          <Figure key={key} label={metric(key)} value={count(followUp[key])} />)}
      </Explained>} value={amounts({ tokens: followUp.tokens.value, ms: followUp.runMs.value }) || <Uncounted />} />
    </Folded>
    <Folded name="modelSequences" title={metric("modelSequences")}>{view.topModelSequences.map((row, at) => <Figure key={at}
      label={row.sequence.map(part => `${model(part.identity)} ${part.verdict.toUpperCase()}`).join(" → ")} value={count(row.items)} />)}</Folded>
    <Folded name="skills" title={metric("skills")} count={format("tasks", view.skills.rows.length)}>
      <Figure label={metric("recorded")} value={partOf(view.skills.recordedRuns, view.skills.runs, "times")} />
      {view.skills.rows.map(row => <Figure key={row.name} label={row.name} value={format("times", row.runs)} />)}</Folded>
    <Folded name="comparisons" title={metric("comparisons")} count={format("tasks", view.comparisons.total)}>
      <ul>{comparisons.map(row => <SubjectRow key={row.event} row={row} zone={head.timeZone} />)}</ul>
      {!view.comparisons.total && <p className="text-sm text-muted">{t("overview.empty")}</p>}
      <PageTail query={query} total={view.comparisons.total} shown={comparisons.length} /></Folded>
  </>;
}

/** A part of the detail below what answers first: its name and its number say whether to open it, its own words stand inside. */
function Folded({ name, title, count, children }: { name: string; title?: string; count?: ReactNode; children: ReactNode }) {
  const { t, i18n } = useTranslation("analysis"), words = `overview.info.${name}`;
  return <KeptDisclosure name={name} summary={title ?? t(`overview.row.${name}`)} count={count}>
    {i18n.exists(words, { ns: "analysis" }) && <Note className="mb-2 text-xs">{t(words)}</Note>}
    {children}
  </KeptDisclosure>;
}

/** NG notes read at a time: enough to see what repeats, few enough that what is under them stays near. */
const NOTES = 4;

/** What passes, how often it did not and what that cost, what the NGs said, and by which model, reviewer and skill; the face's filters hold the work still, here as in its tabs. */
function CheckProblems({ place, project, read, check, ng, filters, course }: {
  place: AnalysisPlace; project: string | null; read: ReturnType<typeof useCompare>; check: string; ng: OpenNg; filters: CompareFilters;
  /** How the work went from NG to OK, beside how often it got NG. */
  course: ReactNode;
}) {
  const { t } = useTranslation("analysis");
  const metric = (name: string) => t(`overview.metric.${name}`);
  const owner = useViewStore(state => state.project);
  // The lists of tasks behind the numbers are of the whole period: a filtered number does not open them.
  const whole = !filters.size && !filters.model;
  const opens = (criteria: CheckMetric, value: number) => whole && value ? () => ng(criteria) : undefined;
  return <ReadPart reads={[read]} skeleton={<SectionSkeleton shape="analysisOverview" />}>{([data]) => {
    const pages = pagesOf(data, "check"), { rows: [row], detail: found, head } = pages[0]!;
    const detail = found?.by === "check" ? found : null;
    const written = pages.flatMap(page => page.detail?.by === "check" ? page.detail.notes.rows : []);
    return <>
      {row?.folder && <p className="mb-3 flex"><CheckFolderTag path={row.folder} /></p>}
      <FilterBar names={["size", "model"]} set={setFiltersHere} />
      {!whole && row && <Note className="-mt-3 mb-4 text-xs">{t("issues.noLists")}</Note>}
      {!row || !detail ? <><p className="mb-5 text-sm text-muted">{t(whole ? "empty.period" : "empty.filtered")}</p><div className="pb-6">{course}</div></> : <>
        <div className="grid gap-x-8 gap-y-3 pb-6 @min-pane-sm/analysis:grid-cols-2">
          <div className="flex flex-wrap content-start items-end gap-x-6 gap-y-3">
            <div>
              <div className="text-base text-muted"><Explained name={metric("firstNg")}>
                <Meanings of={[...(["firstNg", "repeated", "regressed"] as const).map(key => ({ key, name: metric(key) })), { key: "rework", name: t("issues.rework") }]} /></Explained></div>
              <Value kind="percent" value={row.judged ? row.firstNg / row.judged : null} big onOpen={whole ? () => ng("firstNg") : undefined} />
              <p className="text-xs text-soft">{partOf(row.firstNg, row.judged)}</p>
            </div>
            <Weeks weeks={row.weeks} />
          </div>
          {course}
        </div>
        <Section name="ngNotes">
          <KeptSeg<Notes> name="notes" first="all" label={t("overview.row.ngNotes")} items={[["all", t("issues.allNotes")], ["first", t("issues.firstNotes")]]} />
          <ul className="mt-1 grid grid-cols-1 gap-x-8 @min-pane-sm/analysis:grid-cols-2">{written.map(note => <li key={`${note.task} ${note.at}`} className="border-b border-line pt-3 pb-1 text-sm">
            {note.note ? <CutText lines="line-clamp-3" className="font-medium text-ink">{note.note}</CutText> : <p className="text-muted">{t("issues.noNote")}</p>}
            <p className="mt-1 flex flex-wrap gap-x-3 text-xs text-soft"><span>{instant(note.at, head.timeZone)}</span>{note.maker && <span>{t("issues.maker", { model: note.maker })}</span>}
              {note.reviewer && <span>{t("issues.reviewer", { model: note.reviewer })}</span>}</p>
            <TaskLink task={note.task} title={note.title} quiet /></li>)}</ul>
          {!written.length && <p className="text-sm text-muted">{t("issues.noNg")}</p>}
          <PageTail query={read} total={detail.notes.total} shown={written.length} />
        </Section>
        <Folded name="ngFigures" title={t("issues.figures")} count={[format("times", row.ng), usd(row.rework.total)].join(t("sep"))}>
            <Figure label={t("issues.ngCount")} value={<>{format("times", row.ng)}<Aside>{t("issues.most", { count: row.mostNg })}</Aside></>} open={undefined} />
            <Figure label={metric("repeated")} value={format("tasks", row.repeated)} open={opens("repeated", row.repeated)} />
            <Figure label={metric("regressed")} value={format("tasks", row.regressed)} open={opens("regressed", row.regressed)} />
            <Figure label={t("issues.rework")} value={<>{usd(row.rework.total)}<Aside>{t("issues.reworkMedian", { cost: usd(row.rework.median) })}</Aside></>} open={undefined} />
        </Folded>
        <NgBy check={check} detail={detail} />
        {detail.costly.length > 0 && <Folded name="costlyFixes" count={format("tasks", detail.costly.length)}><ul>{detail.costly.map(task => <li key={task.task}><TaskLink task={task.task} title={task.title}
          note={<span className="text-(--sent-back)">{t("compare.work.ng", { count: task.ng })}</span>}><b className="shrink-0 text-xs font-medium tabular-nums">{usd(task.cost)}</b></TaskLink></li>)}</ul></Folded>}
      </>}
      <Folded name="pass" title={t("issues.pass")}>
        {detail?.pass ? <p dir="auto" className="text-sm [overflow-wrap:anywhere]">{detail.pass}</p> : <p className="text-sm text-muted">{t("issues.noPass")}</p>}
        {owner && <LinkButton onClick={() => openCheckSettings(owner, check)}>{t("issues.catalog")}</LinkButton>}
      </Folded>
      <Folded name="checkChanges"><ChangesOf project={project} span={place.span} kind="check" target={check} /></Folded>
    </>;
  }}</ReadPart>;
}

type CheckDetail = Extract<NonNullable<Extract<CompareView, { by: "check" }>["detail"]>, { by: "check" }>;
type By = "makers" | "reviewers" | "skills";

/** The first NGs by who made the work, who judged it, and which skill was read for it: one of the three at a time. */
function NgBy({ check, detail }: { check: string; detail: CheckDetail }) {
  const { t } = useTranslation("analysis");
  const [chosen, setBy] = useKept<By>("by", "makers");
  const names = { makers: t("compare.makers"), reviewers: t("compare.reviewers"), skills: t("compare.filter.skill") };
  const kinds = (["makers", "reviewers", "skills"] as const).filter(kind => detail[kind].length > 0);
  if (!kinds.length) return null;
  const by = kinds.includes(chosen) ? chosen : kinds[0]!;
  type Maker = CheckDetail["makers"][number]; type Reviewer = CheckDetail["reviewers"][number]; type Skill = CheckDetail["skills"][number];
  const ngShare = <T extends { judged: number; firstNg: number }>(): Column<T> => ({ key: "ng", label: t("overview.metric.firstNg"),
    cell: each => <Rate part={each.firstNg} whole={each.judged} />, sort: each => each.firstNg / each.judged });
  const compare = (words: string, reviewers?: string) => <LinkButton onClick={() => setFaceFilters({ check, reviewers }, "model")}>{t(words)}</LinkButton>;
  return <Folded name="checkBy">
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
  </Folded>;
}

/** The share that got NG first, week by week: beside the whole's share while its bars have room there, under it when they are many. */
function Weeks({ weeks }: { weeks: AnalysisCompareRow<"check">["weeks"] }) {
  const { t } = useTranslation("analysis");
  const shown = weeks.slice(-8);
  if (shown.length < 2) return null;
  return <ol aria-label={t("issues.weeks")} className={cn("grid min-w-0 flex-1 auto-cols-[minmax(0,3.5rem)] grid-flow-col justify-end gap-x-1.5 text-center text-xs", shown.length > 5 && "basis-full")}>{shown.map(week => <li key={week.from}
    data-tip-tap="" {...tip(`${spanLabel(week.from, week.to)}  ${shareOf(week.firstNg, week.judged)} ${partOf(week.firstNg, week.judged)}`)}>
    <b className="block font-medium">{shareOf(week.firstNg, week.judged)}</b>
    <span className="flex h-12 items-end border-b border-line"><i style={{ height: `${week.judged ? week.firstNg / week.judged * 100 : 0}%` }} className="block w-full rounded-t-mark bg-series-1" /></span>
    <span className="block truncate pt-0.5 text-soft">{dayLabel(week.from)}</span></li>)}</ol>;
}
