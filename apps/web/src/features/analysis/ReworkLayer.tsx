import { memo } from "react";
import { useTranslation } from "react-i18next";
import type { ReworkTasksView } from "./contract";
import { duration, format, percent } from "./format";
import { BlockTitle, colors, Figure, LayerTitle, MetricTrend, type OpenMetric } from "./OverviewParts";
import type { DrilldownSelection } from "./place";
import { Row } from "./rows";

export function DecisionFigures({ decisions, by, open }: {
  decisions: ReworkTasksView["decisions"]["user"]; by: "user" | "ai"; open: OpenMetric;
}) {
  const { t } = useTranslation("analysis");
  const source = { source: "decisions", decisionBy: by } as const;
  if (!decisions.taken.length) return <p className="text-sm text-muted">{t("overview.empty")}</p>;
  return <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-x-6 gap-y-3">
    <div>{decisions.taken.map(({ kind, count }) => <Figure key={kind} label={t(`overview.decision.${kind}`)} value={format("plain", count)}
      open={() => open({ ...source, decisionCode: kind })} />)}</div>
    <div>{decisions.causes.map(({ kind, count }) => <Figure key={kind} label={t(`cause.${kind}`)} value={format("plain", count)}
      open={() => open({ ...source, decisionCause: kind })} />)}</div>
    <div>{decisions.aspects.map(({ kind, count }) => <Figure key={kind} label={t(`aspect.${kind}`)} value={format("plain", count)}
      open={() => open({ ...source, decisionAspect: kind })} />)}</div>
  </div>;
}

export const ReworkLayer = memo(function ReworkLayer({ view, open }: { view: ReworkTasksView; open: OpenMetric }) {
  const { t } = useTranslation("analysis");
  const { head, daily, sendBacks, questions, recommendations } = view;
  const metric = (name: string) => t(`overview.metric.${name}`);
  const sendBack = (facet: string, tab: DrilldownSelection["tab"] = "tasks") => ({ source: "multipleSendBacks", facet, tab }) as const;
  const question = (facet: string) => ({ source: "questions", facet }) as const;
  const recommendation = (facet: string) => ({ source: "recommendations", facet }) as const;
  const costBuckets = ["one", "multiple"] as const;
  return <><LayerTitle name="rework" />
    <MetricTrend name="sendBacks" head={head} daily={daily} open={open} selection={{ source: "acceptance" }}
      headline={<Figure label={metric("sentBack")} value={`${sendBacks.all.tasks}/${sendBacks.accepted} · ${percent(sendBacks.accepted ? sendBacks.all.tasks / sendBacks.accepted : null)}`} />}
      info={<>
        <div>
          <h4 className="text-sm font-medium">{metric("submissionsWithoutSendBack")}</h4>
          {(["oneSubmission", "multipleSubmissions", "noSubmission"] as const).map(bucket => <Figure key={bucket}
            label={metric(bucket)} value={format("tasks", sendBacks.buckets[bucket].tasks)} />)}
        </div>
        <Figure label={metric("noResubmission")} value={format("tasks", sendBacks.buckets.noResubmission.tasks)} />
        <Figure label={metric("afterAcceptance")} value={format("times", sendBacks.afterAcceptance)} />
      </>}
      series={[
        { name: metric("zero"), color: colors.good, total: sendBacks.frequency.zero.tasks,
          values: daily.map(point => point.accepted - point.sentBackOnce - point.sentBackMultiple), selection: sendBack("zero") },
        { name: metric("one"), color: colors.choice, total: sendBacks.frequency.one.tasks,
          values: daily.map(point => point.sentBackOnce), selection: sendBack("one") },
        { name: metric("multiple"), color: colors.change, total: sendBacks.frequency.multiple.tasks,
          values: daily.map(point => point.sentBackMultiple), selection: sendBack("multiple") },
      ]}>
      {costBuckets.filter(facet => sendBacks.frequency[facet].tasks > 0).map(facet => {
        const { tokens, aiMs } = sendBacks.frequency[facet];
        return <div key={facet} className="mt-2 border-t border-line pt-2">
          <h4 className="text-sm font-medium">{metric(facet)}</h4>
          <Figure label={metric("extraTokens")} value={format("tokens", tokens.total)} />
          <Figure label={metric("perTaskAverage")} value={tokens.perTask === null ? "—" : format("tokens", tokens.perTask)} />
          <Figure label={metric("extraTime")} value={duration(aiMs.total)} />
          <Figure label={metric("perTaskAverage")} value={aiMs.perTask === null ? "—" : duration(aiMs.perTask)} />
          {facet === "multiple" && <>
            <Figure label={metric("multipleTokenShare")} value={costShare(sendBacks.multipleTokenShare, value => format("tokens", value))} />
            <Figure label={metric("multipleAiShare")} value={costShare(sendBacks.multipleAiShare, duration)} />
          </>}
        </div>;
      })}
    </MetricTrend>
    <Row left={<BlockTitle name="decisions" />}>
      <DecisionFigures decisions={view.decisions.user} by="user" open={open} />
    </Row>
    <MetricTrend name="questions" head={head} daily={daily} open={open} selection={{ source: "questions" }} kind="questions"
      headline={<Figure label={metric("responseMedian")} value={questions.response.medianMs === null ? "—" :
        `${duration(questions.response.medianMs)} · ${format("questions", questions.response.count)}`} />}
      info={<>
        <p>{t("overview.noFirstViewed")}</p>
        {(["direct", "relayed", "unknownSource", "accept", "choose"] as const).map(key => <Figure key={key}
          label={t(`overview.questionCorrection.${key}`)} value={format("questions", questions.corrected[key])} />)}
        <Figure label={metric("quickResponseMedian")} value={questions.response.within30MinutesMedianMs === null ? "—" :
          `${duration(questions.response.within30MinutesMedianMs)} · ${format("questions", questions.response.within30Minutes)}`} />
      </>}
      series={[
        { name: metric("answered"), color: colors.good, total: questions.normal + questions.corrected.questions,
          values: daily.map(point => point.questions.normal + point.questions.corrected.questions), selection: question("answered") },
        { name: metric("replaced"), color: colors.change, total: questions.replaced.questions,
          values: daily.map(point => point.questions.replaced.questions), selection: question("replaced") },
        { name: metric("withdrawn"), color: colors.stopped, total: questions.withdrawn,
          values: daily.map(point => point.questions.withdrawn), selection: question("withdrawn") },
        { name: metric("open"), color: colors.choice, total: questions.open,
          values: daily.map(point => point.questions.open), selection: question("open") },
      ]}
      lines={[
        { name: `${metric("matched")} · ${metric("rolling7")}`, values: daily.map(point => point.rolling7.identified.value), top: 1, scale: "percent", format: percent },
        { name: `${metric("all")} · ${metric("rolling7")}`, values: daily.map(point => point.rolling7.all.value), top: 1, scale: "percent", format: percent, color: "var(--color-done)" },
      ]}>
      <Figure label={metric("corrected")} value={format("questions", questions.corrected.questions)}
        open={questions.corrected.questions ? () => open(question("corrected")) : undefined} />
      <Figure label={metric("matched")} value={`${percent(recommendations.identified.value)} · ${recommendations.identified.numerator}/${recommendations.identified.denominator}`}
        open={recommendations.identified.numerator ? () => open(recommendation("matched")) : undefined} />
      <Figure label={metric("all")} value={`${percent(recommendations.all.value)} · ${recommendations.all.numerator}/${recommendations.all.denominator}`}
        open={recommendations.all.denominator ? () => open(recommendation("all")) : undefined} />
      <Figure label={metric("unidentified")} value={format("plain", recommendations.unidentified)}
        open={recommendations.unidentified ? () => open(recommendation("unidentified")) : undefined} />
    </MetricTrend>
  </>;
});

function costShare(ratio: ReworkTasksView["sendBacks"]["multipleAiShare"], amount: (value: number) => string) {
  return ratio.value === null ? "—" : `${percent(ratio.value)} · ${amount(ratio.numerator)} / ${amount(ratio.denominator)}`;
}
