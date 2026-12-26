import { memo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { analysisWaitAges, analysisWaitKinds } from "@alpacawork/contract/analysis-place";
import { AnalysisDisclosure } from "./AnalysisDisclosure";
import { Grass } from "./charts";
import { NoRecord } from "./CompareFilters";
import { CostGaps, usd } from "./CompareParts";
import type { AnalysisDetailProps } from "./DetailFigures";
import type { CoreTasksView, CostTasksView, CostUsageView, ReworkTasksView, UsageOperationsView, WaitingTasksView } from "./contract";
import { modelColors, OTHERS_COLOR } from "./series";
import { useOperations, useUsageCost, useWaiting } from "./data";
import { dayLabel, daysBetween, delta, duration, format, partOf, previousName, share, shareDelta, shareOf, spanLabel } from "./format";
import { LaunchChart } from "./LaunchChart";
import { useChosenPlace } from "./live";
import { showFace } from "./open";
import { ageColors, amounts, Aside, BarList, BlockTitle, colors, Explained, Figure, LayerTitle, LinkButton, Meanings, MetricTrend, Rate, SectionSkeleton, SubTitle, Uncounted, type ChartSeries } from "./OverviewParts";
import { ReadPart, tipOpens, Value } from "./parts";
import type { ListValue } from "./place";
import { Lead, Leads, Parts, Row } from "./rows";
import { useSettingMarks, type SettingChanges } from "./setting-marks";
import { WorkBand } from "./WorkBand";

type Opens = Pick<AnalysisDetailProps, "open" | "openList">;
type Props = Opens & Pick<AnalysisDetailProps, "span"> & { core: CoreTasksView; cost: CostTasksView; rework: ReworkTasksView; root: HTMLElement | null;
  /** The changes the charts mark, where they are read; whether they could not be. */
  changes: SettingChanges | undefined; changesFailed: boolean };

/** How the work goes: its quality, cost, time and questions by day, the tasks waiting for the user, and how much was done each day. */
export const TrendTab = memo(function TrendTab({ core, cost, rework, changes, changesFailed, span, root, ...opens }: Props) {
  const { t } = useTranslation("analysis");
  const { open, openList } = opens;
  const { counts: { value }, daily, head } = core;
  const marks = useSettingMarks(changes, changesFailed, head);
  const metric = (name: string) => t(`overview.metric.${name}`);
  // The seven days the moving numbers end on are the days shown: their last value is the number of the days itself.
  const week = daysBetween(head.period.from, head.period.to) === 7;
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
      values: cost.daily.map(point => point.roles[role]), share: shareOf(total, all) };
  });
  const hours = (name: string, color: string | undefined, told: boolean, read: (point: typeof daily[number]) => number | null) =>
    ({ scale: "hours" as const, lines: [{ name: metric(name), color, told, values: daily.map(read), format: duration }] });
  const perTask = (value: number | null, write: (value: number) => string) => value === null ? <Uncounted /> : write(value);
  return <>
    <WorkBand work={core.activeWork} />
    {head.firstDay === null ? <p className="mb-5 text-soft">{t("face.empty")}</p> : !value.accepted && <NoRecord span={span}>{t("empty.accepted")}</NoRecord>}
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
        { name: `${metric("withoutCorrection")}${t("sep")}${metric("rolling7")}`, told: true, values: daily.map(point => point.rolling7.withoutCorrection.value), format: share },
        { name: `${metric("withoutChoiceOrCorrection")}${t("sep")}${metric("rolling7")}`, color: "var(--color-done)", told: true,
          values: daily.map(point => point.rolling7.withoutChoiceOrCorrection.value), format: share },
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
        <Figure label={metric("multipleTokenShare")} value={amountOf(sendBacks.multipleTokenShare, value => format("tokens", value))} />
        <Figure label={metric("multipleAiShare")} value={amountOf(sendBacks.multipleAiShare, duration)} />
      </>}>
      <Figure label={metric("stopped")} value={format("tasks", value.stopped)} open={value.stopped ? () => openList({ set: "stopped", value: null, group: null, member: null }) : undefined} />
      <Figure label={metric("withoutQuestionsOneSubmission")} value={format("tasks", value.withoutQuestionsOneSubmission)}
        open={value.withoutQuestionsOneSubmission ? () => open(accepted("withoutQuestionsOneSubmission")) : undefined} />
      <SubTitle className="mt-3">{t("trend.sendBackCost")}</SubTitle>
      {(["one", "multiple"] as const).map(facet => {
        const { tasks, tokens, aiMs } = sendBacks.frequency[facet];
        return <Figure key={facet} label={<>{metric(facet)}<Aside>{shareOf(tasks, sendBacks.accepted)} {partOf(tasks, sendBacks.accepted)}</Aside></>}
          value={tasks ? amounts({ tokens: tokens.perTask, ms: aiMs.perTask, time: "time.ai" }) : <Uncounted />}
          open={tasks ? () => open({ source: "multipleSendBacks", facet, tab: "tasks" }) : undefined} />;
      })}
    </MetricTrend>
    <LayerTitle name="cost">{t("trend.costNote")}</LayerTitle>
    <MetricTrend name="cost" head={head} daily={cost.daily} open={open} selection={accepted("cost")} kind="money" marks={marks} series={roles}
      lines={[{ scale: "money", lines: [{ name: metric("rollingMedian"), told: true, values: cost.daily.map(point => point.rolling7), format: usd }] }]}
      info={<><Meanings of={[...roleNames.map((role, at) => ({ key: role, color: roleColors[at]!, name: t(`compare.role.${role}`) })), { key: "costMedian", name: metric("rollingMedian") }]} />
        <CostGaps unpriced={spent.unpriced} unrecorded={spent.unrecorded} />
        {(["first", "later"] as const).map(part => { const { perTask } = value.tokens[part];
        return <Figure key={part} label={`${metric(`${part}Tokens`)}${t("sep")}${t("trend.tokensPerTask")}`} value={perTask === null ? <Uncounted /> : format("tokens", perTask)} />; })}</>}>
      <Figure label={t("trend.tokensPerTask")} value={perTask(value.tokens.total.perTask, tokens => format("tokens", tokens))}
        open={value.accepted ? () => open(accepted("tokens")) : undefined} />
    </MetricTrend>
    <ModelCost {...opens} root={root} />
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
      lines={[hours("rollingAiMs", undefined, true, point => point.rolling7.aiMsPerTask.value),
        hours("rollingWait", "var(--color-turn)", week, point => point.rolling7.thisTaskWaitMsPerTask.value)]}>
      <Figure label={metric("thisTaskWaitAverage")} value={perTask(value.time.thisTaskWaitMs.perTask, duration)} />
    </MetricTrend>
    <LayerTitle name="questions" />
    <MetricTrend name="questions" head={head} daily={rework.daily} open={open} selection={{ source: "questions" }} kind="questions"
      series={([["answered", colors.good, of => of.normal + of.corrected.questions], ["replaced", colors.change, of => of.replaced.questions],
        ["withdrawn", colors.stopped, of => of.withdrawn], ["open", colors.choice, of => of.open]] satisfies [string, string, (of: typeof questions | typeof rework.daily[number]["questions"]) => number][])
        .map(([facet, color, count]): ChartSeries => ({ name: metric(facet), color, total: count(questions), values: rework.daily.map(point => count(point.questions)), selection: { source: "questions", facet } }))}
      lines={[{ scale: "percent", top: 1, lines: [
        { name: `${metric("matched")}${t("sep")}${metric("rolling7")}`, told: week, values: rework.daily.map(point => point.rolling7.identified.value), format: share },
        { name: `${metric("all")}${t("sep")}${metric("rolling7")}`, color: "var(--color-done)", told: week, values: rework.daily.map(point => point.rolling7.all.value), format: share },
      ] }]}
      info={<>
        {meanings(["replaced", colors.change], ["withdrawn", colors.stopped], ["corrected"], ["matched"], ["unidentified"], ["rolling7"])}
        <p>{t("overview.noFirstViewed")}</p>
        {(["direct", "relayed", "unknownSource", "accept", "choose"] as const).map(key =>
          <Figure key={key} label={t(`overview.questionCorrection.${key}`)} value={format("questions", questions.corrected[key])} />)}
        <Figure label={metric("quickResponseMedian")} value={questions.response.within30MinutesMedianMs === null ? <Uncounted kind="questions" />
          : <>{duration(questions.response.within30MinutesMedianMs)}<Aside>{format("questions", questions.response.within30Minutes)}</Aside></>} />
      </>}>
      <Figure label={metric("corrected")} value={format("questions", questions.corrected.questions)}
        open={questions.corrected.questions ? () => open({ source: "questions", facet: "corrected" }) : undefined} />
      <Figure label={metric("matched")} value={<Rate part={recommendations.identified.numerator} whole={recommendations.identified.denominator} kind="questions" />}
        open={recommendations.identified.numerator ? () => open({ source: "recommendations", facet: "matched" }) : undefined} />
      <Figure label={metric("all")} value={<Rate part={recommendations.all.numerator} whole={recommendations.all.denominator} kind="questions" />}
        open={recommendations.all.denominator ? () => open({ source: "recommendations", facet: "all" }) : undefined} />
      <Figure label={metric("unidentified")} value={format("questions", recommendations.unidentified)}
        open={recommendations.unidentified ? () => open({ source: "recommendations", facet: "unidentified" }) : undefined} />
      <Figure label={metric("responseMedian")} value={questions.response.medianMs === null ? <Uncounted kind="questions" /> : duration(questions.response.medianMs)} />
    </MetricTrend>
    <WaitingAndActivity {...opens} root={root} />
    <Launches {...opens} root={root} />
    <div className="mt-6">
      <AnalysisDisclosure name="waitingHistory" {...opens} />
      <AnalysisDisclosure name="taskHistory" {...opens} />
      <AnalysisDisclosure name="sendBacks" {...opens} />
      <AnalysisDisclosure name="revisions" {...opens} />
      <AnalysisDisclosure name="turns" {...opens} />
      <AnalysisDisclosure name="breakdown" {...opens} />
    </div>
  </>;
});

const amountOf = ({ numerator, denominator }: ReworkTasksView["sendBacks"]["multipleAiShare"], amount: (value: number) => string) =>
  <Rate part={numerator} whole={denominator} of={`${amount(numerator)}/${amount(denominator)}`} />;

/** The four numbers the tab opens with, each with the seven days it ends on beside the seven before. */
function LeadFigures({ core, cost, open }: Pick<Props, "core" | "cost" | "open">) {
  const { t } = useTranslation("analysis");
  const value = core.counts.value, spent = cost.counts.value, { period, today } = core.head;
  const metric = (name: string) => t(`overview.metric.${name}`);
  const isWeek = daysBetween(period.from, period.to) === 7;
  const week = core.daily.at(-1)?.rolling7;
  /** A moving value ends on its day, so the last day's is that of the seven days to it: said unless they are the days shown. */
  const weeks = (now: ReactNode, before: ReactNode, gap: string | null) => {
    const told = gap && <>{" "}<span className="whitespace-nowrap">{gap}</span></>;
    return <div className="text-soft">
      {!isWeek && <div>{period.to === today ? t("trend.last7") : t("trend.until7", { day: dayLabel(period.to) })} {now}{told}</div>}
      <div>{previousName(7)} {before}{isWeek && told}</div>
    </div>;
  };
  const shares = (name: "withoutCorrection" | "withoutChoiceOrCorrection") => {
    const now = week?.[name], before = core.weekBefore[name];
    const written = (rate: typeof before) => rate.denominator ? `${share(rate.value)} ${partOf(rate.numerator, rate.denominator)}` : `— ${format("tasks", 0)}`;
    return now && weeks(written(now), written(before), shareDelta(now.value, before.value));
  };
  const compared = (kind: "money" | "hours", now: number | null | undefined, before: number | null) => {
    const words = (value: number | null) => value === null ? "—" : kind === "hours" ? duration(value) : usd(value);
    return now !== undefined && weeks(words(now), words(before), now === null || before === null ? null : delta(kind, now, before));
  };
  const choose = (facet?: string) => () => open({ source: "acceptance", facet });
  const named = (key: string, name = metric(key)) => <Explained name={name}><p>{t(`overview.meaning.${key}`)}</p></Explained>;
  return <Leads>
    <Lead name={named("withoutCorrection")} compare={shares("withoutCorrection")}
      value={<Value kind="percent" value={value.withoutCorrectionRate.value} big onOpen={value.withoutCorrectionRate.numerator ? choose("withoutCorrection") : undefined} />}
      note={partOf(value.withoutCorrectionRate.numerator, value.accepted)} />
    <Lead name={named("withoutChoiceOrCorrection")} compare={shares("withoutChoiceOrCorrection")}
      value={<Value kind="percent" value={value.withoutChoiceOrCorrectionRate.value} big onOpen={value.withoutChoiceOrCorrectionRate.numerator ? choose("withoutChoiceOrCorrection") : undefined} />}
      note={partOf(value.withoutChoiceOrCorrectionRate.numerator, value.accepted)} />
    <Lead name={named("costMedian", t("trend.costMedian"))} compare={compared("money", cost.daily.at(-1)?.rolling7, cost.weekBefore)}
      value={<Value kind="money" value={spent.median} big onOpen={choose("cost")} />} note={format("tasks", spent.accepted - spent.unpriced)} />
    <Lead name={named("aiMsAverage")} compare={compared("hours", week?.aiMsPerTask.value, core.weekBefore.aiMsPerTask.value)}
      value={<Value kind="hours" value={value.time.aiMs.perTask} big onOpen={choose("aiMs")} />} note={format("tasks", value.accepted)} />
  </Leads>;
}

/** A part read as it is scrolled to, by itself and for the days chosen now. */
type LaterPart = Opens & { root: HTMLElement | null };

/** What every Run cost by its model: the days' total, and each week's shares. */
function ModelCost({ openList, root }: LaterPart) {
  const { project, span } = useChosenPlace();
  const read = useUsageCost(project, span, root);
  return <div ref={read.ref}><ReadPart reads={[read.usage]} skeleton={<SectionSkeleton shape="analysisRow" />}>{([view]) => <ModelCostRow view={view as CostUsageView} openList={openList} />}</ReadPart></div>;
}

function ModelCostRow({ view, openList }: { view: CostUsageView; openList: AnalysisDetailProps["openList"] }) {
  const { t } = useTranslation("analysis");
  const colours = modelColors(view.models), rest = view.models.filter(({ model }) => !colours.has(model));
  const items = [...view.models.flatMap(({ model, total, weeks }) => { const color = colours.get(model); return color ? [{ name: model, total, weeks, color }] : []; }), ...rest.length ? [{ name: t("details.others"), color: OTHERS_COLOR,
    total: rest.reduce((sum, model) => sum + model.total, 0), weeks: view.weeks.map((_, week) => rest.reduce((sum, model) => sum + model.weeks[week]!, 0)) }] : []];
  if (!items.length) return <Row left={<BlockTitle name="modelCost" />}><p className="text-sm text-muted">{t("empty.period")}</p></Row>;
  return <Row left={<>
    <BlockTitle name="modelCost" info={<CostGaps unpriced={view.unpriced} unrecorded={view.unrecorded} />} />
    <Figure label={t("compare.total")} value={usd(view.total)} open={view.total ? () => openList({ set: "used", value: "cost", group: null, member: null }) : undefined} />
    {view.weeks.length > 1 && <Parts items={items.map(item => ({ color: item.color, name: item.name, value: usd(item.total), share: shareOf(item.total, view.total),
      }))} />}
    <LinkButton onClick={() => showFace({ tab: "model" })}>{t("trend.compareModels")}</LinkButton>
  </>}>
    {/* One week's shares are read as lengths from one line; weeks side by side as stacks. */}
    {view.weeks.length === 1 && <BarList items={items.map(item => ({ key: item.name, label: item.name, value: item.total, color: item.color,
      text: <>{usd(item.total)}<small className="ms-1.5 min-w-[4ch] text-xs font-normal text-soft">{shareOf(item.total, view.total)}</small></> }))} />}
    {/* A long period is answered with its last weeks only, while the total beside them is the whole period's: half a cent apart is rounding. */}
    {view.weeks.length > 1 && view.total - view.models.reduce((sum, { weeks }) => sum + weeks.reduce((all, cost) => all + cost, 0), 0) > 0.005 && <p className="mb-1 text-xs text-soft">{t("trend.shownWeeks", { count: view.weeks.length })}</p>}
    {view.weeks.length > 1 && <div className="grid auto-cols-[minmax(0,1fr)] grid-flow-col gap-x-2 narrow:gap-x-1">
      {view.weeks.map((week, at) => {
        const total = items.reduce((sum, item) => sum + item.weeks[at]!, 0);
        const words = [`${spanLabel(week.from, week.to)}  ${usd(total)}`, ...items.filter(item => item.weeks[at]! > 0)
          .map(item => `${item.name}  ${usd(item.weeks[at]!)}  ${shareOf(item.weeks[at]!, total)}`),
        ...rest.filter(({ weeks }) => weeks[at]! / total >= 0.01).sort((a, b) => b.weeks[at]! - a.weeks[at]!).map(({ model, weeks }) => `– ${model}  ${usd(weeks[at]!)}`)].join("\n");
        return <button key={week.from} {...tipOpens(words, t("window.list"), () => openList({ set: "used", value: "cost", group: null, member: null, days: { from: week.from, to: week.to } }))}
          className="min-w-0 cursor-pointer rounded-mark text-center text-xs">
          <b className="block truncate font-semibold">{usd(total)}</b>
          <span className="my-1 flex h-44 flex-col-reverse gap-0.5 overflow-hidden rounded-t-mark narrow:h-36">
            {total > 0 && items.map(item => item.weeks[at]! > 0 && <i key={item.name} style={{ flex: `${item.weeks[at]!} 1 0px` }}
              className={`flex min-h-0 items-center justify-center overflow-hidden not-italic ${item.color}`}>
              {item.weeks[at]! / total >= 0.09 && <span className="rounded-mark bg-surface px-1 text-ink">{shareOf(item.weeks[at]!, total)}</span>}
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
function WaitingAndActivity({ openList, root }: LaterPart) {
  const { t } = useTranslation("analysis");
  const { project, span } = useChosenPlace();
  const read = useWaiting(project, span, root);
  return <div ref={read.ref}><ReadPart reads={[read.waiting]} skeleton={<><SectionSkeleton shape="analysisRow" /><SectionSkeleton shape="analysisRow" /></>}>{([data]) => {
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
        <Grass from={grass.from} counts={grass.finished} firstDay={head.firstDay} today={head.today} span={head.period}
          open={day => openList({ set: "finished", value: null, group: null, member: null, days: { from: day, to: day } })} />
      </Row>
    </>;
  }}</ReadPart></div>;
}

/** How many Runs were launched each day, and their tokens. */
function Launches({ open, openList, root }: LaterPart) {
  const { project, span } = useChosenPlace();
  const read = useOperations(project, span, root);
  return <div ref={read.ref}><ReadPart reads={[read.operations]} skeleton={<SectionSkeleton shape="analysisRow" />}>{([view]) =>
    <LaunchChart operations={view as UsageOperationsView} open={open} openList={openList} />}</ReadPart></div>;
}
