import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Disclosure, DisclosureBody, DisclosureChevron, InlineDisclosureMark } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { PendingRegion, ReadFailure } from "@/components/ui/loadable";
import { TaskLabel } from "@/components/ui/state-label";
import { SummaryGrid } from "@/components/ui/summary-grid";
import { Tag } from "@/components/ui/tag";
import { stateLook, TONE } from "@/components/ui/tone";
import { cn } from "@/lib/utils";
import { formatClock } from "@/domain/time";
import { useTaskCardOn } from "@/features/coordinator/TaskCard";
import { followTask } from "@/features/coordinator/follow-task";
import { MarkdownBody } from "@/features/reader/MarkdownBody";
import type { FollowLink } from "@/state/bootstrap";
import { LIST_ROW, ROW_COVER } from "./AutomationMark";
import { useAutomationChangeSummary, useMadeTaskLook, useRunDetail, useRunStop } from "./data";
import { noteOpenedRun } from "./open";
import { presentRunDetail } from "./run-presentation";
import type { Automation, Facts, Operation, Run, RunDetail } from "./shape";
import { happeningText, operationText, outcomeWord, reasonText, runLine, taskStateText, usd, whoText } from "./words";

/**
 * The tasks a run made, right after its line: each by its ID (pointed at, its card; pressed, opened over the screen)
 * and its state now, so what came of the run is read where the run is.
 */
export function RunTasks({ run, inline }: { run: Pick<Run, "tasks">; inline?: boolean }) {
  if (!run.tasks.length) return null;
  return <>{run.tasks.map(task => <RunTask key={task.id} task={task} inline={inline} />)}</>;
}

function RunTask({ task, inline }: { task: Run["tasks"][number]; inline?: boolean }) {
  const { t } = useTranslation("automations");
  const look = useMadeTaskLook(task);
  const { anchor, trigger, card } = useTaskCardOn<HTMLButtonElement>(task.id, () => followTask(task.id), { opens: true });
  return <span className={cn("min-w-0 text-xs text-muted", inline ? "ms-1 inline-flex items-center gap-x-1 whitespace-nowrap align-middle" : "mt-0.5 flex items-center gap-x-1.5")}>
    <Button ref={anchor} variant="ref" data-automation-run-task={task.id} data-task-reference={task.id} className="relative z-1 flex-none tabular-nums" {...trigger}>{task.id}</Button>
    {!inline && task.title && <span dir="auto" className="min-w-0 truncate text-ink">{task.title}</span>}
    {look && <>
      {!inline && <span aria-hidden="true" className="flex-none text-muted">{t("join").trim()}</span>}
      <TaskLabel task={look} data-automation-task-state />
    </>}
    {card}
  </span>;
}

/** A run's report as Markdown, through the reader's renderer, at the text size of where it stands. */
export function RunReport({ text, onFollow }: { text: string; onFollow: FollowLink }) {
  return <div data-run-report-body className="min-w-0 [overflow-wrap:anywhere]">
    <MarkdownBody variant="note" text={text} task={null} onFollow={onFollow} />
  </div>;
}

/** How each run state looks: a task's own state marks where it has one, so a failure reads the same everywhere. */
const RUN_LOOK: Record<Run["state"], ReturnType<typeof stateLook>> = {
  done: stateLook("done"), failed: stateLook("error"), running: stateLook("doing"), stopped: stateLook("stopped"),
  waiting: { tone: "quiet", icon: "pause" }, skipped: { tone: "quiet", icon: "setAside" },
};

/** A run's outcome as a mark at the start of its row, by shape and colour; its word is the mark's name. */
export function RunMark({ run }: { run: Pick<Run, "state"> }) {
  const { t } = useTranslation("automations");
  const { tone, icon } = RUN_LOOK[run.state];
  const word = outcomeWord(t, run);
  return <span role="img" aria-label={word} title={word} data-automation-run-mark={run.state} className="relative z-1 inline-flex flex-none">
    <Icon name={icon} aria-hidden="true" className={cn("size-4", TONE[tone])} />
  </span>;
}

/**
 * One run of the automation open: its outcome mark, its line in one row, and its time on the right. What it made and
 * what it can still be told to do stand under the line.
 */
export function RunRow({ automation, run, facts, autoOpen = false, onShowChanges }: {
  automation: string; run: Run; facts: Facts; autoOpen?: boolean; onShowChanges: (run: number) => void;
}) {
  const { t } = useTranslation("automations");
  const [open, setOpen] = useState(autoOpen);
  const headRef = useRef<HTMLDivElement>(null);
  useEffect(() => open ? noteOpenedRun(automation, run.number, run.at) : undefined, [open, automation, run.number, run.at]);
  useEffect(() => {
    if (!autoOpen) return;
    setOpen(true);
    const head = headRef.current;
    if (!head) return;
    const scroller = head.closest<HTMLElement>("[data-sheet-scroll]");
    if (scroller) {
      const s = scroller.getBoundingClientRect();
      const h = head.getBoundingClientRect();
      if (h.top >= s.top && h.bottom <= s.bottom) return;
    }
    head.scrollIntoView?.({ block: "nearest" });
  }, [autoOpen]);
  const line = runLine(t, run) ?? outcomeWord(t, run);
  return <li data-automation-run={run.number} data-run-state={run.state}
    className={cn(LIST_ROW, "transition-colors hover:bg-hover")}>
    <div ref={headRef} className="relative grid grid-cols-[var(--lead)_minmax(0,1fr)_auto_auto] items-center gap-x-2 py-2 text-sm">
      <RunMark run={run} />
      <button type="button" data-automation-run-open aria-expanded={open} onClick={() => setOpen(!open)}
        className={cn("block min-w-0 text-start", ROW_COVER)}>
        <span dir="auto" className={cn("block", open ? "wrap-anywhere" : "truncate", run.state === "skipped" && "text-muted")}>{line}</span>
      </button>
      <span className="flex flex-none items-center gap-2 text-xs text-muted tabular-nums">
        {run.kind === "trial" && <Tag data-automation-trial>{t("origin.trial")}</Tag>}
        {formatClock(run.at)}
      </span>
      <span aria-hidden="true"><DisclosureChevron open={open} /></span>
    </div>
    {(run.tasks.length > 0 || (run.phase && run.phase !== "stopping")) && <div className="pb-2 pl-6">
      <RunTasks run={run} />
      {run.phase && run.phase !== "stopping" && <StopRun automation={automation} run={run} />}
    </div>}
    <DisclosureBody open={open} release>
      <RunOpened automation={automation} run={run} facts={facts} onShowChanges={onShowChanges} />
    </DisclosureBody>
  </li>;
}

/** Stopping a run where it is: only one in `condition` or `run` (one stopping says so already). */
function StopRun({ automation, run }: { automation: string; run: Run }) {
  const { t } = useTranslation("automations");
  const stop = useRunStop();
  return <Button variant="outline" data-automation-run-stop disabled={stop.isPending} className="relative z-1 mt-1"
    onClick={() => stop.mutate({ automation, run })}>{t("runs.stop")}</Button>;
}

/**
 * What is kept of one run, read when it is opened. Its report comes first and whole, with the rest folded under it;
 * without one the rest is all there is to read, and stands open.
 */
function RunOpened({ automation, run, facts, onShowChanges }: {
  automation: string; run: Run; facts: Facts; onShowChanges: (run: number) => void;
}) {
  const { t } = useTranslation("automations");
  const detail = useRunDetail(automation, run);
  return <div data-automation-run-detail className="pt-1 pb-3 pl-6 text-sm">
    {run.tasks.length > 0 && <RunChanges automation={automation} run={run.number} onShow={onShowChanges} />}
    {detail.error ? <ReadFailure what={t("runs.detailFailed")} error={detail.error} retry={() => detail.refetch()} />
      : !detail.data ? <PendingRegion pending shape="rows" />
      : !detail.data.report ? <RunFacts run={detail.data} facts={facts} />
      : <>
        <div className="text-base"><RunReport text={detail.data.report} onFollow={followTask} /></div>
        <Disclosure data-automation-run-more summary={t("runs.details")} className="mt-2"
          rowClassName="w-fit min-h-(--control) text-sm text-muted">
          <RunFacts run={detail.data} facts={facts} />
        </Disclosure>
      </>}
  </div>;
}

/** The way to what the tasks of this run changed, shown only when they changed something. */
function RunChanges({ automation, run, onShow }: { automation: string; run: number; onShow: (run: number) => void }) {
  const { t } = useTranslation("automations");
  const total = useAutomationChangeSummary(automation, { madeBy: automation, madeByRun: run }).data?.lines;
  if (!total) return null;
  return <button type="button" data-automation-run-changes onClick={() => onShow(run)}
    className="hang mb-2 flex min-h-(--control) w-full items-center gap-2 rounded-control text-start text-sm text-ink hover:bg-hover narrow:min-h-11">
    <Icon name="changeHistory" className="size-3.5 flex-none text-muted" />
    <span className="min-w-0 flex-1">{t("changes.ofRun", { count: total })}</span>
    <Icon name="right" className="size-3 flex-none text-muted" />
  </button>;
}

/**
 * What arrived (as names and values), whether `condition` let it through, what each short question to an AI answered,
 * what alpacawork did for it, and the end of what it printed (on a press), beside each other (one above the other on a
 * phone).
 */
function RunFacts({ run, facts }: { run: RunDetail; facts: Facts }) {
  const { t } = useTranslation("automations");
  const [output, setOutput] = useState(false);
  const { conditionAsks, runAsks, runOperations, errorBanner, showDidNothing } = presentRunDetail(run, reasonText(t, run), {
    headline: runLine(t, run),
  });
  const asks = [...conditionAsks, ...runAsks];
  return <SummaryGrid stackOnNarrow className="my-0 text-sm">
    {!!run.event.fields?.length && <Fact name={t("runs.arrived")}><Fields fields={run.event.fields} kind={run.event.kind} /></Fact>}
    {run.condition && <Fact name={t("try.passes")}>{t(run.condition.run ? "try.pass" : "runs.rejected", { reason: run.condition.reason })}</Fact>}
    {asks.map((operation, at) => <Fact key={at} name={t("runs.judged")}>{askText(t, operation)}</Fact>)}
    {(runOperations.length > 0 || showDidNothing) && <Fact name={t("runs.didFor")}>
      {runOperations.length ? runOperations.map((operation, at) => <p key={at} className="m-0">{operationText(t, operation, facts)}</p>) : t("runs.didNothing")}</Fact>}
    {errorBanner && <Fact name={t("runs.error")}>
      {errorBanner.message && <span className="text-error">{errorBanner.message}</span>}
      {errorBanner.file && <span className={cn("font-mono text-xs text-muted", errorBanner.message && "ms-1")}>{errorBanner.file}{errorBanner.line ? `:${errorBanner.line}` : ""}</span>}
    </Fact>}
    {run.output && (run.output.stdout || run.output.stderr) && <Fact name="">
      <Button variant="ref" className="items-baseline" data-automation-run-output aria-expanded={output} onClick={() => setOutput(!output)}>
        {t("runs.output")}<InlineDisclosureMark open={output} /></Button>
      <DisclosureBody open={output} release><pre className="m-0 mt-1 max-h-72 overflow-auto rounded-control bg-hover p-2 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
        {run.output.stdout}{run.output.stderr && <span className="text-error">{run.output.stderr}</span>}</pre></DisclosureBody>
    </Fact>}
  </SummaryGrid>;
}

/**
 * What a short question to an AI answered, as it came (the program decides its shape: names and values, or a line),
 * with the model, how long it took and what it cost.
 */
export function askText(t: ReturnType<typeof useTranslation<"automations">>["t"], { result, usage }: {
  result: unknown; usage: { model: string | null; costUsd: number | null } | null;
}): string {
  const answer = result === null || result === undefined ? "" : typeof result === "object" && !Array.isArray(result)
    ? Object.entries(result as Record<string, unknown>).filter(([name]) => name !== "durationMs").map(([name, value]) => `${name}: ${typeof value === "string" ? value : JSON.stringify(value)}`).join(t("join"))
    : typeof result === "string" ? result : JSON.stringify(result);
  const took = (result as { durationMs?: unknown } | null)?.durationMs;
  const seconds = typeof took === "number" ? t("runs.seconds", { seconds: (took / 1000).toFixed(1) }) : null;
  const cost = usage?.costUsd != null ? `$${usd(usage.costUsd)}` : null;
  return [answer, usage?.model, seconds, cost].filter(Boolean).join(t("join"));
}

export function Fact({ name, children }: { name: string; children: ReactNode }) {
  return <><dt className="text-muted">{name}</dt><dd className="m-0 min-w-0 [overflow-wrap:anywhere]">{children}</dd></>;
}

/**
 * An event's fields as words: a task's state changing, words on a task, a time are the server's fields, said in the
 * screen's words. Keep a signal's other fields as supplied by its sender.
 */
export function fieldWords(t: ReturnType<typeof useTranslation<"automations">>["t"], kind: string, [name, value]: readonly [string, string]): [string, string] {
  if (kind === "signal") {
    if (name === "run") return [t("field.run"), value];
    if (name === "sha") return [t("field.sha"), value];
    if (name === "result") return [t("field.result"), value === "success" ? t("field.result_success") : value === "failure" || value === "failed"
      ? t("field.result_failed") : value];
    return [name, value];
  }
  const say = (key: string) => (t as unknown as (key: string, options?: object) => string)(key, { defaultValue: "" });
  const label = say(`field.${name}`) || name;
  const words = name === "from" || name === "to" ? taskStateText(t, value) : name === "action" ? happeningText(t, kind, value)
    : name === "by" || name === "requestTo" || name === "askedTo" ? whoText(t, value)
    : name === "scheduledAt" ? formatClock(value) : "";
  return [label, words || value];
}
export const fieldsText = (t: ReturnType<typeof useTranslation<"automations">>["t"], kind: string, fields: readonly (readonly [string, string])[]) =>
  fields.map(field => fieldWords(t, kind, field)).map(([name, value]) => `${name}${t("colon")}${value}`).join(t("join"));

/** What arrived, a name and its value a line, as code is set. */
export function Fields({ fields, kind = "signal" }: { fields: readonly (readonly [string, string])[]; kind?: string }) {
  const { t } = useTranslation("automations");
  return <div className={cn("text-xs", kind === "signal" && "font-mono")}>{fields.map(field => fieldWords(t, kind, field)).map(([name, value]) =>
    <div key={name} className="[overflow-wrap:anywhere]">{name}{t("colon")}{value}</div>)}</div>;
}

/** What it would do, a line, and for a task it would make the head of its instruction under it. */
export function IntentLine({ operation, automation }: { operation: Operation; automation: Pick<Automation, "latest"> }) {
  const { t } = useTranslation("automations");
  const input = (operation.input ?? {}) as Record<string, unknown>;
  const instruction = typeof input.instruction === "string" ? input.instruction : null;
  return <div data-automation-intent={operation.name} className="mb-1">
    <p className="m-0">{operationText(t, operation, automation.latest.facts)}</p>
    {instruction && <p className="m-0 line-clamp-3 text-xs text-muted">{t("band.instruction", { text: instruction })}</p>}
  </div>;
}
