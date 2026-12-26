import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { AnalysisCheckOrder, AnalysisCompareRow } from "@alpacawork/contract/analysis-compare";
import { ANALYSIS_CHECK_METRICS } from "@alpacawork/contract/analysis-place";
import { Seg } from "@/components/ui/tabs";
import { CheckFolderTag } from "@/features/reader/turns/Checklist";
import { CheckFinder, isNarrowed, FilterBar, NoRecord } from "./CompareFilters";
import { CompareTable, CostGaps, pagesOf, Section, usd, type Column } from "./CompareParts";
import type { ProcessTasksView, ReworkTasksView } from "./contract";
import { useCompare, useProcess, useRework } from "./data";
import type { TabProps } from "./DetailFigures";
import { PageTail } from "./DetailRows";
import { format, partOf, shareOf, spanLabel } from "./format";
import { useKept } from "./kept";
import { Aside, BarList, Figure, Meanings, Rate, SectionSkeleton, SubTitle, type OpenMetric } from "./OverviewParts";
import { cn } from "@/lib/utils";
import { LINE, OPEN, OpenMark, ReadPart, tip, useReadSet } from "./parts";
import type { CheckMetric, CompareFilters } from "./place";

type CheckRow = AnalysisCompareRow<"check">;

/** What keeps going wrong: the checks that got NG, and why results were sent back. */
export function IssueTab({ project, span, filters, open, openCheck }: TabProps & { openCheck: (check: string) => void }) {
  const { t } = useTranslation("analysis");
  const [counted, setCounted] = useKept<CheckMetric>("counted", "firstNg");
  const [order, setOrder] = useKept<AnalysisCheckOrder>("order", counted);
  const { folder, size, model }: CompareFilters = filters;
  const read = useCompare(project, span, { by: "check", folder, size, model, order, limit: "10" });
  const set = useReadSet("checks", [read]);
  const columns: Column<CheckRow>[] = [
    { key: counted, label: t(`overview.metric.${counted}`), cell: row => partOf(row[counted], row.judged), sort: row => row[counted] },
    { key: "share", label: t("issues.share"), cell: row => shareOf(row[counted], row.judged), sort: counted === "firstNg" ? row => row.firstNg / row.judged : undefined },
    { key: "rework", label: t("issues.rework"), cell: row => usd(row.rework.total), sort: row => row.rework.total },
    { key: "weeks", label: t("issues.weeks"), cell: row => <WeekShares weeks={row.weeks} /> },
  ];
  const names = ["folder", "size", "model"] as const, filtered = isNarrowed(names, filters);
  return <>
    <FilterBar names={names} project={project} span={span} filters={filters} />
    <Section name="ngChecks" info={<><Meanings of={[...ANALYSIS_CHECK_METRICS.map(key => ({ key, name: t(`overview.metric.${key}`) })), { key: "rework", name: t("issues.rework") }]} /><CostGaps {...read.data?.pages[0]?.counted} />
      <CheckCounts project={project} span={span} /></>}>
      <div className="flex flex-wrap items-center gap-2"><Seg label={t("issues.counted")} value={counted} onChange={next => { setCounted(next); setOrder(next); }}
        items={ANALYSIS_CHECK_METRICS.map(key => [key, t(`overview.metric.${key}`)])} />
        <CheckFinder project={project} span={span} openCheck={openCheck} /></div>
      <div className="mt-3"><ReadPart set={set} skeleton={<SectionSkeleton shape="analysisList" />}>{([data]) => {
        const pages = pagesOf(data, "check"), rows = pages.flatMap(page => page.rows);
        return rows.length ? <><CompareTable label={t("overview.row.ngChecks")} heading={t("compare.filter.check")} columns={columns} rows={rows} rowKey={row => row.key}
          name={row => <span><small className="me-1 font-mono text-xs font-normal text-soft">{row.key}</small>{row.label} <CheckFolderTag path={row.folder} className="align-middle" /></span>}
          go={row => openCheck(row.key)} sort={order} onSort={key => setOrder(key as AnalysisCheckOrder)} /><PageTail query={read} total={pages[0]!.total} shown={rows.length} /></>
          : <NoRecord filtered={filtered} span={span} />;
      }}</ReadPart></div>
      <AllNg project={project} span={span} open={open} />
    </Section>
    <Reasons project={project} span={span} open={open} narrowed={filtered} />
  </>;
}

/** Every NG of the days, whichever check it was on: the way into the tasks that got them. */
function AllNg({ project, span, open }: Pick<TabProps, "project" | "span" | "open">) {
  const { t } = useTranslation("analysis");
  const set = useReadSet("allNg", [useProcess(project, span)]);
  const row = (ng: number | null) => <Figure label={t("issues.allNg")} value={ng === null ? "…" : format("times", ng)}
    open={ng ? () => open({ source: "checkNg", tab: "tasks" }) : undefined} />;
  return <div className="mt-3 max-w-md"><ReadPart set={set} skeleton={row(null)}>{([data]) => row((data as ProcessTasksView).checks.counts.ng)}</ReadPart></div>;
}

/** Every verdict of the days, and what the counts above leave out; read when its card is opened. */
function CheckCounts({ project, span }: Pick<TabProps, "project" | "span">) {
  const { t } = useTranslation("analysis");
  const set = useReadSet("checkCounts", [useProcess(project, span)]);
  const rows = (checks: ProcessTasksView["checks"] | null) => {
    const row = (name: string, read: (checks: ProcessTasksView["checks"]) => ReactNode) =>
      <Figure label={t(`overview.metric.${name}`)} value={checks ? read(checks) : "…"} />;
    return <>
      {row("activeChecks", ({ counts }) => format("tasks", counts.active))}
      {ANALYSIS_CHECK_METRICS.map(name => <Fragment key={name}>{row(name, ({ counts }) => format("tasks", counts[name]))}</Fragment>)}
      {row("verdicts", ({ counts }) => format("times", counts.verdicts))}
      {row("ngRate", ({ counts }) => <Rate part={counts.ng} whole={counts.verdicts} kind="times" />)}
      {row("withSubject", ({ counts }) => format("times", counts.withSubject))}
      {row("subjectMissing", ({ counts }) => format("times", counts.withoutSubject))}
      {row("excluded", ({ counts }) => format("tasks", counts.excluded))}
      {row("excludedWithNg", ({ counts }) => format("tasks", counts.excludedWithNg))}
      {row("checkAddedAfterAcceptance", ({ addedAfterAcceptance }) => format("tasks", addedAfterAcceptance))}
      {row("checkAfterAcceptance", ({ verdictsAfterAcceptance }) => format("times", verdictsAfterAcceptance))}
    </>;
  };
  return <div className="mt-2"><SubTitle>{t("issues.whole")}</SubTitle>
    <ReadPart set={set} skeleton={rows(null)}>{([data]) => rows((data as ProcessTasksView).checks)}</ReadPart></div>;
}

/** The share of items that got NG first, week by week: a small line, and the last two weeks in numbers. */
export function WeekShares({ weeks }: { weeks: CheckRow["weeks"] }) {
  const shown = weeks.slice(-8), share = (week: CheckRow["weeks"][number]) => week.judged ? week.firstNg / week.judged : null;
  const dots = shown.flatMap((week, at) => { const value = share(week); return value === null ? [] : [{ x: 4 + at * 56 / Math.max(1, shown.length - 1), y: 16 - value * 13 }]; });
  const last = shown.slice(-2).map(week => shareOf(week.firstNg, week.judged)).join(" → ");
  return <span {...tip(shown.map(week => `${spanLabel(week.from, week.to)}  ${shareOf(week.firstNg, week.judged)} ${partOf(week.firstNg, week.judged)}`).join("\n"))} className="inline-block">
    <small className="text-xs whitespace-nowrap text-soft">{last}</small>
    {dots.length > 1 && <svg aria-hidden viewBox="0 0 64 18" className="ms-auto block h-4.5 w-16 text-series-1"><path d="M0 17H64" className="stroke-line" />
      <polyline points={dots.map(dot => `${dot.x},${dot.y}`).join(" ")} fill="none" stroke="currentColor" strokeWidth="1.6" />
      {dots.map(dot => <circle key={dot.x} cx={dot.x} cy={dot.y} r="2" fill="currentColor" />)}</svg>}
  </span>;
}

type By = "user" | "ai";

function Reasons({ project, span, open, narrowed }: Pick<TabProps, "project" | "span" | "open"> & { narrowed: boolean }) {
  const { t } = useTranslation("analysis");
  const [by, setBy] = useKept<By>("reasonsBy", "user");
  const props = { project, span, open };
  return <Section name="reasons" info={<Meanings of={(["fix", "redo"] as const).map(key => ({ key, name: t(`overview.decision.${key}`) }))} />} note={narrowed ? t("issues.reasonsWhole") : undefined}>
    <Seg label={t("overview.row.reasons")} value={by} onChange={setBy} items={[["user", t("overview.metric.user")], ["ai", t("overview.metric.ai")]]} />
    <div className="mt-3">{by === "user" ? <UserReasons {...props} /> : <AiReasons {...props} />}</div>
  </Section>;
}
type ReasonProps = Pick<TabProps, "project" | "span" | "open">;
function UserReasons({ project, span, open }: ReasonProps) {
  const set = useReadSet("userReasons", [useRework(project, span)]);
  return <ReadPart set={set} skeleton={<SectionSkeleton />}>{([view]) => <ReasonBars decisions={(view as ReworkTasksView).decisions.user} by="user" open={open} />}</ReadPart>;
}
function AiReasons({ project, span, open }: ReasonProps) {
  const set = useReadSet("aiReasons", [useProcess(project, span)]);
  return <ReadPart set={set} skeleton={<SectionSkeleton />}>{([data]) =>
    <ReasonBars decisions={(data as ProcessTasksView).aiDecisions} by="ai" open={open} />}</ReadPart>;
}

function ReasonBars({ decisions: { taken, causes, aspects }, by, open }: { decisions: ReworkTasksView["decisions"]["user"]; by: By; open: OpenMetric }) {
  const { t } = useTranslation("analysis");
  const source = { source: "decisions", decisionBy: by } as const;
  if (!taken.length) return <p className="text-sm text-muted">{t("overview.empty")}</p>;
  const bars = <Kind extends string>(title: string, rows: { kind: Kind; count: number }[], words: string, select: (kind: Kind) => Parameters<OpenMetric>[0]) => {
    const all = rows.reduce((sum, row) => sum + row.count, 0);
    return <div><SubTitle>{title}</SubTitle>
      {rows.length ? <BarList items={[...rows].sort((a, b) => b.count - a.count).map(row => ({ key: row.kind, label: t(`${words}.${row.kind}`), value: row.count,
        text: <>{shareOf(row.count, all)}<Aside>{format("tasks", row.count)}</Aside></>, open: () => open(select(row.kind)) }))} />
        : <p className="text-sm text-muted">{t("overview.empty")}</p>}</div>;
  };
  return <>
    <p className="mb-4 flex flex-wrap gap-x-4 text-sm">{taken.map(({ kind, count }) =>
      <button key={kind} type="button" className={cn(OPEN, LINE)} onClick={() => open({ ...source, decisionCode: kind })}>
        <span className="text-muted">{t(`overview.decision.${kind}`)}</span> <b className="font-medium tabular-nums">{format("tasks", count)}</b><OpenMark /></button>)}</p>
    <div className="grid gap-x-8 gap-y-5 @min-pane-sm/analysis:grid-cols-2">
      {bars(t("overview.metric.cause"), causes, "cause", kind => ({ ...source, decisionCause: kind }))}
      {bars(t("issues.aspect"), aspects, "aspect", kind => ({ ...source, decisionAspect: kind }))}
    </div>
  </>;
}
