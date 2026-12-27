import type { z } from "zod";
import { automationEventDisplay } from "@alpacawork/contract/automation-program";
import type { automationProgramListResultSchema, automationProgramRunSchema, AutomationProgramView, AutomationResultRow, AutomationRunSummary,
  AutomationTrialPreview, AutomationVersion, ProgramAutomationEvent } from "@alpacawork/contract/automation-program";
import type { Result } from "./results";
import type { Automation, AutomationList, ListedAutomation, ListedVersion, Operation, Preview, Run, RunDetail, RunEvent, Version } from "./shape";

/**
 * The server's automations, as the screen reads them: the one place that turns what the server hands over into what
 * the screen draws (shape.ts). What the server leaves unknown (how an AI row is used, when its static reading cannot tell) is
 * drawn as unknown, never made up.
 */
type ListItem = z.infer<typeof automationProgramListResultSchema>["automations"][number];
type ServerRun = z.infer<typeof automationProgramRunSchema>;

const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const plain = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value);

/**
 * Who saved a version and from what, by the server's actors: a person (`human`), the coordinator (`main`, with the
 * person's words it was asked in), an agent's placement, an automation, or the server itself.
 */
function savedBy(value: unknown, request: AutomationVersion["sourceRequest"]): Version["savedBy"] {
  const by = record(value);
  if (by.kind === "system") return { kind: "system", name: null, request: null };
  if (by.kind === "human") return { kind: "person", name: null, request: null };
  // The coordinator's save names the person's words it was asked in: the message it was given, else its own quote.
  if (by.kind === "main") return { kind: "coordinator", name: null, request: request?.text ?? (typeof by.quote === "string" ? by.quote : null) };
  return { kind: "agent", name: null, request: null };
}

export function toPreview(preview: AutomationTrialPreview): Preview {
  return { ...preview, intents: preview.intents.map(({ request, ...intent }) => ({ ...toIntent(intent), request })) };
}

function toAiUsage(uses: readonly string[] | null): { use?: "agent" | "coordinator" | "task"; stage?: "condition" | "run" | "both" } {
  if (!uses?.length) return {};
  const hasAgent = uses.some(u => u === "agent.run" || u === "condition.agent.run" || u === "run.agent.run");
  const hasCoordinator = uses.includes("coordinator.run");
  const hasTask = uses.some(u => u === "tasks.request" || u === "tasks.createAndRequest");
  const hasCondition = uses.includes("condition.agent.run");
  const hasRun = uses.includes("run.agent.run") || hasCoordinator || hasTask;
  const kinds = [hasAgent, hasCoordinator, hasTask].filter(Boolean).length;
  const use = kinds !== 1 ? undefined : hasAgent ? "agent" as const : hasCoordinator ? "coordinator" as const : "task" as const;
  const stage = hasCondition && hasRun ? "both" as const : hasCondition ? "condition" as const : hasRun ? "run" as const : undefined;
  return { ...use ? { use } : {}, ...stage ? { stage } : {} };
}

/** A trigger with nothing to narrow it by has no `where`. */
const whenOf = (when: AutomationVersion["facts"]["when"]): Version["facts"]["when"] =>
  ({ ...when, on: when.on.map(({ event, where }) => ({ event, where: record(where) })) });

/**
 * The facts of a version. An AI row is said by the call it records (its purpose and use) and the AI it resolves to.
 * When `tasks.request` omits `ai`, the run target can be the task's current owner instead of the default model.
 */
function toFacts(facts: AutomationVersion["facts"]): Version["facts"] {
  return { ...facts, when: whenOf(facts.when),
    ai: facts.ai.map(row => {
      const ownerOrDefault = row.name === null && row.uses?.length === 1 && row.uses[0] === "tasks.request";
      return { name: row.name, agent: row.agent, model: row.model, effort: row.effort, purpose: row.purpose, costHint: row.costHint,
        ...toAiUsage(row.uses), ...ownerOrDefault ? { ownerOrDefault: true } : {} };
    }) };
}

export function toVersion(version: AutomationVersion): Version {
  return { digest: version.digest, contractVersion: version.contractVersion, savedAt: version.savedAt, savedBy: savedBy(version.savedBy, version.sourceRequest),
    files: version.files, facts: toFacts(version.facts),
    docs: version.docs, parts: version.parts, missingDestinations: version.missingDestinations, direct: version.outsideEffects.map(effect => ({ kind: effect.kind, text: effect.text })),
    preview: version.preview ? { intents: version.preview.intents.map(toIntent) } : null };
}

function toIntent({ httpStatus, target, ...intent }: NonNullable<AutomationVersion["preview"]>["intents"][number]): Operation {
  return toOperation({ ...intent, target: target?.task || target?.name ? target : null, replaced: true,
    result: httpStatus === null ? null : { status: httpStatus }, usage: null });
}

function toOperation(operation: { name: string; target: unknown; input: unknown; replaced: boolean; result: unknown; code: string | null;
  usage: { model: string | null; costUsd: number | null } | null; durationMs?: number | null; outcome?: string; at?: string }): Operation {
  const result = operation.durationMs != null && record(operation.result) === operation.result ? { ...record(operation.result), durationMs: operation.durationMs } : operation.result;
  return { name: operation.name, target: targetWords(operation.target), input: operation.input, replaced: operation.replaced,
    result: result ?? null, code: operation.code, failed: operation.outcome === "failed" || operation.code !== null,
    usage: operation.usage ? { model: operation.usage.model ?? "", costUsd: operation.usage.costUsd } : null,
    ...(operation.at ? { at: operation.at } : {}) };
}

/**
 * What an operation was done to, as a person reads it: a destination by its name and host, a task by its number. A task
 * a showing would make has no number yet (`preview-1`): it is none here, said as the task it would make.
 */
function targetWords(target: unknown): string | null {
  if (target === null || target === undefined) return null;
  if (typeof target === "string") return target.startsWith("preview-") ? null : target;
  const named = record(target);
  if (typeof named.task === "string") return named.task.startsWith("preview-") ? null : named.task;
  if (typeof named.name === "string") return typeof named.host === "string" && named.host !== named.name ? `${named.name} (${named.host})` : named.name;
  return plain(target);
}

/** An event's line and what arrived with it, by its kind: a task's title or a signal's newest data. */
export function toEvent(event: ProgramAutomationEvent): RunEvent {
  const { kind, ref, manual, at } = event;
  return { kind, action: "action" in event ? event.action : null, ref, manual, at, ...automationEventDisplay(event),
    ...("description" in event && typeof event.description === "string" ? { description: event.description } : {}) };
}

/** A run, with the tasks it made (from its operations) and the skipped runs folded into it. */
export function toRun(automationId: string, run: ServerRun): Run {
  const seen = new Set<string>();
  const tasks = run.operations.flatMap(operation => {
    if ((operation.name !== "tasks.create" && operation.name !== "tasks.createAndRequest" && operation.name !== "tasks.request") || operation.replaced) return [];
    const result = record(operation.result), input = record(operation.input);
    const id = typeof result.taskId === "string" ? result.taskId : null;
    if (!id || seen.has(id)) return [];
    seen.add(id);
    return [{ id, title: typeof input.title === "string" ? input.title : "", state: operation.taskState }];
  });
  return toRunSummary(automationId, { ...run, tasks, httpStatus: answeredStatus(run.operations) });
}

export function toRunSummary(automationId: string, run: AutomationRunSummary): Run {
  return { automationId, number: run.number, version: run.version, at: run.at, lastAt: run.lastAt, kind: run.mode === "live" ? "real" : "trial", state: run.state, phase: run.phase,
    event: run.event, digest: run.digest, condition: run.condition, summary: run.summary, notify: run.notify,
    reasonKind: run.reasonKind, reasonText: run.reason, error: run.error, startedAt: run.startedAt, endedAt: run.finishedAt,
    runStartedAt: run.runStartedAt, tasks: run.tasks, httpStatus: run.httpStatus, triggerTask: run.triggerTask, recoveredAt: run.recoveredAt,
    ...run.count > 1 ? { folded: run.count - 1 } : {} };
}

export const toResult = ({ run, ...row }: AutomationResultRow): Result => ({ ...row, run: toRunSummary(row.automationId, run) });

/** The status a destination answered with on the last send or read that did not go through (none when none answered). */
function answeredStatus(operations: readonly { name: string; outcome: string; result: unknown }[]): number | null {
  const failed = operations.filter(operation => (operation.name === "destinations.send" || operation.name === "destinations.get") && operation.outcome === "failed").at(-1);
  const status = record(failed?.result).status;
  return typeof status === "number" ? status : null;
}

export function toRunDetail(automationId: string, run: ServerRun, event: ProgramAutomationEvent | null): RunDetail {
  const stdout = run.output.filter(part => part.stream === "stdout").map(part => part.text).join("");
  const stderr = run.output.filter(part => part.stream === "stderr").map(part => part.text).join("");
  return { ...toRun(automationId, run), ...event ? { event: { ...run.event, ...toEvent(event) } } : {},
    operations: run.operations.map(toOperation), report: run.report, output: stdout || stderr ? { stdout, stderr } : null };
}

/** What asks for a look, with the run that failed and why when it is a failure (the server names it). */
function attentionOf(attention: AutomationProgramView["attention"], lastRun: ListItem["lastRun"],
  failure: AutomationProgramView["failureDetails"] = null): Automation["attention"] {
  return attention.map(item => item.kind === "failed" ? { kind: item.kind, at: item.at, run: item.run, reasonKind: item.reasonKind, reasonText: item.reason,
    httpStatus: lastRun?.number === item.run ? lastRun.httpStatus : null, ...failure }
    : { kind: item.kind, at: item.at, run: null, reasonKind: null, reasonText: null });
}

/** The last 7 days, as the server counts them. */
const toWeek = (week: AutomationProgramView["week"]): NonNullable<Automation["week"]> => week;

/** One automation in full (`automation get`). */
export function toAutomation(view: AutomationProgramView): Automation {
  const lastRun = view.lastRun;
  return { id: view.id, project: view.project, name: view.name, editApproval: view.editApproval, editStatus: view.editStatus,
    builtin: view.builtin, enabled: view.enabled, disabledReason: view.disabledReason, hash: view.hash,
    latest: toVersion(view.latest), live: view.live ? toVersion(view.live) : null, lastEnabled: view.lastEnabled, awaitingEnable: view.awaitingEnable,
    everEnabled: view.everEnabled, needsBeforeEnable: view.needsBeforeEnable, folderProjects: view.folderProjects, hook: view.hook, pendingSignal: view.pendingSignal,
    lastRun, next: view.nextAt ? [view.nextAt] : [], attention: attentionOf(view.attention, lastRun, view.failureDetails), results: view.results, day: view.day, week: toWeek(view.week), stats: view.stats };
}

/** A directory row holds its own small set of facts, independent of the version shown in its window. */
function listedVersion(version: ListItem["latest"]): ListedVersion {
  return { ...version, when: whenOf(version.when) };
}

function fromListItem({ latest, live, nextAt, attention, ...item }: ListItem): ListedAutomation {
  return { ...item, latest: listedVersion(latest), live: live && listedVersion(live),
    next: nextAt ? [nextAt] : [], attention: attentionOf(attention, item.lastRun) };
}

/** Use the returned detail immediately when a person changes the automation in its window; how its last runs went is only on the row. */
export function listRowFromAutomation(automation: Automation, { recent }: Pick<ListedAutomation, "recent">): ListedAutomation {
  const { latest, live, lastEnabled: _, editApproval: _approval, editStatus: _status, folderProjects: _projects, lastRun, week, day, ...item } = automation;
  const version = (saved: Version): ListedVersion => ({
    when: saved.facts.when, timezone: saved.facts.limits.timezone,
    hasTasks: saved.facts.limits.tasksPerRun > 0, hasAi: saved.facts.ai.length > 0,
    hasDestinations: saved.facts.outside.length > 0, hasCondition: !!saved.docs.condition,
  });
  return { ...item, latest: version(latest), live: live && version(live), lastRun: lastRun ? {
    number: lastRun.number, state: lastRun.state, at: lastRun.at, lastAt: lastRun.lastAt,
    tasks: lastRun.tasks.map(({ id, title }) => ({ id, title })), httpStatus: lastRun.httpStatus,
  } : null, week: { operations: week.operations }, day, recent };
}

export function toList(list: z.infer<typeof automationProgramListResultSchema>, previous?: AutomationList): AutomationList {
  const { aiLimit, cursor } = list;
  if (previous && list.removed?.length === 0 && list.automations.length === 0)
    return { automations: previous.automations, aiLimit, cursor };
  const changed = list.automations.map(fromListItem);
  const rows = list.removed && previous
    ? new Map([...previous.automations.map(row => [row.id, row] as const), ...changed.map(row => [row.id, row] as const)])
    : null;
  for (const id of list.removed ?? []) rows?.delete(id);
  const automations = rows ? [...rows.values()].sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1))) : changed;
  return { automations, aiLimit, cursor };
}
