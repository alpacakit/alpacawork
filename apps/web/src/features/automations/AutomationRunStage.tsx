import { Fragment, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Caret } from "@/components/ui/caret";
import { DisclosureBody } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { Tag } from "@/components/ui/tag";
import { TaskId } from "@/components/ui/task-id";
import { ApiError } from "@/data/client";
import { useWorkspaceInfo } from "@/data/queries";
import { formatLogTime } from "@/domain/time";
import { automationInDraft } from "@/features/coordinator/editor/draft";
import { openInboxAutomationRun } from "@/features/inbox/state";
import { MarkdownBody } from "@/features/reader/MarkdownBody";
import { COLUMN } from "@/features/reader/reading-column";
import { cn } from "@/lib/utils";
import { openTaskLink } from "@/state/bootstrap";
import { AutomationMark } from "./AutomationMark";
import { useMadeTaskState, useRunDetail, useRunStop, useShownAutomation, useTaskAutomationRuns } from "./data";
import { openAutomationInFace } from "./open";
import { presentRunDetail, type RunPresentation } from "./run-presentation";
import { askText, fieldWords } from "./RunParts";
import type { Automation, Facts, Operation, Run, RunDetail, Version } from "./shape";
import { operationText, outcomeWord, reasonText, runLine, statsDurationText, taskStateText, usd } from "./words";

const noop = () => {};

const STATUS_TONE: Record<Run["state"], string> = {
  done: "border-verdict-ok-line bg-verdict-ok-wash text-done",
  failed: "border-verdict-ng-line bg-verdict-ng-wash text-error",
  running: "border-line bg-question-wait text-ink",
  waiting: "border-line bg-question-wait text-ink",
  stopped: "text-muted",
  skipped: "text-muted",
};

function durationMsOf(run: Pick<Run, "at" | "lastAt" | "startedAt" | "endedAt" | "state">): number | null {
  const start = Date.parse(run.startedAt ?? run.at);
  const endText = run.endedAt ?? (run.state === "running" ? run.lastAt : null);
  if (!endText) return null;
  const end = Date.parse(endText);
  return Number.isFinite(start) && Number.isFinite(end) && end >= start ? end - start : null;
}

/**
 * Center-tab run stage: one automation run in the context of the task it ran on, in three steps (what arrived,
 * the condition decision, what ran) with the automation's own window one step away.
 */
export function AutomationRunStage({ taskId, automationId, runNumber }: {
  taskId: string;
  automationId: string;
  runNumber?: number;
}) {
  const { t, i18n } = useTranslation("automations");
  const { t: treeT } = useTranslation("tree");
  const automationsVersion = useWorkspaceInfo((info) => info.automationsVersion);
  const { automation, read } = useShownAutomation(automationId);
  const taskRuns = useTaskAutomationRuns(taskId);
  const ownRuns = useMemo(
    () => (taskRuns.data ?? []).filter((run) => run.automationId === automationId),
    [taskRuns.data, automationId],
  );
  const latestRun = useMemo(
    () => ownRuns.reduce<Run | undefined>((newest, run) => (!newest || run.number > newest.number ? run : newest), undefined),
    [ownRuns],
  );
  const resolvedRun = runNumber !== undefined ? ownRuns.find((run) => run.number === runNumber) : latestRun;
  const runsLoading = taskRuns.data === undefined && taskRuns.fetchStatus === "fetching";
  // Wait for taskRuns when it is actively fetching so a run already in ownRuns uses its real version without
  // double-fetching; once settled, fall back to the explicit runNumber (e.g. madeBy, OriginLine, or older runs).
  const detailTarget = useMemo(
    () => resolvedRun ?? (runNumber !== undefined && !runsLoading ? { number: runNumber, version: automationsVersion } : null),
    [resolvedRun, runNumber, runsLoading, automationsVersion],
  );
  const detail = useRunDetail(automationId, detailTarget);
  const stop = useRunStop();
  const projects = useWorkspaceInfo((info) => info.projects);
  const [reportOpen, setReportOpen] = useState(false);
  const [outputOpen, setOutputOpen] = useState(false);

  if (!automation && read.isPending) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-lit p-(--inbox-sp-4)">
        <RegionSkeleton shape="text" />
      </div>
    );
  }

  if (!automation) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-lit p-(--inbox-sp-4)">
        <ReadFailure what={t("window.failed", { id: automationId })} error={read.error} retry={() => read.refetch()} size="region" />
      </div>
    );
  }

  const full = detail.data;
  const presentation = full ? presentRunDetail(full, reasonText(t, full)) : null;
  const headerRun = full ?? resolvedRun;
  const version = automation.live ?? automation.latest;
  const scope = automation.project === null
    ? t("scope.global")
    : projects.find((project) => project.id === automation.project)?.title ?? automation.project;
  const durationMs = headerRun ? durationMsOf(headerRun) : null;
  const totalCost = full ? full.operations.reduce((sum, operation) => sum + (operation.usage?.costUsd ?? 0), 0) : 0;
  // Name the task the run actually happened on (from event fields), falling back to taskId only when ownRuns matched.
  const runTaskId = presentation ? presentation.eventTaskId : (resolvedRun ? taskId : null);
  const subItems = headerRun ? [
    runTaskId ? t("runTab.inTask", { task: runTaskId }) : null,
    formatLogTime(headerRun.at, i18n.language),
    durationMs !== null && durationMs > 0 ? t("runTab.totalTime", { time: statsDurationText(durationMs, t, treeT) }) : null,
    totalCost > 0 ? `$${usd(totalCost)}` : null,
  ].filter((item): item is string => !!item) : [];
  const openDetails = () => openAutomationInFace(automationId, headerRun ? "log" : "about", headerRun?.number);

  let body: ReactNode;
  if (!detailTarget) {
    if (taskRuns.error && !taskRuns.data) {
      body = <ReadFailure what={t("runs.failed")} error={taskRuns.error} retry={() => taskRuns.refetch()} />;
    } else if (runsLoading) {
      body = <RegionSkeleton shape="text" />;
    } else {
      body = <RunOverview taskId={taskId} automation={automation} version={version} showNoRun={ownRuns.length === 0} />;
    }
  } else if (detail.error && !full) {
    if (detail.error instanceof ApiError && detail.error.code === "not_found") {
      body = <>
        <Message data-run-missing tone="empty" size="line" title={t("runTab.runMissing")} />
        {ownRuns.length > 0
          ? <OtherRunsList taskId={taskId} automationId={automationId} runs={ownRuns} activeNumber={null} />
          : <RunOverview taskId={taskId} automation={automation} version={version} showNoRun />}
      </>;
    } else {
      body = <ReadFailure what={t("runs.detailFailed")} error={detail.error} retry={() => detail.refetch()} />;
    }
  } else if (!full || !presentation) {
    body = <RegionSkeleton shape="text" />;
  } else {
    body = <>
      <RunEventStep run={full} />
      <FlowArrow />
      <RunConditionStep run={full} conditionAsks={presentation.conditionAsks} />
      <FlowArrow />
      <RunActionStep
        run={full}
        presentation={presentation}
        facts={version.facts}
        reportOpen={reportOpen}
        setReportOpen={setReportOpen}
        outputOpen={outputOpen}
        setOutputOpen={setOutputOpen}
        stopping={stop.isPending}
        onStop={() => stop.mutate({ automation: automationId, run: { number: full.number, version: full.version } })}
      />
      {ownRuns.length >= 2 && (
        <OtherRunsList taskId={taskId} automationId={automationId} runs={ownRuns} activeNumber={full.number} />
      )}
    </>;
  }

  return (
    <div data-automation-run-stage={`${automationId}:${runNumber ?? "latest"}`} className="flex min-h-0 flex-1 flex-col bg-lit text-ink">
      <header className="flex-none border-b border-line bg-lit px-(--inbox-pad-read) py-2.5 narrow:px-(--inbox-sp-3)">
        <div className="flex flex-wrap items-center gap-1.5">
          <span data-run-automation-id className="inline-flex flex-none items-center rounded-full border border-line px-1.5 text-xs font-medium tabular-nums text-ink">
            <TaskId id={automationId} />
          </span>
          {headerRun && (
            <Tag data-run-state={headerRun.state} className={STATUS_TONE[headerRun.state]}>
              {outcomeWord(t, headerRun)}
            </Tag>
          )}
          <Tag className="max-w-48 truncate">{scope}</Tag>
          {automation.enabled && !automation.awaitingEnable
            ? <Tag>{t("group.on")}</Tag>
            : <AutomationMark automation={automation} />}
        </div>
        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-(--inbox-sp-3) gap-y-(--inbox-sp-2)">
          <div className="min-w-0 flex-1 basis-52">
            <h2 className="m-0 min-w-0 truncate text-base font-semibold text-ink narrow:text-sm">{automation.name}</h2>
            {subItems.length > 0 && (
              <p data-run-sub className="m-0 mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted">
                {subItems.map((item, index) => (
                  <Fragment key={index}>
                    {index > 0 && <span aria-hidden="true">·</span>}
                    <span>{item}</span>
                  </Fragment>
                ))}
              </p>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-(--inbox-sp-1) narrow:w-full">
            <Button
              type="button"
              variant="outline"
              data-run-tune
              onClick={() => automationInDraft({ id: automationId, name: automation.name }, { pressed: true })}
              className="min-h-(--inbox-ctrl-h) px-2.5 narrow:min-h-11 narrow:flex-1"
            >
              {t("runTab.tune", { id: automationId })}
            </Button>
            <Button
              type="button"
              variant="outline"
              data-run-open-details
              onClick={openDetails}
              className="min-h-(--inbox-ctrl-h) px-2.5 narrow:min-h-11 narrow:flex-1"
            >
              {t("runTab.openDetails", { id: automationId })}
            </Button>
          </div>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-(--inbox-pad-read) py-(--inbox-sp-4) narrow:p-(--inbox-sp-3)">
        <div data-reading-column="" className={cn("flex min-w-0 flex-col gap-(--inbox-sp-3)", COLUMN.body)}>
          {body}
        </div>
      </div>
    </div>
  );
}

function FlowArrow() {
  return <Icon name="arrowDown" aria-hidden="true" className="mx-auto size-4 flex-none text-soft" />;
}

function StepCard({ step, title, meta, children }: {
  step: string;
  title: string;
  meta?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section data-run-step={step} className="min-w-0 rounded-md border border-line bg-well/40 px-(--inbox-sp-3) py-(--inbox-sp-3)">
      <div className="mb-(--inbox-sp-2) flex flex-wrap items-baseline justify-between gap-x-(--inbox-sp-2) gap-y-1">
        <h3 className="m-0 text-xs font-semibold text-ink">{title}</h3>
        {meta && <span data-run-step-meta className="min-w-0 text-xs text-muted">{meta}</span>}
      </div>
      {children}
    </section>
  );
}

function RunOverview({ taskId, automation, version, showNoRun }: {
  taskId: string;
  automation: Automation;
  version: Version;
  showNoRun: boolean;
}) {
  const { t } = useTranslation("automations");
  const summary = version.docs.run.summary || version.docs.condition?.summary || automation.name;
  return (
    <section data-run-overview className="min-w-0 rounded-md border border-line bg-well/40 px-(--inbox-sp-3) py-(--inbox-sp-3)">
      <h3 className="m-0 mb-(--inbox-sp-1) text-xs font-semibold text-muted">{t("runTab.summary")}</h3>
      {showNoRun && <p className="m-0 mb-(--inbox-sp-2) text-sm text-muted">{t("runTab.noRun", { task: taskId })}</p>}
      <div data-run-overview-summary className="min-w-0 text-sm">
        <MarkdownBody variant="note" text={summary} task={null} onFollow={noop} />
      </div>
    </section>
  );
}

function OtherRunsList({ taskId, automationId, runs, activeNumber }: {
  taskId: string;
  automationId: string;
  runs: readonly Run[];
  activeNumber: number | null;
}) {
  const { t, i18n } = useTranslation("automations");
  return (
    <section data-run-other-runs className="mt-(--inbox-sp-2) border-t border-line pt-(--inbox-sp-3)">
      <h3 className="m-0 mb-(--inbox-sp-1) text-xs font-semibold text-muted">
        {t("runTab.otherRuns", { task: taskId, count: runs.length })}
      </h3>
      <ul className="m-0 flex list-none flex-col gap-(--inbox-sp-0) p-0">
        {[...runs].sort((a, b) => b.number - a.number).map((run) => {
          const active = activeNumber === run.number;
          const line = runLine(t, run);
          return (
            <li key={run.number}>
              <button
                type="button"
                data-run-other={run.number}
                data-active={active || undefined}
                aria-current={active ? "true" : undefined}
                onClick={() => { if (!active) openInboxAutomationRun(taskId, automationId, run.number); }}
                className={cn(
                  "flex min-h-9 w-full min-w-0 cursor-pointer items-center gap-x-(--inbox-sp-2) rounded-sm px-(--inbox-sp-2) py-1.5 text-left text-xs narrow:min-h-11",
                  active ? "bg-tab-shown text-ink" : "text-muted hover:bg-hover",
                )}
              >
                <time className="flex-none tabular-nums" dateTime={run.at}>{formatLogTime(run.at, i18n.language)}</time>
                <span className={cn("flex-none", run.state === "failed" && "font-semibold text-error")}>{outcomeWord(t, run)}</span>
                <span className="min-w-0 flex-1 truncate">{line ?? t("runs.noLine")}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function AskCard({ operation }: { operation: Operation }) {
  const { t } = useTranslation("automations");
  return (
    <div data-run-judgment={operation.name}
      className="min-w-0 rounded-md border border-line bg-lit px-(--inbox-sp-3) py-(--inbox-sp-2) text-sm">
      <div className="mb-1 flex flex-wrap items-center gap-x-(--inbox-sp-2) gap-y-1 text-xs">
        <span className="font-mono font-medium text-ink">{operation.name}</span>
        {operation.failed && <Tag className="border-verdict-ng-line bg-verdict-ng-wash text-error">{t("runs.error")}</Tag>}
      </div>
      <p className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{askText(t, operation)}</p>
    </div>
  );
}

function RunEventStep({ run }: { run: RunDetail }) {
  const { t } = useTranslation("automations");
  const fields = run.event.fields ?? [];
  const description = run.event.description?.trim();
  return (
    <StepCard step="event" title={t("runTab.stepEvent")}>
      {fields.length > 0 ? (
        <dl data-run-event-fields className="m-0 grid grid-cols-[minmax(6rem,auto)_minmax(0,1fr)] gap-x-(--inbox-sp-3) gap-y-1 text-sm narrow:grid-cols-1 narrow:gap-y-0.5">
          {fields.map((field, index) => {
            const [label, value] = fieldWords(t, run.event.kind, field);
            return (
              <Fragment key={`${field[0]}:${index}`}>
                <dt className="text-muted">{label}</dt>
                <dd className="m-0 min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] narrow:mb-1.5">{value}</dd>
              </Fragment>
            );
          })}
        </dl>
      ) : !description ? (
        <p className="m-0 text-sm text-muted">{run.event.title || run.event.kind}</p>
      ) : null}
      {description && (
        <blockquote data-run-event-body className="m-0 mt-(--inbox-sp-2) rounded-r-(--inbox-r-sm) border-l-2 border-line bg-lit px-(--inbox-sp-3) py-(--inbox-sp-2) text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
          {description}
        </blockquote>
      )}
    </StepCard>
  );
}

function RunConditionStep({ run, conditionAsks }: { run: RunDetail; conditionAsks: readonly Operation[] }) {
  const { t } = useTranslation("automations");
  const rejected = !!run.condition && !run.condition.run;
  return (
    <StepCard step="condition" title={t("runTab.stepCondition")}>
      <p data-run-condition-result={run.condition ? (run.condition.run ? "pass" : "reject") : "none"}
        className="m-0 flex items-start gap-1.5 text-sm">
        <Icon name={rejected ? "close" : "check"} aria-hidden="true" className={cn("mt-0.5 size-3.5 flex-none", rejected ? "text-(--sent-back)" : "text-done")} />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          {run.condition
            ? t(run.condition.run ? "try.pass" : "runs.rejected", { reason: run.condition.reason })
            : t("try.noCondition")}
        </span>
      </p>
      {conditionAsks.length > 0 && (
        <div className="mt-(--inbox-sp-2) flex flex-col gap-(--inbox-sp-2)">
          {conditionAsks.map((operation, index) => <AskCard key={index} operation={operation} />)}
        </div>
      )}
    </StepCard>
  );
}

function RunActionStep({ run, presentation, facts, reportOpen, setReportOpen, outputOpen, setOutputOpen, stopping, onStop }: {
  run: RunDetail;
  presentation: RunPresentation;
  facts: Facts;
  reportOpen: boolean;
  setReportOpen: (open: boolean) => void;
  outputOpen: boolean;
  setOutputOpen: (open: boolean) => void;
  stopping: boolean;
  onStop: () => void;
}) {
  const { t } = useTranslation("automations");
  const { runAsks, runOperations, errorBanner, showDidNothing } = presentation;
  const line = runLine(t, run);
  const running = run.state === "running" && !!run.phase && run.phase !== "stopping";
  return (
    <StepCard step="run" title={t("runTab.stepRun")} meta={running ? (
      <Button type="button" variant="outline" data-run-stop disabled={stopping}
        onClick={onStop} className="min-h-(--inbox-ctrl-h) px-2.5 text-xs narrow:min-h-11">
        {t("runs.stop")}
      </Button>
    ) : undefined}>
      {errorBanner && (
        <div data-run-error className="mb-(--inbox-sp-2) rounded-r-(--inbox-r-sm) border-l-2 border-(--sent-back) bg-verdict-ng-wash px-(--inbox-sp-3) py-(--inbox-sp-2) text-sm">
          <p className="m-0 text-xs font-semibold text-(--sent-back)">{t("runs.error")}</p>
          <p className="m-0 mt-0.5 whitespace-pre-wrap [overflow-wrap:anywhere]">{errorBanner.message}</p>
          {errorBanner.file && (
            <p className="m-0 mt-0.5 font-mono text-xs text-muted">
              {errorBanner.file}{errorBanner.line ? `:${errorBanner.line}` : ""}
            </p>
          )}
        </div>
      )}
      {run.summary && <p data-run-summary className="m-0 mb-(--inbox-sp-2) text-sm text-ink">{run.summary}</p>}
      {runAsks.length > 0 && (
        <div className="mb-(--inbox-sp-2) flex flex-col gap-(--inbox-sp-2)">
          {runAsks.map((operation, index) => <AskCard key={index} operation={operation} />)}
        </div>
      )}
      {runOperations.length > 0 ? (
        <ul data-run-operations className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
          {runOperations.map((operation, index) => (
            <li key={index} data-run-operation={operation.name}
              className={cn("flex min-w-0 items-start gap-1.5", operation.failed && "text-error")}>
              {operation.failed && <Icon name="failed" aria-hidden="true" className="mt-0.5 size-3.5 flex-none" />}
              <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{operationText(t, operation, facts)}</span>
            </li>
          ))}
        </ul>
      ) : showDidNothing ? (
        <p className="m-0 text-sm text-muted">{t("runs.didNothing")}</p>
      ) : !errorBanner && !run.summary && runAsks.length === 0 && line ? (
        <p className="m-0 text-sm text-muted">{line}</p>
      ) : null}
      {run.tasks.length > 0 && (
        <ul data-run-tasks className="m-0 mt-(--inbox-sp-2) flex list-none flex-col gap-(--inbox-sp-1) p-0">
          {run.tasks.map((task) => <RunCreatedTask key={task.id} task={task} />)}
        </ul>
      )}
      {run.report && (
        <div data-run-report className="mt-(--inbox-sp-2) border-t border-line pt-(--inbox-sp-2)">
          <Button type="button" variant="ref" data-run-report-toggle aria-expanded={reportOpen}
            onClick={() => setReportOpen(!reportOpen)} className="gap-1 text-xs">
            <Caret open={reportOpen} />
            <span>{t("runs.report")}</span>
          </Button>
          <DisclosureBody open={reportOpen} release>
            <p className="m-0 mt-1 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{run.report}</p>
          </DisclosureBody>
        </div>
      )}
      {run.output && (run.output.stdout || run.output.stderr) && (
        <div data-run-output-section className="mt-(--inbox-sp-2) border-t border-line pt-(--inbox-sp-2)">
          <Button type="button" variant="ref" data-run-output-toggle aria-expanded={outputOpen}
            onClick={() => setOutputOpen(!outputOpen)} className="gap-1 text-xs">
            <Caret open={outputOpen} />
            <span>{t(outputOpen ? "runs.outputHide" : "runs.output")}</span>
          </Button>
          <DisclosureBody open={outputOpen} release>
            <pre className="m-0 mt-1 max-h-72 overflow-auto rounded-md bg-hover p-2 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
              {run.output.stdout}{run.output.stderr && <span className="text-error">{run.output.stderr}</span>}
            </pre>
          </DisclosureBody>
        </div>
      )}
    </StepCard>
  );
}

function RunCreatedTask({ task }: { task: Run["tasks"][number] }) {
  const { t } = useTranslation("automations");
  const state = useMadeTaskState(task);
  return (
    <li>
      <button
        type="button"
        data-run-task={task.id}
        onClick={() => openTaskLink(task.id)}
        className="flex min-h-9 w-full min-w-0 cursor-pointer items-center gap-(--inbox-sp-2) rounded-sm border border-line bg-lit px-(--inbox-sp-2) py-1.5 text-left text-sm hover:bg-hover narrow:min-h-11"
      >
        <TaskId id={task.id} className="flex-none text-xs font-medium text-muted tabular-nums" />
        <span dir="auto" className="min-w-0 flex-1 truncate text-ink">{task.title}</span>
        {state && <span data-run-task-state className="flex-none text-xs whitespace-nowrap text-muted">{taskStateText(t, state)}</span>}
        <Icon name="right" aria-hidden="true" className="size-3.5 flex-none text-muted" />
      </button>
    </li>
  );
}
