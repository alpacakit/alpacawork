import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { DisclosureBody, InlineDisclosureMark } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { SummaryGrid } from "@/components/ui/summary-grid";
import { formatClock } from "@/domain/time";
import { cn } from "@/lib/utils";
import { MarkdownBody } from "@/features/reader/MarkdownBody";
import type { FollowLink } from "@/state/bootstrap";
import { useAutomationChangeSummary } from "./data";
import { presentRunDetail } from "./run-presentation";
import type { Automation, Facts, Operation, RunDetail } from "./shape";
import { happeningText, operationText, reasonText, runLine, statsDurationText, taskStateText, usd, whoText } from "./words";

/** A run's report as Markdown, through the reader's renderer, at the text size of where it stands. */
export function RunReport({ text, onFollow }: { text: string; onFollow: FollowLink }) {
  return <div data-run-report-body className="min-w-0 [overflow-wrap:anywhere]">
    <MarkdownBody variant="note" text={text} task={null} onFollow={onFollow} />
  </div>;
}

/** The way to what the tasks of this run changed, shown only when they changed something. */
export function RunChanges({ automation, run, onShow }: { automation: string; run: number; onShow: () => void }) {
  const { t } = useTranslation("automations");
  const total = useAutomationChangeSummary(automation, { madeBy: automation, madeByRun: run }).data?.lines;
  if (!total) return null;
  return <button type="button" data-automation-run-changes onClick={onShow}
    className="hang mt-1 flex min-h-(--control) w-full items-center gap-2 rounded-control text-start text-sm text-ink hover:bg-hover narrow:min-h-11">
    <Icon name="changeHistory" className="size-3.5 flex-none text-muted" />
    <span className="min-w-0 flex-1">{t("changes.ofRun", { count: total })}</span>
    <Icon name="right" className="size-3 flex-none text-muted" />
  </button>;
}

/**
 * How the run went: what started it, whether `condition` let it through, what each short question to an AI answered,
 * what alpacawork did for it, how long it took and what it cost, and the end of what it printed (on a press).
 */
export function RunFacts({ run, facts }: { run: RunDetail; facts: Facts }) {
  const { t } = useTranslation("automations"), { t: treeT } = useTranslation("tree");
  const [output, setOutput] = useState(false);
  const { conditionAsks, runAsks, runOperations, errorBanner, showDidNothing } = presentRunDetail(run, reasonText(t, run), {
    headline: runLine(t, run),
  });
  const asks = [...conditionAsks, ...runAsks], { event } = run;
  const took = run.startedAt && run.endedAt ? Date.parse(run.endedAt) - Date.parse(run.startedAt) : null;
  const cost = run.operations.reduce((sum, { usage }) => sum + (usage?.costUsd ?? 0), 0);
  const description = event.description?.trim();
  return <SummaryGrid stackOnNarrow className="my-0 text-sm">
    <Fact name={t("filter.stage.trigger")}>
      <span data-run-trigger>{t(run.kind === "trial" ? "runs.trialRun" : event.manual ? "runs.manual" : `filter.trigger.${event.kind}`)}</span>
      {!!event.fields?.length && <div className="mt-1 text-muted"><Fields fields={event.fields} kind={event.kind} /></div>}
      {description && <blockquote data-run-event-body className="m-0 mt-1 border-l-2 border-line ps-3 whitespace-pre-wrap text-muted">{description}</blockquote>}
    </Fact>
    {run.condition && <Fact name={t("try.passes")}>{t(run.condition.run ? "try.pass" : "runs.rejected", { reason: run.condition.reason })}</Fact>}
    {asks.map((operation, at) => <Fact key={at} name={t("runs.judged")}>{askText(t, operation)}</Fact>)}
    {(runOperations.length > 0 || showDidNothing) && <Fact name={t("runs.didFor")}>
      {runOperations.length ? runOperations.map((operation, at) => <p key={at} className={cn("m-0", operation.failed && "text-error")}>{operationText(t, operation, facts)}</p>) : t("runs.didNothing")}</Fact>}
    {errorBanner && <Fact name={t("runs.error")}>
      {errorBanner.message && <span className="whitespace-pre-wrap text-error">{errorBanner.message}</span>}
      {errorBanner.file && <span className={cn("font-mono text-xs text-muted", errorBanner.message && "ms-1")}>{errorBanner.file}{errorBanner.line ? `:${errorBanner.line}` : ""}</span>}
    </Fact>}
    {took !== null && took > 0 && <Fact name={t("runs.took")}>{statsDurationText(took, t, treeT)}{cost > 0 && <span className="text-muted">{t("join")}${usd(cost)}</span>}</Fact>}
    {run.output && (run.output.stdout || run.output.stderr) && <Fact name={t("runs.printed")}>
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
