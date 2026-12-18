import { useState } from "react";
import { useTranslation } from "react-i18next";
import { analysisWaitAges, analysisWaitKinds, analysisRecordStart, analysisTimeMs, analysisUserWaitMs, perAcceptedTask } from "@alpacawork/contract/analysis";
import { RegionSkeleton } from "@/components/ui/skeleton";
import type { Bucket, TasksView } from "./contract";
import { useTasksView } from "./data";
import { DetailBinControl, DetailTrend, type AnalysisDetailProps, type DetailSeries } from "./DetailFigures";
import { daysBetween, decimalText, format, inUnit } from "./format";
import { Compare, ReadPart, useReadSet } from "./parts";
import { Figure } from "./OverviewParts";
import type { ListPlace, ListSet, ListValue } from "./place";

type ListCondition = Omit<ListPlace, "days">;

const waitColors = { review: "bg-turn", answer: "bg-answered" } as const;
const ageColors = { under1Day: "bg-wait-age-1", from1To3Days: "bg-wait-age-2", from3To7Days: "bg-wait-age-3", atLeast7Days: "bg-wait-age-4" } as const;

const listCondition = (set: ListSet, value: ListValue | null): ListCondition => ({ set, value, group: null, member: null });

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
  const submitsPer = perAcceptedTask(accepted.submits, now.accepted);
  const questionsPer = perAcceptedTask(accepted.questions, now.accepted);
  const countUnit = (kind: "times" | "questions") => t("unit.countWords") === "no" ? ""
    : t(kind === "times" ? "unit.times_other" : "unit.questions_other", { count: 2 });
  const perTask = (value: number | null, kind: "times" | "questions") => value === null ? "—" : inUnit(decimalText(value, 2), countUnit(kind));
  const open = (set: ListSet, value: ListValue | null) => () => openList(listCondition(set, value));
  const finishedSeries: DetailSeries[] = [
    { label: t("outcome.passed"), color: "bg-done", total: now.passed,
      values: points.map(point => point.counts.passed), list: listCondition("passed", "lead") },
    { label: t("outcome.reworked"), color: "bg-reworked", total: now.reworked,
      values: points.map(point => point.counts.reworked), list: listCondition("reworked", "lead") },
    { label: t("outcome.stopped"), color: "bg-stopped-part", total: now.stopped,
      values: points.map(point => point.counts.stopped), list: listCondition("stopped", null) },
  ];
  return <div className="space-y-5">
    <div>
      <Figure label={t("tasks.finished")} value={format("tasks", now.finished)}
        open={now.finished ? open("finished", null) : undefined} />
      <Compare kind="tasks" value={now.finished} previous={before?.finished ?? null} length={length} />
      {ever && <p className="text-xs text-soft">{t("lead.ever", { value: format("tasks", ever.counts.finished) })}</p>}
    </div>
    <DetailTrend title={t("details.finishedTrend")} head={head} bucket={dataBucket} bins={points}
      series={finishedSeries} kind="tasks" openList={openList} />
    <section className="space-y-2">
      <h4 className="font-medium">{t("details.timeTitle")}</h4>
      <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
        <div>
          <Figure label={t("time.total")} value={format("hours", totalTime)}
            open={now.accepted ? open("accepted", "lead") : undefined} />
          <Compare kind="hours" value={totalTime}
            previous={acceptedBefore ? analysisTimeMs(acceptedBefore.time) : null} length={length} />
        </div>
        <div>
          <Figure label={t("line.median")} value={accepted.leadMedianMs === null ? "—" : format("hours", accepted.leadMedianMs)}
            open={now.accepted && accepted.leadMedianMs !== null ? open("accepted", "lead") : undefined} />
          {accepted.leadMedianMs !== null && <Compare kind="hours" value={accepted.leadMedianMs}
            previous={acceptedBefore?.leadMedianMs ?? null} length={length} />}
          {ever && ever.accepted.leadMedianMs !== null &&
            <p className="text-xs text-soft">{t("lead.ever", { value: format("hours", ever.accepted.leadMedianMs) })}</p>}
        </div>
      </div>
      <div className="grid gap-x-4 gap-y-1 sm:grid-cols-3">
        <div>
          <Figure label={t("time.you")} value={format("hours", userWait)}
            open={userWait ? open("accepted", "you") : undefined} />
          <p className="text-xs text-soft">
            {t("time.review")} {format("hours", time.review)}{t("sep")}{t("time.answer")} {format("hours", time.answer)}
          </p>
        </div>
        <Figure label={t("time.ai")} value={format("hours", time.ai)}
          open={time.ai ? open("accepted", "ai") : undefined} />
        <Figure label={t("time.other")} value={format("hours", time.other)}
          open={time.other ? open("accepted", "other") : undefined} />
      </div>
    </section>
    <section className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
      <div>
        <Figure label={t("until.submits")} value={format("times", accepted.submits)}
          open={now.accepted ? open("accepted", "submits") : undefined} />
        <Compare kind="times" value={accepted.submits} previous={acceptedBefore?.submits ?? null} length={length} />
      </div>
      <Figure label={t("details.reviewsPerAccepted")} value={perTask(submitsPer, "times")}
        open={now.accepted ? open("accepted", "submits") : undefined} />
      <div>
        <Figure label={t("until.questions")} value={format("questions", accepted.questions)}
          open={accepted.questions ? open("accepted", "questions") : undefined} />
        <Compare kind="questions" value={accepted.questions} previous={acceptedBefore?.questions ?? null} length={length} />
      </div>
      <Figure label={t("details.questionsPerAccepted")} value={perTask(questionsPer, "questions")}
        open={accepted.questions ? open("accepted", "questions") : undefined} />
    </section>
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
            series={waitSeries} kind="tasks" openList={openList} />
          <DetailTrend title={t("waitAges.title")} head={head} bucket={dataBucket} bins={points}
            series={ageSeries} kind="tasks" openList={openList} />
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
    <DetailBinControl bucket={bucket} onChange={setBucket} />
    <ReadPart set={set} skeleton={<RegionSkeleton shape="analysisSection" />}>
      {([data]) => {
        const view = data as TasksView;
        const head = view.head, points = view.series?.points ?? [];
        if (head.firstDay === null || !points.length) return <p className="text-sm text-muted">{t("overview.empty")}</p>;
        const dataBucket = view.series?.bucket ?? bucket;
        const series: DetailSeries[] = [{
          label: t("details.prCount"), color: "bg-muted", total: view.accepted.value.deliverablePrs,
          values: points.map(point => point.accepted.deliverablePrs),
          list: listCondition("accepted", "deliverablePrs"),
        }];
        return <>
          <DetailTrend title={t("until.deliverablePrs")} head={head} bucket={dataBucket} bins={points}
            series={series} kind="prs" openList={openList} />
          <p className="text-xs text-soft">{t("details.prTasksNote")}</p>
        </>;
      }}
    </ReadPart>
  </div>;
}
