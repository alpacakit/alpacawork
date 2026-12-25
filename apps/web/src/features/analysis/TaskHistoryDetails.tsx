import { useState } from "react";
import { useTranslation } from "react-i18next";
import { analysisJudgmentValues, analysisWaitAges, analysisWaitKinds, analysisRecordStart, analysisTimeMs, analysisUserWaitMs, perAcceptedTask } from "@alpacawork/contract/analysis";
import { RegionSkeleton } from "@/components/ui/skeleton";
import type { Bucket, TasksView } from "./contract";
import { useTasksView } from "./data";
import { DetailBinControl, DetailTrend, type AnalysisDetailProps, type DetailSeries } from "./DetailFigures";
import { daysBetween, decimalText, delta, duration, format, inUnit, percent, previousName, share, shareDelta } from "./format";
import { Compare, ReadPart, gapTone, useReadSet } from "./parts";
import { Figure, InfoCard } from "./OverviewParts";
import type { ListPlace, ListSet, ListValue } from "./place";

type ListCondition = Omit<ListPlace, "days">;

const waitColors = { review: "bg-turn", answer: "bg-answered" } as const;
const judgmentColors = { answers: "bg-answered", accepts: "bg-done", sendBacks: "bg-reworked", stops: "bg-stopped-part" } as const;
const ageColors = { under1Day: "bg-wait-age-1", from1To3Days: "bg-wait-age-2", from3To7Days: "bg-wait-age-3", atLeast7Days: "bg-wait-age-4" } as const;

const listCondition = (set: ListSet, value: ListValue | null): ListCondition => ({ set, value, group: null, member: null });
const fraction = (part: number, total: number, display: (value: number) => string) => total === 0 ? "—"
  : `${percent(part / total)} · ${display(part)} / ${display(total)}`;

/**
 * Details of the tasks accepted or stopped in the selected span: the finished total with the whole-record comparison,
 * the time until acceptance and its parts, and the submissions and questions of accepted tasks. The days are grouped
 * by day, week or month, and every number opens its tasks in the list for the same span.
 */
export function TaskHistoryDetails({ project, span, openList }: AnalysisDetailProps) {
  const [bucket, setBucket] = useState<Bucket>("day");
  const query = useTasksView(project, span, bucket, null);
  const set = useReadSet("task-history", [query]);
  return <div className="space-y-4 pb-5" data-analysis-detail="task-history">
    <DetailBinControl bucket={bucket} onChange={setBucket} />
    <ReadPart set={set} skeleton={<RegionSkeleton shape="analysisSection" />}>
      {([data]) => <TaskHistory view={data as TasksView} bucket={bucket} openList={openList} />}
    </ReadPart>
  </div>;
}

function TaskHistory({ view, bucket, openList }: { view: TasksView; bucket: Bucket; openList: AnalysisDetailProps["openList"] }) {
  const { t } = useTranslation("analysis");
  const head = view.head;
  const points = view.series?.points ?? [];
  if (head.firstDay === null || !points.length) return <p className="text-sm text-muted">{t("overview.empty")}</p>;
  const dataBucket = view.series?.bucket ?? bucket;
  const days = head.period;
  const length = daysBetween(days.from, days.to);
  const now = view.counts.value, before = view.counts.previous;
  const accepted = view.accepted.value, acceptedBefore = view.accepted.previous;
  const ever = analysisRecordStart(head) === days.from && head.today === days.to ? null : view.ever;
  const time = accepted.time;
  const userWait = analysisUserWaitMs(time);
  const totalTime = analysisTimeMs(time);
  const base = points.map(point => point.counts.accepted);
  const countUnit = (kind: "times" | "questions") => t("unit.countWords") === "no" ? ""
    : t(kind === "times" ? "unit.times_other" : "unit.questions_other", { count: 2 });
  const perTask = (value: number | null, kind: "times" | "questions") => value === null ? "—" : inUnit(decimalText(value, 2), countUnit(kind));
  const open = (set: ListSet, value: ListValue | null, period = head.period) => () => openList({ ...listCondition(set, value), days: period });
  const passedGap = before ? delta("tasks", now.passed, before.passed) : null;
  const shareGap = before ? shareDelta(now.share, before.share) : null;
  const finishedSeries: DetailSeries[] = [
    { label: t("outcome.passed"), color: "bg-done", total: now.passed,
      values: points.map(point => point.counts.passed), list: listCondition("passed", "lead") },
    { label: t("outcome.reworked"), color: "bg-reworked", total: now.reworked,
      values: points.map(point => point.counts.reworked), list: listCondition("reworked", "lead") },
    { label: t("outcome.stopped"), color: "bg-stopped-part", total: now.stopped,
      values: points.map(point => point.counts.stopped), list: listCondition("stopped", null) },
  ];
  const judgmentSeries = analysisJudgmentValues.map(key => ({
    label: t(`judgments.${key}`), color: judgmentColors[key], total: view.judgments.value[key],
    values: points.map(point => point.judgments[key]), list: listCondition("judged", key),
  }));
  const timeSeries: DetailSeries[] = [
    { label: t("time.you"), color: "bg-turn", total: userWait, values: points.map(point => analysisUserWaitMs(point.accepted.time)),
      list: listCondition("accepted", "you") },
    { label: t("time.ai"), color: "bg-working", total: time.ai, values: points.map(point => point.accepted.time.ai),
      list: listCondition("accepted", "ai") },
    { label: t("time.other"), color: "bg-rest", total: time.other, values: points.map(point => point.accepted.time.other),
      list: listCondition("accepted", "other") },
  ];
  const chart = { head, bucket: dataBucket, bins: points, openList };
  const record = { from: analysisRecordStart(head), to: head.today };
  return <div className="space-y-5">
    <div>
      <Figure label={t("tasks.passed")} value={`${format("tasks", now.passed)} · ${share(now.share)}`}
        open={now.passed ? open("passed", "lead") : undefined} />
      {before && <div className="flex flex-wrap gap-x-2 text-xs text-soft">
        <span className="whitespace-nowrap">{previousName(length)} {format("tasks", before.passed)}{before.share !== null && `${t("sep")}${share(before.share)}`}</span>
        <b className="font-normal whitespace-nowrap text-muted">{passedGap}
          {shareGap !== null && <>{t("sep")}<span className={gapTone(now.share!, before.share!, "up")}>{shareGap}</span></>}</b>
      </div>}
      {ever && <Figure label={t("period.all")}
        value={`${format("tasks", ever.counts.passed)}${ever.counts.share !== null ? `${t("sep")}${share(ever.counts.share)}` : ""}`}
        open={ever.counts.passed ? open("passed", "lead", record) : undefined} />}
      <Figure label={t("tasks.finished")} value={format("tasks", now.finished)}
        open={now.finished ? open("finished", null) : undefined} />
      <Compare kind="tasks" value={now.finished} previous={before?.finished ?? null} length={length} />
      {ever && <Figure label={t("period.all")} value={format("tasks", ever.counts.finished)}
        open={ever.counts.finished ? open("finished", null, record) : undefined} />}
    </div>
    <DetailTrend {...chart} title={t("details.finishedTrend")} series={finishedSeries} kind="tasks"
      list={listCondition("finished", null)}
      lines={[{ name: t("details.correctionFreeRate"), top: 1, base, summary: now.share === null ? "—" : format("percent", now.share),
        values: points.map(point => perAcceptedTask(point.counts.passed, point.counts.accepted)), format: value => format("percent", value) }]} />
    <DetailTrend {...chart} title={t("judgments.title")} series={judgmentSeries} kind="times" list={listCondition("judged", null)} />
    <section className="space-y-2">
      <h4 className="font-medium">{t("details.timeTitle")}</h4>
      <Figure label={t("tasks.accepted")} value={format("tasks", now.accepted)}
        open={now.accepted ? open("accepted", null) : undefined} />
      <Figure label={t("time.total")} value={format("hours", totalTime)}
        open={now.accepted ? open("accepted", "lead") : undefined} />
      <Compare kind="hours" value={totalTime} previous={acceptedBefore ? analysisTimeMs(acceptedBefore.time) : null} length={length} />
      <DetailTrend {...chart} title={t("details.timeBreakdown")} series={timeSeries} kind="hours" list={listCondition("accepted", "lead")}
        lines={[{ name: t("details.leadMedian"), base, values: points.map(point => point.accepted.leadMedianMs),
          summary: accepted.leadMedianMs === null ? "—" : format("hours", accepted.leadMedianMs), format: value => format("hours", value) }]} />
      <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
        <Figure label={t("time.review")} value={format("hours", time.review)} />
        <Figure label={t("time.answer")} value={format("hours", time.answer)} />
      </div>
      <Figure label={t("details.laterRoundTime")} value={fraction(accepted.rounds.later.ms, totalTime, duration)} />
      <Figure label={t("details.leadMedian")} value={accepted.leadMedianMs === null ? "—" : format("hours", accepted.leadMedianMs)}
        open={accepted.leadMedianMs === null ? undefined : open("accepted", "lead")} />
      {accepted.leadMedianMs !== null && <Compare kind="hours" value={accepted.leadMedianMs}
        previous={acceptedBefore?.leadMedianMs ?? null} length={length} />}
      {ever && ever.accepted.leadMedianMs !== null && <Figure label={t("details.allTimeMedian")}
        value={format("hours", ever.accepted.leadMedianMs)} open={open("accepted", "lead", record)} />}
    </section>
    {(["submits", "questions"] as const).map(key => {
      const kind = key === "submits" ? "times" : "questions";
      const perLabel = key === "submits" ? "details.reviewsPerAccepted" : "details.questionsPerAccepted";
      return <section key={key}>
        <DetailTrend {...chart} title={t(`until.${key}`)} kind={kind}
          series={[{ label: t("details.total"), color: "bg-turn", total: accepted[key],
            values: points.map(point => point.accepted[key]), list: listCondition("accepted", key) }]}
          lines={[{ name: t(perLabel), base, values: points.map(point => perAcceptedTask(point.accepted[key], point.counts.accepted)),
            summary: perTask(perAcceptedTask(accepted[key], now.accepted), kind), format: value => perTask(value, kind) }]} />
        <Compare kind={kind} value={accepted[key]} previous={acceptedBefore?.[key] ?? null} length={length} />
        {key === "questions" && <>
          <Figure label={t("details.answerMethod")} value={fraction(accepted.answerItems.choice, accepted.answerItems.total, value => format("plain", value))} />
          <Figure label={t("details.passedWithoutQuestions")} value={fraction(accepted.passedNoQuestions, accepted.noQuestions, value => format("tasks", value))} />
        </>}
      </section>;
    })}
  </div>;
}

/**
 * History of what waited for the user through the selected span: waiting for review or an answer, and how long the
 * waiting tasks had waited, at the end of each day, week or month. The current snapshot stays in the waiting block
 * above; each bar opens the waiting tasks for its bucket.
 */
export function WaitingHistoryDetails({ project, span, openList }: AnalysisDetailProps) {
  const { t } = useTranslation("analysis");
  const [bucket, setBucket] = useState<Bucket>("day");
  const query = useTasksView(project, span, bucket, null);
  const set = useReadSet("waiting-history", [query]);
  return <div className="space-y-4 pb-5" data-analysis-detail="waiting-history">
    <DetailBinControl bucket={bucket} onChange={setBucket} />
    <ReadPart set={set} skeleton={<RegionSkeleton shape="analysisSection" />}>
      {([data]) => {
        const view = data as TasksView;
        const head = view.head, points = view.series?.points ?? [];
        if (head.firstDay === null || !points.length) return <p className="text-sm text-muted">{t("overview.empty")}</p>;
        const dataBucket = view.series?.bucket ?? bucket;
        const waitSeries: DetailSeries[] = analysisWaitKinds.map(kind => ({
          label: t(`waiting.${kind}`), color: waitColors[kind],
          values: points.map(point => point.waitingForUser[kind]),
          list: listCondition("waitingForUser", kind),
        }));
        const ageSeries: DetailSeries[] = analysisWaitAges.map(age => ({
          label: t(`waitAges.${age}`), color: ageColors[age],
          values: points.map(point => point.waitAges[age]),
          list: listCondition("waitingForUser", age),
        }));
        return <>
          <DetailTrend title={t("waitingForUser.title")} head={head} bucket={dataBucket} bins={points}
            series={waitSeries} kind="tasks" openList={openList} list={listCondition("waitingForUser", null)} />
          <DetailTrend title={t("waitAges.title")} head={head} bucket={dataBucket} bins={points}
            series={ageSeries} kind="tasks" openList={openList} proportional />
        </>;
      }}
    </ReadPart>
  </div>;
}

/**
 * Deliverable PRs of the selected span: the PR count and its tasks, with the count and trend by day, week or month.
 * The list behind the count holds tasks with deliverable PRs; its rows show each task's PR count.
 */
export function PullRequestDetails({ project, span, openList }: AnalysisDetailProps) {
  const { t } = useTranslation("analysis");
  const [bucket, setBucket] = useState<Bucket>("day");
  const query = useTasksView(project, span, bucket, null);
  const set = useReadSet("pr-history", [query]);
  return <div className="space-y-2 pb-5" data-analysis-detail="pr-history">
    <div className="flex items-center gap-1.5"><DetailBinControl bucket={bucket} onChange={setBucket} />
      <InfoCard name={t("until.deliverablePrs")}><p>{t("details.prTasksNote")}</p></InfoCard></div>
    <ReadPart set={set} skeleton={<RegionSkeleton shape="analysisSection" />}>
      {([data]) => {
        const view = data as TasksView;
        const head = view.head, points = view.series?.points ?? [];
        if (head.firstDay === null || !points.length) return <p className="text-sm text-muted">{t("overview.empty")}</p>;
        const dataBucket = view.series?.bucket ?? bucket;
        const whole = { from: analysisRecordStart(head), to: head.today };
        const ever = head.period.from === whole.from && head.period.to === whole.to ? null : view.ever?.accepted.deliverablePrs ?? null;
        const series: DetailSeries[] = [{
          label: t("details.prCount"), color: "bg-muted", total: view.accepted.value.deliverablePrs,
          values: points.map(point => point.accepted.deliverablePrs),
          list: listCondition("accepted", "deliverablePrs"),
        }];
        return <>
          <DetailTrend title={t("until.deliverablePrs")} head={head} bucket={dataBucket} bins={points}
            series={series} kind="prs" openList={openList} />
          <Compare kind="prs" value={view.accepted.value.deliverablePrs} previous={view.accepted.previous?.deliverablePrs ?? null}
            length={daysBetween(head.period.from, head.period.to)} />
          {ever !== null && <Figure label={t("details.allTimePrs")} value={format("prs", ever)}
            open={ever ? () => openList({ ...listCondition("accepted", "deliverablePrs"), days: whole }) : undefined} />}
        </>;
      }}
    </ReadPart>
  </div>;
}
