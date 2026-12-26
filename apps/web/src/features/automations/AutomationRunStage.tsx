import { Fragment, useMemo, useState, type ComponentProps, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { DisclosureBody, DisclosureRow } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { NewsList } from "@/components/ui/news-list";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TaskLabel } from "@/components/ui/state-label";
import { Tag } from "@/components/ui/tag";
import { TaskId } from "@/components/ui/task-id";
import { ApiError } from "@/data/client";
import { useWorkspaceInfo } from "@/data/queries";
import { formatLogTime } from "@/domain/time";
import { automationInDraft } from "@/features/coordinator/editor/draft";
import { openInboxAutomationRun } from "@/features/inbox/state";
import { MarkdownBody } from "@/features/reader/MarkdownBody";
import { COLUMN } from "@/features/reader/reading-column";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { cn } from "@/lib/utils";
import { openTaskLink } from "@/state/bootstrap";
import { automationAttention, failureRecovery, isFailing } from "./attention";
import { AutomationMark } from "./AutomationMark";
import { useMadeTaskLook, useRunDetail, useRunStop, useShownAutomation, useTaskAutomationRuns } from "./data";
import { presentRunDetail, type RunPresentation } from "./run-presentation";
import { askText, fieldWords, RunReport } from "./RunParts";
import type { Automation, Facts, Operation, Run, RunDetail, Version } from "./shape";
import { operationText, outcomeWord, reasonText, runLine, statsDurationText, usd } from "./words";

const STATUS_TAG: Record<Run["state"], Pick<ComponentProps<typeof Tag>, "tone" | "className">> = {
  done: { tone: "ok-tint" },
  failed: { tone: "error-tint" },
  running: { className: "border-line bg-question-wait text-ink" },
  waiting: { className: "border-line bg-question-wait text-ink" },
  stopped: {},
  skipped: {},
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
  runNumber: number;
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
  const resolvedRun = ownRuns.find((run) => run.number === runNumber);
  const runsLoading = taskRuns.data === undefined && taskRuns.fetchStatus === "fetching";
  // Wait for taskRuns when it is actively fetching so a run already in ownRuns uses its real version without
  // double-fetching; once settled, fall back to the number alone (e.g. madeBy, OriginLine, or older runs).
  const detailTarget = useMemo(
    () => resolvedRun ?? (runsLoading ? null : { number: runNumber, version: automationsVersion }),
    [resolvedRun, runNumber, runsLoading, automationsVersion],
  );
  const detail = useRunDetail(automationId, detailTarget);
  const stop = useRunStop();
  const projects = useWorkspaceInfo((info) => info.projects);
  const [reportOpen, setReportOpen] = useState(false);
  const [outputOpen, setOutputOpen] = useState(false);

  if (!automation && read.isPending) {
    return (
      <div className="pane-read flex min-h-0 flex-1 flex-col bg-surface px-pane py-4">
        <RegionSkeleton shape="text" />
      </div>
    );
  }

  if (!automation) {
    return (
      <div className="pane-read flex min-h-0 flex-1 flex-col bg-surface px-pane py-4">
        <ReadFailure what={t("window.failed", { id: automationId })} error={read.error} retry={() => read.refetch()} size="region" />
      </div>
    );
  }

  const full = detail.data;
  const presentation = full ? presentRunDetail(full, reasonText(t, full)) : null;
  const headerRun = full ?? resolvedRun;
  const offByFailures = !automation.enabled && isFailing(automation) ? automationAttention(automation) : null;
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

  let body: ReactNode;
  if (detail.error && !full) {
    if (detail.error instanceof ApiError && detail.error.code === "not_found") {
      body = <>
        <Message data-run-missing tone="empty" size="line" title={t("runTab.runMissing")} />
        {ownRuns.length > 0
          ? <OtherRunsList taskId={taskId} automationId={automationId} runs={ownRuns} activeNumber={null} />
          : <RunOverview taskId={taskId} automation={automation} version={version} />}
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
      {(full.condition || presentation.conditionAsks.length > 0) && <>
        <RunConditionStep run={full} conditionAsks={presentation.conditionAsks} />
        <FlowArrow />
      </>}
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
    <div data-automation-run-stage={`${automationId}:${runNumber}`} className="pane-read flex min-h-0 flex-1 flex-col bg-surface text-ink">
      <header className="flex-none border-b border-line px-pane py-2">
        <h2 data-stage-title="" className="m-0 min-w-0 text-base font-semibold text-ink">
          <button type="button" data-run-open-automation title={automation.name} onClick={() => openInboxAutomationRun(taskId, automationId)}
            className="hang flex max-w-full cursor-pointer items-center gap-1 rounded-control text-start hover:bg-hover active:bg-press">
            <span className="min-w-0 truncate">{automation.name}</span>
            <Icon name="right" aria-hidden="true" className="size-4 flex-none text-muted" />
          </button>
        </h2>
        <div className="mt-1 flex min-h-control-sm flex-wrap items-center gap-2">
          {/* A phone's sheet says the name in place of the title above, so there the number opens the automation. */}
          <button type="button" data-run-automation-id title={automation.name} onClick={() => openInboxAutomationRun(taskId, automationId)}
            className="touch-target flex cursor-pointer items-center gap-1 rounded-control text-xs font-medium text-ink tabular-nums hover:bg-hover active:bg-press">
            <TaskId id={automationId} />
            <Icon name="right" aria-hidden="true" className="hidden size-3 text-muted narrow:block" />
          </button>
          {headerRun && (
            <Tag data-run-state={headerRun.state} {...STATUS_TAG[headerRun.state]}>
              {outcomeWord(t, headerRun)}
            </Tag>
          )}
          <Tag className="max-w-48 truncate">{scope}</Tag>
          {automation.enabled && <Tag>{t("group.on")}</Tag>}
          {offByFailures && <span className="text-xs font-semibold text-error">{t(offByFailures.display.label)}</span>}
          <AutomationMark automation={automation} attention={offByFailures} />
        </div>
        <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <div className="min-w-0 flex-1 basis-52">
            {subItems.length > 0 && (
              <p data-run-sub className="m-0 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
                {subItems.map((item, index) => (
                  <Fragment key={index}>
                    {index > 0 && <span aria-hidden="true">·</span>}
                    <span>{item}</span>
                  </Fragment>
                ))}
              </p>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2 narrow:w-full">
            <Button
              type="button"
              variant="outline"
              data-run-tune
              onClick={() => automationInDraft({ id: automationId, name: automation.name }, { pressed: true })}
              className="narrow:flex-1"
            >
              {t("runTab.tune", { id: automationId })}
            </Button>
          </div>
        </div>
      </header>
      <div ref={measureScrollGutter} data-sheet-scroll className="min-h-0 flex-1 overflow-y-auto py-4 scroll-gutter narrow:py-3">
        <div data-reading-column="" className={cn("flex min-w-0 flex-col gap-3", COLUMN.body)}>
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
    <section data-run-step={step} className="frame-box-3 frame-lined min-w-0 border-line bg-well">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
        <h3 className="m-0 text-xs font-semibold text-ink">{title}</h3>
        {meta && <span data-run-step-meta className="min-w-0 text-xs text-muted">{meta}</span>}
      </div>
      {children}
    </section>
  );
}

function RunOverview({ taskId, automation, version }: {
  taskId: string;
  automation: Automation;
  version: Version;
}) {
  const { t } = useTranslation("automations");
  const summary = version.docs.run.summary || version.docs.condition?.summary || automation.name;
  return (
    <section data-run-overview className="frame-box-3 frame-lined min-w-0 border-line bg-well">
      <h3 className="m-0 mb-1 text-xs font-semibold text-muted">{t("runTab.summary")}</h3>
      <p className="m-0 mb-2 text-sm text-muted">{t("runTab.noRun", { task: taskId })}</p>
      <div data-run-overview-summary className="min-w-0 text-sm">
        <MarkdownBody variant="note" text={summary} task={null} onFollow={openTaskLink} />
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
    <section data-run-other-runs className="mt-2 border-t border-line pt-3">
      <h3 className="m-0 mb-1 text-xs font-semibold text-muted">
        {t("runTab.otherRuns", { task: taskId, count: runs.length })}
      </h3>
      <NewsList key={`${taskId} ${automationId}`} deps={[runs]}>
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
          {[...runs].sort((a, b) => b.number - a.number).map((run) => {
            const active = activeNumber === run.number;
            const line = runLine(t, run);
            return (
              <li key={run.number} data-motion-key={run.number} data-motion-row="">
                <button
                  type="button"
                  data-run-other={run.number}
                  data-active={active || undefined}
                  aria-current={active ? "true" : undefined}
                  onClick={() => { if (!active) openInboxAutomationRun(taskId, automationId, run.number); }}
                  className={cn(
                    "hang flex min-h-(--control) min-w-0 cursor-pointer items-center gap-x-2 rounded-control py-1 text-left text-xs narrow:min-h-11",
                    active ? "bg-tint text-ink" : "text-muted hover:bg-hover",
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
      </NewsList>
    </section>
  );
}

function AskCard({ operation }: { operation: Operation }) {
  const { t } = useTranslation("automations");
  return (
    <div data-run-judgment={operation.name}
      className="min-w-0 rounded-control border border-line bg-surface px-3 py-2 text-sm">
      <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <span className="font-mono font-medium text-ink">{operation.name}</span>
        {operation.failed && <Tag tone="error-tint">{t("runs.error")}</Tag>}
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
        <dl data-run-event-fields className="m-0 grid grid-cols-[minmax(6rem,auto)_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm narrow:grid-cols-1 narrow:gap-y-0.5">
          {fields.map((field, index) => {
            const [label, value] = fieldWords(t, run.event.kind, field);
            return (
              <Fragment key={`${field[0]}:${index}`}>
                <dt className="text-muted">{label}</dt>
                <dd className="m-0 min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] narrow:mb-2">{value}</dd>
              </Fragment>
            );
          })}
        </dl>
      ) : !description ? (
        <p className="m-0 text-sm text-muted">{run.event.title || run.event.kind}</p>
      ) : null}
      {description && (
        <blockquote data-run-event-body className="m-0 mt-2 rounded-r-control border-l-2 border-line bg-surface px-3 py-2 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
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
      {run.condition && <p data-run-condition-result={run.condition.run ? "pass" : "reject"}
        className="m-0 flex items-start gap-1.5 text-sm">
        <Icon name={rejected ? "close" : "check"} aria-hidden="true" className={cn("mt-0.5 size-3.5 flex-none", rejected ? "text-(--sent-back)" : "text-done")} />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          {t(run.condition.run ? "try.pass" : "runs.rejected", { reason: run.condition.reason })}
        </span>
      </p>}
      {conditionAsks.length > 0 && (
        <div className="not-first:mt-2 flex flex-col gap-2">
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
        onClick={onStop}>
        {t("runs.stop")}
      </Button>
    ) : undefined}>
      {errorBanner && (
        <div data-run-error className="mb-2 rounded-control border border-error/50 bg-error-wash px-3 py-2 text-sm">
          <p className="m-0 font-semibold text-error">{t("runs.error")}</p>
          <p className="m-0 mt-0.5 whitespace-pre-wrap [overflow-wrap:anywhere]">{errorBanner.message}</p>
          {errorBanner.file && (
            <p className="m-0 mt-0.5 font-mono text-xs text-muted">
              {errorBanner.file}{errorBanner.line ? `:${errorBanner.line}` : ""}
            </p>
          )}
          {run.state === "failed" && <p data-run-error-next className="m-0 mt-1">{t(failureRecovery(run).next)}</p>}
        </div>
      )}
      {run.summary && <div data-run-summary className="mb-2 min-w-0 text-sm text-ink [overflow-wrap:anywhere]">
        <MarkdownBody variant="note" text={run.summary} task={null} onFollow={openTaskLink} />
      </div>}
      {runAsks.length > 0 && (
        <div className="mb-2 flex flex-col gap-2">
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
        <ul data-run-tasks className="m-0 mt-2 flex list-none flex-col gap-1 p-0">
          {run.tasks.map((task) => <RunCreatedTask key={task.id} task={task} />)}
        </ul>
      )}
      {run.report && (
        <div data-run-report className="mt-2 border-t border-line pt-2">
          <DisclosureRow data-run-report-toggle open={reportOpen} onClick={() => setReportOpen(!reportOpen)}
            className="hang min-h-6 text-xs font-medium text-muted hover:text-ink narrow:min-h-8">{t("runs.report")}</DisclosureRow>
          <DisclosureBody open={reportOpen} release>
            <div className="mt-1 text-sm"><RunReport text={run.report} onFollow={openTaskLink} /></div>
          </DisclosureBody>
        </div>
      )}
      {run.output && (run.output.stdout || run.output.stderr) && (
        <div data-run-output-section className="mt-2 border-t border-line pt-2">
          <DisclosureRow data-run-output-toggle open={outputOpen} onClick={() => setOutputOpen(!outputOpen)}
            className="hang min-h-6 text-xs font-medium text-muted hover:text-ink narrow:min-h-8">{t("runs.output")}</DisclosureRow>
          <DisclosureBody open={outputOpen} release>
            <pre className="m-0 mt-1 max-h-72 overflow-auto rounded-control bg-hover p-2 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
              {run.output.stdout}{run.output.stderr && <span className="text-error">{run.output.stderr}</span>}
            </pre>
          </DisclosureBody>
        </div>
      )}
    </StepCard>
  );
}

function RunCreatedTask({ task }: { task: Run["tasks"][number] }) {
  const look = useMadeTaskLook(task);
  return (
    <li>
      <button
        type="button"
        data-run-task={task.id}
        onClick={() => openTaskLink(task.id)}
        className="flex min-h-(--control) w-full min-w-0 cursor-pointer items-center gap-2 rounded-control border border-line bg-surface px-3 py-1 text-left text-sm hover:bg-hover narrow:min-h-11"
      >
        <TaskId id={task.id} className="flex-none text-xs font-medium text-muted tabular-nums" />
        <span dir="auto" className="min-w-0 flex-1 truncate text-ink">{task.title}</span>
        {look && <TaskLabel task={look} data-run-task-state />}
        <Icon name="right" aria-hidden="true" className="size-3.5 flex-none text-muted" />
      </button>
    </li>
  );
}
