import { useTranslation } from "react-i18next";
import type { AnalysisCompareRow } from "@alpacawork/contract/analysis-compare";
import { Button } from "@/components/ui/button";
import { MoreLine } from "@/components/ui/disclosure";
import { Tag } from "@/components/ui/tag";
import { Seg } from "@/components/ui/tabs";
import { useProjectNames } from "@/features/change-history/data";
import { CheckFolderTag } from "@/features/reader/turns/Checklist";
import { openSettings } from "@/state/dialog-store";
import { isNarrowed, FilterBar, NoRecord } from "./CompareFilters";
import { Note, CompareTable, CostGaps, CostTag, FEW, ModelKey, pagesOf, QualityTag, Scatter, Section, Spent, times, usd, useOpenRow, WorkLines, type Column } from "./CompareParts";
import type { CostUsageView } from "./contract";
import { useCompare, useUsageCost, type CompareQuery } from "./data";
import type { AnalysisDetailProps, TabProps } from "./DetailFigures";
import { PageTail, TaskLink } from "./DetailRows";
import { format, instant, shareOf } from "./format";
import { useKept } from "./kept";
import { setFilters } from "./open";
import { LinkButton, Meanings, Rate, SectionSkeleton, SubTitle, Uncounted } from "./OverviewParts";
import { ReadPart, useReadSet } from "./parts";

type Place = Pick<AnalysisDetailProps, "project" | "span">;

/** Which model to give which work: the rules in effect with their results, the models side by side, and where the money went. */
export function ModelTab({ project, span, filters, root }: TabProps) {
  const { t } = useTranslation("analysis");
  const { size, since, folder, check, base } = filters;
  const same = { size, since, folder, check, limit: "100" };
  const place = { project, span };
  // Each side keeps a read of its own: the last answer of one never stands in for the other.
  const makers: CompareQuery = { by: "model", ...same, base }, reviewers: CompareQuery = { by: "reviewer", ...same };
  const ofMakers = useCompare(project, span, filters.reviewers ? null : makers), ofReviewers = useCompare(project, span, filters.reviewers ? reviewers : null);
  const counted = (filters.reviewers ? ofReviewers : ofMakers).data?.pages[0]?.counted;
  const names = ["size", "since", "folder", "check"] as const;
  const metric = (name: string) => t(`overview.metric.${name}`);
  const meanings = filters.reviewers ? [{ key: "firstNg", name: metric("firstNg") }, { key: "recheckedNg", name: t("compare.recheckedNg") }]
    : [check ? { key: "firstOk", name: metric("firstOk") } : { key: "withoutCorrection", name: metric("withoutCorrection") }, { key: check ? "costOneItem" : "costOne", name: t("compare.costOne") },
      { key: "relative", name: t("compare.relative") }, { key: "tags", name: t("compare.tags") }];
  return <>
    <FilterBar names={names} {...place} filters={filters} />
    {check ? <Note className="-mt-2 mb-4 text-sm">{t("compare.checkOnly")}</Note> : <RuleResults {...place} size={size} note={since || folder ? t("rules.onlySize") : undefined} />}
    <Section name={filters.reviewers ? "reviewers" : "models"} info={<><Meanings of={meanings} /><CostGaps {...counted} /></>}>
      <Seg label={t("overview.row.models")} value={filters.reviewers ? "reviewers" : "makers"}
        items={[["makers", t("compare.makers")], ["reviewers", t("compare.reviewers")]]}
        onChange={value => setFilters({ reviewers: value === "reviewers" ? "1" : undefined })} />
      <div className="mt-3">{filters.reviewers ? <Reviewers {...place} query={reviewers} read={ofReviewers} />
        : <Makers {...place} query={makers} read={ofMakers} filtered={isNarrowed(names, filters)} />}</div>
    </Section>
    {!check && <ModelSpend {...place} root={root} />}
  </>;
}

type RuleRow = AnalysisCompareRow<"rule">;
const SHOWN_RULES = 6;

function RuleResults({ project, span, size, note }: Place & { size?: string; note?: string }) {
  const { t } = useTranslation("analysis");
  const projects = useProjectNames();
  const [all, setAll] = useKept("allRules", false);
  const read = useCompare(project, span, { by: "rule", size, limit: "100" });
  const set = useReadSet("rules", [read]);
  const order = ([first, ...others]: string[]) => !first ? t("rules.none") : others.length ? t("rules.order", { first, others: others.join(t("rules.join")) }) : first;
  const columns: Column<RuleRow>[] = [
    { key: "runs", label: t("rules.runs"), cell: row => format("times", row.runs), sort: row => row.runs },
    { key: "total", label: t("compare.cost"), cell: row => row.runs ? usd(row.totalCost) : <Uncounted kind="times" />, sort: row => row.totalCost },
    { key: "adopted", label: t("rules.adopted"), cell: row => row.adopted === null ? "—" : <Rate part={row.adopted} whole={row.decided} />,
      sort: row => row.adopted === null || !row.decided ? null : row.adopted / row.decided },
  ];
  return <Section name="rules" note={note} info={<><Meanings of={[{ key: "adopted", name: t("rules.adopted") }, { key: "costRun", name: t("rules.costOne") }, { key: "named", name: t("rules.named") }]} />
    <CostGaps runs {...read.data?.pages[0]?.counted} /></>}><ReadPart set={set} skeleton={<SectionSkeleton shape="analysisList" />}>{([data]) => {
    const page = pagesOf(data, "rule")[0]!, rows = [...page.rows].sort((a, b) => b.totalCost - a.totalCost);
    if (!rows.length) return <p className="text-sm text-muted">{t(size ? "empty.filtered" : "empty.period")}</p>;
    return <>
      <CompareTable label={t("overview.row.rules")} heading={t("rules.work")} columns={columns} rows={all ? rows : rows.slice(0, SHOWN_RULES)}
        rowKey={row => row.key} sort="total" name={row => <>{row.label ?? t("panels:models.default")}{!project && row.project && <small className="text-xs font-normal text-soft">{projects.get(row.project)}</small>}</>}
        note={row => order(row.order)}
        detail={row => <RuleDetail project={project} span={span} size={size} rule={row} />} />
      {rows.length > SHOWN_RULES && <MoreLine open={all} onClick={() => setAll(!all)}
        label={all ? t("work.fewer") : t("work.more", { count: rows.length - SHOWN_RULES })} />}
      <LinkButton onClick={() => setFilters({ change: undefined }, "change")}>{t("rules.changes")}</LinkButton>
    </>;
  }}</ReadPart></Section>;
}

function RuleDetail({ project, span, size, rule }: Place & { size?: string; rule: RuleRow }) {
  const { t } = useTranslation("analysis");
  const read = useCompare(project, span, { by: "rule", size, key: rule.key });
  const set = useReadSet("rule", [read]);
  return <ReadPart set={set} skeleton={<SectionSkeleton shape="analysisList" />}>{([data]) => {
    const pages = pagesOf(data, "rule"), detail = pages[0]!.detail;
    if (detail?.by !== "rule") return null;
    type Use = typeof detail.after[number];
    const columns: Column<Use>[] = [
      { key: "runs", label: t("rules.runs"), cell: use => format("times", use.runs), sort: use => use.runs },
      { key: "cost", label: t("rules.costOne"), cell: use => usd(use.cost), sort: use => use.cost },
      { key: "adopted", label: t("rules.adopted"), cell: use => use.adopted === null ? "—" : <Rate part={use.adopted} whole={use.decided} />,
        sort: use => use.adopted === null || !use.decided ? null : use.adopted / use.decided },
    ];
    const table = (label: string, rows: Use[]) => rows.length > 0 && <div className="mt-3"><SubTitle>{label}</SubTitle>
      <CompareTable label={label} heading={t("overview.metric.model")} columns={columns} rows={rows} rowKey={use => `${use.model} ${use.named}`} sort="runs"
        faint={use => use.runs < FEW} name={use => <ModelKey name={use.model} />}
        note={use => [use.named && t("rules.named"), t("rules.tasks", { count: use.tasks })].filter(Boolean).join(t("sep"))} /></div>;
    const unused = pages.flatMap(page => page.detail?.by === "rule" ? page.detail.unused.rows : []);
    const at = rule.changedAt && instant(rule.changedAt, pages[0]!.head.timeZone);
    return <div className="text-sm">
      {rule.description && <p className="text-soft">{rule.description}</p>}
      {table(at ? t("rules.after", { at }) : t("rules.whole"), detail.after)}
      {table(t("rules.before"), detail.before)}
      {unused.length > 0 && <><SubTitle className="mt-3">{t("rules.unused")}</SubTitle>
        <ul>{unused.map(use => <li key={use.task}><TaskLink task={use.task} title={use.title}
          note={use.runs.map(run => <span key={run.run} className="block"><span className="text-(--sent-back)">{t(`overview.decision.${run.decision}`)}</span> <ModelKey name={run.model} /></span>)} /></li>)}</ul>
        <PageTail query={read} total={detail.unused.total} shown={unused.length} /></>}
      <LinkButton onClick={() => openSettings("models", "tasksAi")}>{t("rules.settings")}</LinkButton>
    </div>;
  }}</ReadPart>;
}

type ModelRow = AnalysisCompareRow<"model">;
type CompareRead = ReturnType<typeof useCompare>;

/** The models that made the accepted work, or the items of one check. */
function Makers({ project, span, query, read, filtered }: Place & { query: CompareQuery; read: CompareRead; filtered: boolean }) {
  const { t } = useTranslation("analysis");
  const [few, setFew] = useKept("few", false);
  const table = t("compare.makers"), openRow = useOpenRow(table);
  const set = useReadSet("makers", [read]);
  return <ReadPart set={set} skeleton={<SectionSkeleton shape="analysisOverview" />}>{([data]) => {
    const { rows, base, rulesChangedAt, head, counted } = pagesOf(data, "model")[0]!;
    if (!rows.length) return <NoRecord filtered={filtered} span={span} />;
    const good = t(query.check ? "overview.metric.firstOk" : "overview.metric.withoutCorrection"), relative = t("compare.relative");
    const enough = rows.filter(row => row.count >= FEW), rest = rows.filter(row => row.count < FEW);
    const points = enough.flatMap(row => row.relativeCost !== null && row.sized >= FEW
      ? [{ key: row.key, count: row.count, share: row.good / row.count, ratio: row.relativeCost }] : []);
    const columns: Column<ModelRow>[] = [
      { key: "good", label: good, cell: row => <Rate part={row.good} whole={row.count} />, sort: row => row.good / row.count },
      { key: "cost", label: t("compare.costOne"), cell: row => usd(row.cost), sort: row => row.cost },
      { key: "relative", label: relative, cell: row => row.relativeCost === null ? <Uncounted /> : <><b className="font-medium">{times(row.relativeCost, t("compare.times"))}</b>
        {row.sized < row.count && <small className="block text-xs text-soft">{t("compare.of", { count: row.sized })}</small>}</>, sort: row => row.relativeCost },
      { key: "total", label: t("compare.total"), cell: row => usd(row.totalCost), sort: row => row.totalCost },
    ];
    const latest = rulesChangedAt && !query.since && instant(rulesChangedAt, head.timeZone);
    const name = (row: ModelRow) => <><ModelKey name={row.key} />{row.key === base ? <Tag tone="neutral-tint">{t("compare.base")}</Tag>
      : row.count >= FEW && (row.quality === "unclear" && row.costDifference === "unclear" ? <QualityTag value="unclear" />
        // Only what differs is said beside the other: a clear difference is not lost among what is not.
        : <span className="flex flex-none gap-x-2">{row.quality !== "unclear" && <QualityTag value={row.quality} prefix />}{row.costDifference !== "unclear" && <CostTag value={row.costDifference} prefix />}</span>)}</>;
    const note = (row: ModelRow) => {
      const after = latest ? row.sinceRuleChange : null;
      return <span className="flex flex-wrap gap-x-3">
        {!!after?.count && <span>{t("compare.afterRules", { at: latest, count: after.count, share: shareOf(after.good, after.count), cost: usd(after.cost) })}</span>}
        {row.ownCost !== null && row.totalCost > 0 && <span>{t("compare.own", { share: shareOf(row.ownCost, row.totalCost) })}</span>}
      </span>;
    };
    const tableOf = (of: ModelRow[]) => <CompareTable label={table} heading={table} columns={columns} rows={of} rowKey={row => row.key}
      sort="total" name={name} note={note} faint={row => row.count < FEW}
      detail={row => <MakerDetail project={project} span={span} query={{ ...query, key: row.key }} canBase={row.key !== base && row.count >= FEW} />} />;
    return <>
      <Note className="mb-3 text-sm [overflow-wrap:anywhere]">{base && enough.length > 1 ? t("compare.baseNote", { count: counted.all, model: base }) : t("compare.of", { count: counted.all })}</Note>
      {points.length > 1 && <Scatter points={points} left={enough.filter(row => !points.some(point => point.key === row.key)).map(row => row.key)} yName={good} xName={relative} open={openRow} />}
      {tableOf(enough.length ? enough : rest)}
      {enough.length > 0 && rest.length > 0 && <><MoreLine open={few} onClick={() => setFew(!few)} label={t("compare.few", { count: rest.length })} />{few && tableOf(rest)}</>}
    </>;
  }}</ReadPart>;
}

function MakerDetail({ project, span, query, canBase }: Place & { query: CompareQuery; canBase: boolean }) {
  const { t } = useTranslation("analysis");
  const read = useCompare(project, span, query);
  const set = useReadSet("maker", [read]);
  return <>
    {canBase && <Button type="button" variant="outline" className="my-1" onClick={() => setFilters({ base: query.key })}>{t("compare.setBase")}</Button>}
    <ReadPart set={set} skeleton={<SectionSkeleton shape="analysisList" />}>{([data]) => {
      const works = pagesOf(data, "model").flatMap(page => page.detail?.by === "model" ? [page.detail.work] : []), rows = works.flatMap(work => work.rows);
      return <><WorkLines rows={rows} /><PageTail query={read} total={works[0]?.total ?? 0} shown={rows.length} /></>;
    }}</ReadPart>
  </>;
}

type ReviewerRow = AnalysisCompareRow<"reviewer">;

/** The models that reviewed: how they judged, and how their OKs held when judged again. */
function Reviewers({ project, span, query, read }: Place & { query: CompareQuery; read: CompareRead }) {
  const { t } = useTranslation("analysis");
  const set = useReadSet("reviewers", [read]);
  const columns: Column<ReviewerRow>[] = [
    { key: "verdicts", label: t("compare.verdicts"), cell: row => format("times", row.verdicts), sort: row => row.verdicts },
    { key: "firstNg", label: t("overview.metric.firstNg"), cell: row => <Rate part={row.firstNg} whole={row.firstVerdicts} kind="times" />, sort: row => row.firstVerdicts ? row.firstNg / row.firstVerdicts : null },
    { key: "rechecked", label: t("compare.recheckedNg"), cell: row => <Rate part={row.recheckedNg} whole={row.rechecked} kind="times" />, sort: row => row.rechecked ? row.recheckedNg / row.rechecked : null },
    { key: "cost", label: t("compare.verdictCost"), cell: row => usd(row.cost), sort: row => row.cost },
  ];
  return <ReadPart set={set} skeleton={<SectionSkeleton shape="analysisList" />}>{([data]) => {
    const { rows } = pagesOf(data, "reviewer")[0]!;
    if (!rows.length) return <p className="text-sm text-muted">{t("empty.period")}</p>;
    return <CompareTable label={t("compare.reviewers")} heading={t("compare.reviewers")} columns={columns} rows={rows} rowKey={row => row.key} sort="verdicts"
      name={row => <ModelKey name={row.key} />} faint={row => row.verdicts < FEW}
      note={row => t("compare.recheckNote", { ok: row.ok, rechecked: row.rechecked, another: row.recheckedByAnother })}
      detail={row => <ReviewerDetail project={project} span={span} query={{ ...query, key: row.key }} />} />;
  }}</ReadPart>;
}

function ReviewerDetail({ project, span, query }: Place & { query: CompareQuery }) {
  const { t } = useTranslation("analysis");
  const read = useCompare(project, span, query);
  const set = useReadSet("reviewer", [read]);
  return <ReadPart set={set} skeleton={<SectionSkeleton shape="analysisList" />}>{([data]) => {
    const found = pagesOf(data, "reviewer").flatMap(page => page.detail?.by === "reviewer" ? [page.detail.recheckedNg] : []), rows = found.flatMap(page => page.rows);
    if (!rows.length) return <p className="text-sm text-muted">{t("compare.noRecheckedNg")}</p>;
    return <><SubTitle>{t("compare.recheckedNg")}</SubTitle>
      <ul>{rows.map(row => <li key={row.task}><TaskLink task={row.task} title={row.title}
        note={row.checks.map(check => <span key={check.key} className="block">{!check.key.includes(":") && <span className="font-mono">{check.key} </span>}{check.label} <CheckFolderTag path={check.folder} className="align-middle" />
          {check.count > 1 && ` ${format("times", check.count)}`}</span>)}>
        <b className="shrink-0 text-xs font-medium tabular-nums">{format("times", row.checks.reduce((sum, check) => sum + check.count, 0))}</b></TaskLink></li>)}</ul>
      <PageTail query={read} total={found[0]!.total} shown={rows.length} /></>;
  }}</ReadPart>;
}

type SpendModel = CostUsageView["models"][number];
type SpendPart = Pick<SpendModel, "roles" | "total">;
type SpendRow = SpendPart & Pick<SpendModel, "tasks"> & { name: string; parts: (SpendPart & { name: string })[] };
const SHOWN_SPEND = 7, ROLES = ["owner", "worker", "reviewer"] as const;
const together = (amounts: SpendPart["total"][]) => amounts.reduce((sum, { cost, tokens }) => ({ cost: sum.cost + cost, tokens: sum.tokens + tokens }), { cost: 0, tokens: 0 });

/** What every Run of the days cost, by its model and what it was launched as. */
function ModelSpend({ project, span, root }: Place & { root: HTMLElement | null }) {
  const { t } = useTranslation("analysis");
  const read = useUsageCost(project, span, root);
  const set = useReadSet("spend", [read.usage]);
  return <div ref={read.ref} data-read-part><ReadPart set={set} skeleton={<SectionSkeleton shape="analysisList" />}>{([data]) => {
    const { models, total, unpriced, unrecorded } = data as CostUsageView;
    const rest = models.slice(SHOWN_SPEND);
    const rows: SpendRow[] = models.slice(0, SHOWN_SPEND).map(model => ({ ...model, name: model.model, parts: model.efforts.map(({ effort, ...part }) => ({ name: effort ?? t("usage.effortNone"), ...part })) }));
    if (rest.length) rows.push({ name: t("details.others"), total: together(rest.map(model => model.total)), tasks: [], parts: rest.map(({ model, roles, total }) => ({ name: model, roles, total })),
      roles: { owner: together(rest.map(({ roles }) => roles.owner)), worker: together(rest.map(({ roles }) => roles.worker)), reviewer: together(rest.map(({ roles }) => roles.reviewer)) } });
    const most = Math.max(...rows.flatMap(row => ROLES.map(role => row.roles[role].cost)), 1);
    const columns: Column<SpendPart>[] = [...ROLES.map((role): Column<SpendPart> => ({ key: role, label: t(`compare.role.${role}`), group: role === "owner" ? undefined : t("compare.members"), sort: row => row.roles[role].cost,
      cell: row => <span className="-me-1 block h-full rounded-mark px-1 py-0.5" style={{ background: `color-mix(in oklab, var(--color-series-1) ${Math.round(row.roles[role].cost / most * 55)}%, transparent)` }}>
        <Spent {...row.roles[role]} /></span> })),
    { key: "total", label: t("compare.total"), sort: row => row.total.cost, cell: row => <span className="block py-0.5 font-medium"><Spent {...row.total} /></span> }];
    return <Section name="modelSpend" info={<><Meanings of={[...ROLES.map(role => ({ key: role, name: t(`compare.roleWhole.${role}`) })), { key: "spentTokens", name: t("overview.metric.tokens") }]} /><CostGaps runs unpriced={unpriced} unrecorded={unrecorded} /></>}
      aside={rows.length ? <>{t("compare.total")} {usd(total.cost)}{" "}<small className="ms-1 text-xs whitespace-nowrap">{t("compare.tokens", { tokens: format("tokens", total.tokens) })}</small></> : undefined}>
      {rows.length ? <CompareTable label={t("overview.row.modelSpend")} heading={t("overview.metric.model")} columns={columns} rows={rows} rowKey={row => row.name}
        name={row => row.parts === rows.at(-1)?.parts && rest.length ? row.name : <ModelKey name={row.name} />} detail={row => <>
          <CompareTable label={row.name} heading={rest.length && row === rows.at(-1) ? t("overview.metric.model") : t("usage.by.effort")} columns={columns} rows={row.parts} rowKey={part => part.name} name={part => part.name} sort="total" />
          {row.tasks.length > 0 && <><SubTitle className="mt-3">{t("compare.costlyTasks")}</SubTitle>
            <ul>{row.tasks.map(task => <li key={task.task}><TaskLink task={task.task} title={task.title}><span className="shrink-0 text-end text-xs font-medium tabular-nums"><Spent {...task.total} /></span></TaskLink></li>)}</ul></>}
        </>} /> : <p className="text-sm text-muted">{t("empty.period")}</p>}
    </Section>;
  }}</ReadPart></div>;
}
