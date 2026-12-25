import { memo } from "react";
import { useTranslation } from "react-i18next";
import { AnalysisDisclosure } from "./AnalysisDisclosure";
import type { AnalysisDetailProps } from "./DetailFigures";
import type { ConditionChangesView, CoreTasksView } from "./contract";
import { useConditionChangeMarks } from "./condition-changes";
import { duration, format, shareDelta, percent } from "./format";
import { lineTop, Lead, Leads } from "./rows";
import { Compare, Value } from "./parts";
import { type ChartSeries, colors, Figure, LayerTitle, MetricTrend, type OpenMetric } from "./OverviewParts";
import { WorkBand } from "./WorkBand";

const amount = (kind: "hours" | "tokens", value: number | null) => value === null ? "—" : kind === "hours" ? duration(value) : format(kind, value);

export const CoreLayer = memo(function CoreLayer({ view, conditionChanges, conditionChangesFailed, current, open, details }: {
  view: CoreTasksView; conditionChanges?: ConditionChangesView; conditionChangesFailed: boolean; current: boolean; open: OpenMetric; details: AnalysisDetailProps;
}) {
  const { t } = useTranslation("analysis");
  const { counts: { value, previous }, daily, head } = view;
  const marks = useConditionChangeMarks({ data: conditionChanges, isError: conditionChangesFailed }, head, current);
  const metric = (name: string) => t(`overview.metric.${name}`);
  const rollingName = metric("rolling7");
  const selection = (facet?: string) => ({ source: "acceptance" as const, facet });
  const choose = (facet?: string) => () => open(selection(facet));
  const series = (name: string, color: string, total: number, read: (point: typeof daily[number]) => number,
    label?: string, facet = name): ChartSeries => ({ name: metric(name), color, total, values: daily.map(read), selection: selection(facet), label });
  const rateDays = (rate: number | null, before: number | null) => {
    const gap = shareDelta(rate, before);
    return gap === null ? null : <span className="text-xs text-soft">{t("overview.previousSpan")} {gap}</span>;
  };
  const accepted = format("tasks", value.accepted);
  const aiAverage = daily.map(point => point.rolling7.aiMsPerTask.value);
  const thisTaskWaitAverage = daily.map(point => point.rolling7.thisTaskWaitMsPerTask.value);
  const timeTop = lineTop([...aiAverage, ...thisTaskWaitAverage], () => true);
  return <>
    <WorkBand work={view.activeWork} />
    {head.firstDay === null && <p className="mb-5 text-soft">{t("face.empty")}</p>}
    <Leads>
      <Lead name={metric("withoutCorrection")} value={<Value kind="percent" value={value.withoutCorrectionRate.value} big
        onOpen={value.withoutCorrectionRate.numerator ? choose("withoutCorrection") : undefined} />}
        note={<Figure label={metric("accepted")} value={accepted} open={value.accepted ? choose() : undefined} />}
        compare={rateDays(value.withoutCorrectionRate.value, previous?.withoutCorrectionRate.value ?? null)} />
      <Lead name={metric("withoutChoiceOrCorrection")} value={<Value kind="percent" value={value.withoutChoiceOrCorrectionRate.value} big />}
        note={<Figure label={metric("withoutQuestionsOneSubmission")} value={format("tasks", value.withoutQuestionsOneSubmission)}
          open={value.withoutQuestionsOneSubmission ? choose("withoutQuestionsOneSubmission") : undefined} />}
        compare={rateDays(value.withoutChoiceOrCorrectionRate.value, previous?.withoutChoiceOrCorrectionRate.value ?? null)} />
      <Lead name={t("overview.row.tokens")} value={<Value kind="tokens" value={value.tokens.total.perTask} big onOpen={value.accepted ? choose("tokens") : undefined} />}
        compare={value.tokens.total.perTask === null ? null : <Compare kind="tokens" value={value.tokens.total.perTask}
          previous={previous?.tokens.total.perTask ?? null} length={daily.length} better="down" />} />
      <Lead name={metric("aiMsAverage")} value={<Value kind="hours" value={value.time.aiMs.perTask} big />}
        compare={value.time.aiMs.perTask === null ? null : <Compare kind="hours" value={value.time.aiMs.perTask}
          previous={previous?.time.aiMs.perTask ?? null} length={daily.length} />} />
    </Leads>
    <div className="mt-6"><LayerTitle name="core" /></div>
    <MetricTrend name="quality" head={head} daily={daily} open={open} selection={selection()}
      series={[
        series("withoutChoiceOrCorrection", colors.good, value.withoutChoiceOrCorrection, point => point.withoutChoiceOrCorrection),
        series("withChoiceWithoutCorrection", colors.choice, value.withChoiceWithoutCorrection, point => point.withChoiceWithoutCorrection),
        series("withCorrections", colors.change, value.corrected, point => point.corrected, undefined, "corrected"),
        series("sentBack", colors.stopped, value.sentBack, point => point.sentBack),
      ]}
      lines={[
        { name: `${metric("withoutCorrection")} · ${rollingName}`, values: daily.map(point => point.rolling7.withoutCorrection.value), top: 1, scale: "percent", format: percent },
        { name: `${metric("withoutChoiceOrCorrection")} · ${rollingName}`, values: daily.map(point => point.rolling7.withoutChoiceOrCorrection.value), top: 1, scale: "percent", color: "var(--color-done)", format: percent },
      ]}>
      <Figure label={metric("stopped")} value={format("tasks", value.stopped)} open={value.stopped ? choose("stopped") : undefined} />
    </MetricTrend>
    <MetricTrend name="tokens" head={head} daily={daily} open={open} selection={selection("tokens")} kind="tokens"
      series={[
        series("firstTokens", colors.first, value.tokens.first.total, point => point.tokens.first.perTask ?? 0, amount("tokens", value.tokens.first.perTask)),
        series("laterTokens", colors.later, value.tokens.later.total, point => point.tokens.later.perTask ?? 0, amount("tokens", value.tokens.later.perTask)),
      ]}
      lines={[{ name: rollingName, values: daily.map(point => point.rolling7.tokensPerTask.value), scale: "tokens" }]} />
    <MetricTrend name="time" head={head} daily={daily} open={open} selection={selection()} kind="hours" conditionChanges={marks}
      series={[
        { ...series("aiMs", colors.first, value.time.aiMs.total, point => point.time.aiMs.total), name: metric("aiMsTotal") },
        series("thisTaskWaitMs", colors.later, value.time.thisTaskWaitMs.total, point => point.time.thisTaskWaitMs.total),
      ]}
      headline={<Figure label={metric("thisTaskWaitAverage")} value={amount("hours", value.time.thisTaskWaitMs.perTask)} />}
      info={<>
        <Figure label={metric("awayWaitMs")} value={duration(value.time.awayWaitMs)} />
        <Figure label={metric("otherTasksWaitMs")} value={duration(value.time.otherTasksWaitMs)} />
      </>}
      lines={[
        { name: `${metric("aiMsAverage")} · ${rollingName}`, values: aiAverage, top: timeTop, scale: "hours", format: duration },
        { name: `${metric("thisTaskWaitAverage")} · ${rollingName}`, values: thisTaskWaitAverage, top: timeTop, scale: "hours", format: duration, color: "var(--color-answered)" },
      ]} />
    <AnalysisDisclosure name="taskHistory" {...details} />
  </>;
});
