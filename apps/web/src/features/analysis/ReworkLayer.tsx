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
  return <div className="grid gap-x-7 gap-y-3 sm:grid-cols-3">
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
  const extra = sendBacks.multiple;
  return <><LayerTitle name="rework" />
    <MetricTrend name="sendBacks" head={head} daily={daily} open={open} selection={{ source: "acceptance" }}
      headline={<Figure label={metric("sentBack")} value={`${sendBacks.all.tasks}/${sendBacks.accepted} · ${percent(sendBacks.accepted ? sendBacks.all.tasks / sendBacks.accepted : null)}`}
        open={sendBacks.all.tasks ? () => open({ source: "acceptance", facet: "sentBack" }) : undefined} />}
      series={[
        { name: metric("zero"), color: colors.good, total: sendBacks.accepted - sendBacks.all.tasks,
          values: daily.map(point => point.accepted - point.sentBackOnce - point.sentBackMultiple), selection: sendBack("zero") },
        { name: metric("one"), color: colors.choice, total: sendBacks.buckets.once.tasks,
          values: daily.map(point => point.sentBackOnce), selection: sendBack("one") },
        { name: metric("multiple"), color: colors.change, total: extra.tasks,
          values: daily.map(point => point.sentBackMultiple), selection: sendBack("multiple") },
      ]}>
      <Figure label={metric("extraTokens")} value={format("tokens", extra.tokens.total)} />
      <Figure label={metric("extraTime")} value={duration(extra.aiMs.total)} />
    </MetricTrend>
    <Row left={<BlockTitle name="decisions" />}>
      <DecisionFigures decisions={view.decisions.user} by="user" open={open} />
    </Row>
    <MetricTrend name="questions" head={head} daily={daily} open={open} selection={{ source: "questions" }} kind="questions"
      headline={<Figure label={metric("responseMedian")} value={questions.response.medianMs === null ? "—" :
        `${duration(questions.response.medianMs)} · ${format("questions", questions.response.count)}`} />}
      info={<p>{t("overview.noFirstViewed")}</p>}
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
        { name: metric("matched"), values: daily.map(point => point.rolling7.identified.value), top: 1, format: percent },
        { name: metric("all"), values: daily.map(point => point.rolling7.all.value), top: 1, format: percent, color: "var(--color-done)" },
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
