import { memo } from "react";
import { useTranslation } from "react-i18next";
import { analysisWaitAges, analysisWaitKinds } from "@alpacawork/contract/analysis-place";
import { AnalysisDisclosure } from "./AnalysisDisclosure";
import { Grass } from "./charts";
import { CostGaps } from "./CompareParts";
import type { AnalysisDetailProps } from "./DetailFigures";
import type { CoreTasksView, CostTasksView, CostUsageView, ReworkTasksView, UsageOperationsView, WaitingTasksView } from "./contract";
import { useOperations, useUsageCost, useWaiting } from "./data";
import { delta, duration, format, percent, shareDelta, spanLabel } from "./format";
import { LaunchChart } from "./LaunchChart";
import { showFace } from "./open";
import { ageColors, BarList, BlockTitle, colors, Figure, InfoCard, LayerTitle, LinkButton, Meanings, MetricTrend, SectionSkeleton, SubTitle, type ChartSeries } from "./OverviewParts";
import { ReadPart, tip, useReadSet, Value } from "./parts";
import type { ListValue } from "./place";
import { Lead, Leads, Parts, Row } from "./rows";
import { useSettingMarks } from "./setting-marks";
import { WorkBand } from "./WorkBand";

type Props = AnalysisDetailProps & { core: CoreTasksView; cost: CostTasksView; rework: ReworkTasksView; root: HTMLElement | null };

/** How the work goes: its quality, cost, time and questions by day, the tasks waiting for the user, and how much was done each day. */
export const TrendTab = memo(function TrendTab({ core, cost, rework, root, ...details }: Props) {
  const { t } = useTranslation("analysis");
  const { open, project, span } = details;
  const { counts: { value }, daily, head } = core;
  const marks = useSettingMarks(project, span, head);
  const metric = (name: string) => t(`overview.metric.${name}`);
  /** Names on the chart with what each means; `rolling7` ends the ones whose lines are of seven days. */
  const meanings = (...of: [key: string, color?: string][]) => <Meanings of={of.map(([key, color]) => ({ key, color, name: metric(key) }))} />;
  const accepted = (facet?: string) => ({ source: "acceptance" as const, facet });
  const series = (name: string, color: string, total: number, read: (point: typeof daily[number]) => number, facet = name): ChartSeries =>
    ({ name: metric(name), color, total, values: daily.map(read), selection: accepted(facet) });
  const { sendBacks, questions, recommendations } = rework;
  const spent = cost.counts.value;
  const roleNames = ["owner", "worker", "reviewer"] as const, roleColors = [colors.part1, colors.part2, colors.part3];
  const roles = roleNames.map((role, at): ChartSeries => {
    const total = spent.roles[role], all = spent.roles.owner + spent.roles.worker + spent.roles.reviewer;
    return { name: t(`compare.role.${role}`), color: roleColors[at]!, total,
      values: cost.daily.map(point => point.roles[role]), label: `${format("money", total)} (${percent(all ? total / all : null)})` };
  });
  const hours = (name: string, color: string | undefined, read: (point: typeof daily[number]) => number | null) =>
    ({ scale: "hours" as const, lines: [{ name: metric(name), color, values: daily.map(read), format: duration }] });
  return <>
    <WorkBand work={core.activeWork} />
    {head.firstDay === null && <p className="mb-5 text-soft">{t("face.empty")}</p>}
    <LeadFigures core={core} cost={cost} open={open} />
    <LayerTitle name="quality" />
    <MetricTrend name="quality" head={head} daily={daily} open={open} selection={accepted()} kind="tasks" marks={marks}
      series={[
        series("withoutChoiceOrCorrection", colors.good, value.withoutChoiceOrCorrection, point => point.withoutChoiceOrCorrection),
        series("withChoiceWithoutCorrection", colors.choice, value.withChoiceWithoutCorrection, point => point.withChoiceWithoutCorrection),
        series("withCorrections", colors.change, value.corrected, point => point.corrected, "corrected"),
        series("sentBack", colors.stopped, value.sentBack, point => point.sentBack),
      ]}
      lines={[{ scale: "percent", top: 1, lines: [
        { name: `${metric("withoutCorrection")}${t("sep")}${metric("rolling7")}`, values: daily.map(point => point.rolling7.withoutCorrection.value), format: percent },
        { name: `${metric("withoutChoiceOrCorrection")}${t("sep")}${metric("rolling7")}`, color: "var(--color-done)",
          values: daily.map(point => point.rolling7.withoutChoiceOrCorrection.value), format: percent },
      ] }]}
      info={<>
        {meanings(["withoutChoiceOrCorrection", colors.good], ["withChoiceWithoutCorrection", colors.choice], ["withCorrections", colors.change], ["sentBack", colors.stopped],
          ["withoutCorrection"], ["withoutQuestionsOneSubmission"], ["rolling7"])}
        <SubTitle>{metric("submissionsWithoutSendBack")}</SubTitle>
        {(["oneSubmission", "multipleSubmissions", "noSubmission"] as const).map(bucket =>
          <Figure key={bucket} label={metric(bucket)} value={format("tasks", sendBacks.buckets[bucket].tasks)} />)}
        <SubTitle>{metric("sentBack")}</SubTitle>
        <Figure label={metric("noResubmission")} value={format("tasks", sendBacks.buckets.noResubmission.tasks)} />
        <Figure label={metric("afterAcceptance")} value={format("times", sendBacks.afterAcceptance)} />
        <Figure label={metric("multipleTokenShare")} value={partOf(sendBacks.multipleTokenShare, value => format("tokens", value))} />
        <Figure label={metric("multipleAiShare")} value={partOf(sendBacks.multipleAiShare, duration)} />
      </>}>
      <Figure label={metric("stopped")} value={format("tasks", value.stopped)} open={value.stopped ? () => open(accepted("stopped")) : undefined} />
      <Figure label={metric("withoutQuestionsOneSubmission")} value={format("tasks", value.withoutQuestionsOneSubmission)}
        open={value.withoutQuestionsOneSubmission ? () => open(accepted("withoutQuestionsOneSubmission")) : undefined} />
      <SubTitle className="mt-3">{t("trend.sendBackCost")}</SubTitle>
      {(["one", "multiple"] as const).map(facet => {
        const { tasks, tokens, aiMs } = sendBacks.frequency[facet];
        return <Figure key={facet} label={`${metric(facet)} (${format("tasks", tasks)}・${percent(sendBacks.accepted ? tasks / sendBacks.accepted : null)})`}
          value={tasks ? `${format("tokens", tokens.perTask ?? 0)}${t("sep")}${duration(aiMs.perTask ?? 0)}` : "—"}
          open={tasks ? () => open({ source: "multipleSendBacks", facet, tab: "tasks" }) : undefined} />;
      })}
    </MetricTrend>
    <LayerTitle name="cost">{t("trend.costNote")}</LayerTitle>
    <MetricTrend name="cost" head={head} daily={cost.daily} open={open} kind="money" marks={marks} series={roles}
      lines={[{ scale: "money", lines: [{ name: metric("rollingMedian"), values: cost.daily.map(point => point.rolling7), format: usd }] }]}
      info={<><Meanings of={[...roleNames.map((role, at) => ({ key: role, color: roleColors[at]!, name: t(`compare.role.${role}`) })), { key: "costMedian", name: metric("rollingMedian") }]} />
        {(["first", "later"] as const).map(part => { const { perTask } = value.tokens[part];
        return <Figure key={part} label={`${metric(`${part}Tokens`)}${t("sep")}${t("trend.tokensPerTask")}`} value={perTask === null ? "—" : format("tokens", perTask)} />; })}</>}>
      <Figure label={t("trend.tokensPerTask")} value={value.tokens.total.perTask === null ? "—" : format("tokens", value.tokens.total.perTask)}
        open={value.accepted ? () => open(accepted("tokens")) : undefined} />
      <CostGaps unpriced={spent.unpriced} unrecorded={spent.unrecorded} />
    </MetricTrend>
    <ModelCost {...details} root={root} />
    <LayerTitle name="time" />
    <MetricTrend name="time" head={head} daily={daily} open={open} selection={accepted()} kind="hours"
      series={[
        { ...series("aiMs", colors.total, value.time.aiMs.total, point => point.time.aiMs.total), name: metric("aiMsTotal") },
        series("thisTaskWaitMs", colors.you, value.time.thisTaskWaitMs.total, point => point.time.thisTaskWaitMs.total),
      ]}
      info={<>
        {meanings(["aiMsTotal", colors.total], ["thisTaskWaitMs", colors.you], ["rolling7"])}
        <Figure label={metric("awayWaitMs")} value={duration(value.time.awayWaitMs)} />
        <Figure label={metric("otherTasksWaitMs")} value={duration(value.time.otherTasksWaitMs)} />
      </>}
      lines={[hours("rollingAiMs", undefined, point => point.rolling7.aiMsPerTask.value),
        hours("rollingWait", "var(--color-turn)", point => point.rolling7.thisTaskWaitMsPerTask.value)]}>
      <Figure label={metric("thisTaskWaitAverage")} value={value.time.thisTaskWaitMs.perTask === null ? "—" : duration(value.time.thisTaskWaitMs.perTask)} />
    </MetricTrend>
    <LayerTitle name="questions" />
    <MetricTrend name="questions" head={head} daily={rework.daily} open={open} selection={{ source: "questions" }} kind="questions"
      series={([["answered", colors.good, of => of.normal + of.corrected.questions], ["replaced", colors.change, of => of.replaced.questions],
        ["withdrawn", colors.stopped, of => of.withdrawn], ["open", colors.choice, of => of.open]] satisfies [string, string, (of: typeof questions | typeof rework.daily[number]["questions"]) => number][])
        .map(([facet, color, count]): ChartSeries => ({ name: metric(facet), color, total: count(questions), values: rework.daily.map(point => count(point.questions)), selection: { source: "questions", facet } }))}
      lines={[{ scale: "percent", top: 1, lines: [
        { name: `${metric("matched")}${t("sep")}${metric("rolling7")}`, values: rework.daily.map(point => point.rolling7.identified.value), format: percent },
        { name: `${metric("all")}${t("sep")}${metric("rolling7")}`, color: "var(--color-done)", values: rework.daily.map(point => point.rolling7.all.value), format: percent },
      ] }]}
      info={<>
        {meanings(["replaced", colors.change], ["withdrawn", colors.stopped], ["corrected"], ["matched"], ["unidentified"], ["rolling7"])}
        <p>{t("overview.noFirstViewed")}</p>
        {(["direct", "relayed", "unknownSource", "accept", "choose"] as const).map(key =>
          <Figure key={key} label={t(`overview.questionCorrection.${key}`)} value={format("questions", questions.corrected[key])} />)}
        <Figure label={metric("quickResponseMedian")} value={questions.response.within30MinutesMedianMs === null ? "—"
          : `${duration(questions.response.within30MinutesMedianMs)} (${format("questions", questions.response.within30Minutes)})`} />
      </>}>
      <Figure label={metric("corrected")} value={format("questions", questions.corrected.questions)}
        open={questions.corrected.questions ? () => open({ source: "questions", facet: "corrected" }) : undefined} />
      <Figure label={metric("matched")} value={ratio(recommendations.identified)}
        open={recommendations.identified.numerator ? () => open({ source: "recommendations", facet: "matched" }) : undefined} />
      <Figure label={metric("all")} value={ratio(recommendations.all)}
        open={recommendations.all.denominator ? () => open({ source: "recommendations", facet: "all" }) : undefined} />
      <Figure label={metric("unidentified")} value={format("questions", recommendations.unidentified)}
        open={recommendations.unidentified ? () => open({ source: "recommendations", facet: "unidentified" }) : undefined} />
      <Figure label={metric("responseMedian")} value={questions.response.medianMs === null ? "—" : duration(questions.response.medianMs)} />
    </MetricTrend>
    <WaitingAndActivity {...details} root={root} />
    <Launches {...details} root={root} />
    <div className="mt-6">
      <AnalysisDisclosure name="waitingHistory" {...details} />
      <AnalysisDisclosure name="taskHistory" {...details} />
      <AnalysisDisclosure name="sendBacks" {...details} />
      <AnalysisDisclosure name="revisions" {...details} />
      <AnalysisDisclosure name="turns" {...details} />
      <AnalysisDisclosure name="breakdown" {...details} />
    </div>
  </>;
});

const usd = (value: number) => format("money", value);
const ratio = ({ value, numerator, denominator }: { value: number | null; numerator: number; denominator: number }) =>
  `${percent(value)} (${numerator}/${denominator})`;

const partOf = ({ value, numerator, denominator }: ReworkTasksView["sendBacks"]["multipleAiShare"], amount: (value: number) => string) =>
  value === null ? "—" : `${percent(value)} (${amount(numerator)}/${amount(denominator)})`;

/** The four numbers the tab opens with, each with its last seven days beside the seven before. */
function LeadFigures({ core, cost, open }: Pick<Props, "core" | "cost" | "open">) {
  const { t } = useTranslation("analysis");
  const value = core.counts.value, spent = cost.counts.value;
  const metric = (name: string) => t(`overview.metric.${name}`);
  const week = core.daily.at(-1)?.rolling7;
  /** A moving value ends on its day, so the last day's is that of the last seven days. */
  const weeks = (now: string, before: string, gap: string | null) => <div className="text-soft">
    <div>{t("trend.last7")} {now}{gap && <span className="ms-1 whitespace-nowrap">{gap}</span>}</div>
    <div>{t("trend.before7")} {before}</div>
  </div>;
  const shares = (name: "withoutCorrection" | "withoutChoiceOrCorrection") => {
    const now = week?.[name], before = core.weekBefore[name];
    return now && weeks(ratio(now), ratio(before), shareDelta(now.value, before.value));
  };
  const amounts = (kind: "money" | "hours", now: number | null | undefined, before: number | null) => {
    const words = (value: number | null) => value === null ? "—" : kind === "hours" ? duration(value) : usd(value);
    return now !== undefined && weeks(words(now), words(before), now === null || before === null ? null : delta(kind, now, before));
  };
  const choose = (facet?: string) => () => open({ source: "acceptance", facet });
  const named = (key: string, name = metric(key)) => <span className="flex items-center gap-1.5">{name}<InfoCard name={name}><p>{t(`overview.meaning.${key}`)}</p></InfoCard></span>;
  return <Leads>
    <Lead name={named("withoutCorrection")} compare={shares("withoutCorrection")}
      value={<Value kind="percent" value={value.withoutCorrectionRate.value} big onOpen={value.withoutCorrectionRate.numerator ? choose("withoutCorrection") : undefined} />}
      note={`${value.withoutCorrectionRate.numerator}/${format("tasks", value.accepted)}`} />
    <Lead name={named("withoutChoiceOrCorrection")} compare={shares("withoutChoiceOrCorrection")}
      value={<Value kind="percent" value={value.withoutChoiceOrCorrectionRate.value} big onOpen={value.withoutChoiceOrCorrectionRate.numerator ? choose("withoutChoiceOrCorrection") : undefined} />}
      note={`${value.withoutChoiceOrCorrectionRate.numerator}/${format("tasks", value.accepted)}`} />
    <Lead name={named("costMedian", t("trend.costMedian"))} compare={amounts("money", cost.daily.at(-1)?.rolling7, cost.weekBefore)}
      value={<Value kind="money" value={spent.median} big />} note={format("tasks", spent.accepted - spent.unpriced)} />
    <Lead name={named("aiMsAverage")} compare={amounts("hours", week?.aiMsPerTask.value, core.weekBefore.aiMsPerTask.value)}
      value={<Value kind="hours" value={value.time.aiMs.perTask} big />} note={format("tasks", value.accepted)} />
  </Leads>;
}

const SHOWN_MODELS = 5, SHOWN_WEEKS = 8;
const SERIES = ["bg-series-1", "bg-series-2", "bg-series-3", "bg-series-4", "bg-series-5", "bg-series-other"] as const;

/** What every Run cost by its model: the days' total, and each week's shares. */
function ModelCost({ project, span, root }: AnalysisDetailProps & { root: HTMLElement | null }) {
  const read = useUsageCost(project, span, root);
  const set = useReadSet("usageCost", [read.usage]);
  return <div ref={read.ref}><ReadPart set={set} skeleton={<SectionSkeleton shape="analysisRow" />}>{([view]) => <ModelCostRow view={view as CostUsageView} />}</ReadPart></div>;
}

function ModelCostRow({ view }: { view: CostUsageView }) {
  const { t } = useTranslation("analysis");
  const shown = view.models.slice(0, SHOWN_MODELS), rest = view.models.slice(SHOWN_MODELS);
  const items = [...shown.map(({ model, total, weeks }) => ({ name: model, total, weeks })), ...rest.length ? [{ name: t("details.others"),
    total: rest.reduce((sum, model) => sum + model.total, 0), weeks: view.weeks.map((_, week) => rest.reduce((sum, model) => sum + model.weeks[week]!, 0)) }] : []]
    .map((item, at) => ({ ...item, color: SERIES[at < shown.length ? at : SHOWN_MODELS]! }));
  const from = Math.max(0, view.weeks.length - SHOWN_WEEKS);
  return <Row left={<>
    <BlockTitle name="modelCost" />
    <Figure label={t("compare.total")} value={usd(view.total)} />
    {view.weeks.length > 1 && <Parts items={items.map(item => ({ color: item.color, name: item.name, value: usd(item.total), share: percent(view.total ? item.total / view.total : null),
      }))} />}
    <CostGaps unpriced={view.unpriced} unrecorded={view.unrecorded} />
    <LinkButton onClick={() => showFace({ tab: "model" })}>{t("trend.compareModels")}</LinkButton>
  </>}>
    {/* One week's shares are read as lengths from one line; weeks side by side as stacks. */}
    {view.weeks.length === 1 && <BarList items={items.map(item => ({ key: item.name, label: item.name, value: item.total, color: item.color,
      text: <>{usd(item.total)}<small className="ms-1.5 min-w-[5ch] text-xs font-normal text-soft">{percent(view.total ? item.total / view.total : null)}</small></> }))} />}
    {view.weeks.length > 1 && <div className="grid auto-cols-[minmax(0,1fr)] grid-flow-col gap-x-2 narrow:gap-x-1">
      {view.weeks.slice(from).map((week, index) => {
        const at = from + index, total = items.reduce((sum, item) => sum + item.weeks[at]!, 0);
        const words = [`${spanLabel(week.from, week.to)}  ${usd(total)}`, ...items.filter(item => item.weeks[at]! > 0)
          .map(item => `${item.name}  ${usd(item.weeks[at]!)} (${percent(item.weeks[at]! / total)})`),
        ...rest.filter(({ weeks }) => weeks[at]! / total >= 0.01).sort((a, b) => b.weeks[at]! - a.weeks[at]!).map(({ model, weeks }) => `– ${model}  ${usd(weeks[at]!)}`)].join("\n");
        return <button key={week.from} type="button" {...tip(words)} data-tip-tap="" className="min-w-0 rounded-mark text-center text-xs">
          <b className="block truncate font-semibold">{usd(total)}</b>
          <span className="my-1 flex h-44 flex-col-reverse gap-0.5 overflow-hidden rounded-t-mark narrow:h-36">
            {total > 0 && items.map(item => item.weeks[at]! > 0 && <i key={item.name} style={{ flex: `${item.weeks[at]!} 1 0px` }}
              className={`flex min-h-0 items-center justify-center overflow-hidden not-italic ${item.color}`}>
              {item.weeks[at]! / total >= 0.09 && <span className="rounded-mark bg-surface px-1 text-ink">{Math.round(item.weeks[at]! / total * 100)}%</span>}
            </i>)}
          </span>
          <span className="block text-soft">{shortDay(week.from)}–<wbr />{week.to.slice(5, 7) === week.from.slice(5, 7) ? Number(week.to.slice(8)) : shortDay(week.to)}</span>
        </button>;
      })}
    </div>}
  </Row>;
}
const shortDay = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8))}`;

/** The tasks waiting for the user now, by what they wait for and for how long, and the calendar of the finished ones: one read answers both. */
function WaitingAndActivity({ project, span, openList, root }: AnalysisDetailProps & { root: HTMLElement | null }) {
  const { t } = useTranslation("analysis");
  const read = useWaiting(project, span, root);
  const set = useReadSet("waiting", [read.waiting]);
  return <div ref={read.ref}><ReadPart set={set} skeleton={<><SectionSkeleton shape="analysisRow" /><SectionSkeleton shape="analysisRow" /></>}>{([data]) => {
    const { head, waitingForUser, waitAges, grass } = data as WaitingTasksView;
    const list = (value: ListValue) => () => openList({ set: "waitingForUser", value, group: null, member: null, days: { from: head.today, to: head.today } });
    return <>
      <Row left={<>
        <BlockTitle name="waiting" />
        {analysisWaitKinds.map(kind => <Figure key={kind} label={t(`waiting.${kind}`)} value={format("tasks", waitingForUser[kind])}
          open={waitingForUser[kind] ? list(kind) : undefined} />)}
      </>}>
        <BarList items={analysisWaitAges.map(age => ({ key: age, label: t(`waitAges.${age}`), color: ageColors[age], value: waitAges[age],
          text: format("tasks", waitAges[age]), open: waitAges[age] ? list(age) : undefined }))} />
      </Row>
      <LayerTitle name="usage" />
      <Row left={<BlockTitle name="activity" />}>
        <Grass from={grass.from} counts={grass.finished} firstDay={head.firstDay} today={head.today} span={head.period} />
      </Row>
    </>;
  }}</ReadPart></div>;
}

/** How many Runs were launched each day, and their tokens. */
function Launches({ project, span, open, openList, root }: AnalysisDetailProps & { root: HTMLElement | null }) {
  const read = useOperations(project, span, root);
  const set = useReadSet("operations", [read.operations]);
  return <div ref={read.ref}><ReadPart set={set} skeleton={<SectionSkeleton shape="analysisRow" />}>{([view]) =>
    <LaunchChart operations={view as UsageOperationsView} open={open} openList={openList} />}</ReadPart></div>;
}
