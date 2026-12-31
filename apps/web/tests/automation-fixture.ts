import { CHANGE_HISTORY_SCOPE_KEYS, type ChangeHistoryScope, type HistoryEntry } from "@alpacawork/contract";
import { queryClient } from "../src/data/query-client";
import { changeHistoryKey } from "../src/data/resources";
import { listRowFromAutomation } from "../src/features/automations/adapt";
import { madeTasksKey, type LatestResults, type RunWork } from "../src/features/automations/data";
import { localDay, type LatestResult, type Result } from "../src/features/automations/results";
import type { Automation, AutomationList, Doc, ListedAutomation, Run, RunDetail, Version } from "../src/features/automations/shape";
import type { screenData } from "./fixtures";

const doc = (summary: string): Doc => ({ summary, body: "", params: [], returns: null, throws: [] });

/** One version: a program run by a signal, up to 10 a day, asking an AI for a task. */
export const version = (extra: Partial<Version> = {}): Version => ({
  digest: "sha256:" + "a".repeat(64), contractVersion: 1, savedAt: "2026-11-27T05:00:00.000Z",
  savedBy: { kind: "coordinator", name: null, request: "only from 3 on" },
  files: [{ path: "main.ts", bytes: 400 }],
  facts: { when: { on: [{ event: "signal", before: false, where: {} }], filter: null },
    limits: { perDay: 10, cooldownMinutes: 0, waitForPrevious: true, until: null, timeoutMinutes: 10, valueWithinSeconds: null, aiCallsPerDay: 20, tasksPerRun: 1, timezone: "UTC" },
    ai: [{ name: "worker", agent: "claude", model: "opus", effort: "high", purpose: null, use: "task", costHint: null }], outside: [] },
  docs: { run: doc("Counts the waiting tasks and asks for one summary task"), condition: null },
  parts: [], direct: [],
  preview: null, ...extra,
});

/** One automation as the server lists it: on, running the version above, asking for nothing, unless told otherwise. */
export const automation = (extra: Partial<Automation> = {}): Automation => {
  const latest = extra.latest ?? version();
  const live = extra.live === undefined ? latest : extra.live;
  return {
    id: "A2", project: "P1", name: "Morning",
    editApproval: { setting: null, effective: "manual", source: { kind: "global" }, inherited: { value: "manual", source: { kind: "global" } } },
    editStatus: { state: "applied", by: "person" },
    enabled: true, disabledReason: null, hash: "h".repeat(64),
    latest, live, lastEnabled: live ?? null, awaitingEnable: false, everEnabled: true, needsBeforeEnable: false, folderProjects: [], hook: { exists: false }, pendingSignal: null, lastRun: null, next: [],
    attention: [], results: { choice: "urgent", unread: 0, latest: null }, day: { arrivals: 0, done: 0, failed: 0, skipped: 0, tasks: 0 }, week: { matched: 0, started: 0, done: 0, failed: 0, stopped: 0, skipped: 0, skippedBy: [], busiestDay: 0, operations: [] }, stats: { calls: 0, durationMs: 0, tokens: 0 }, ...extra,
  };
};

/** One run: done, having made no task, unless told otherwise. */
export const run = (number: number, extra: Partial<Run> = {}): Run => ({
  automationId: "A2", number, version: 1, at: "2026-11-27T00:00:00.000Z", lastAt: "2026-11-27T00:00:00.000Z",
  kind: "real", state: "done", phase: null,
  event: { kind: "signal", action: null, ref: `s${number}`, manual: false }, digest: "sha256:" + "a".repeat(64), condition: null, summary: "Did it", notify: false,
  reasonKind: null, reasonText: null, error: null, startedAt: null, endedAt: null, tasks: [], httpStatus: null, triggerTask: null, recoveredAt: null, passed: null, ...extra,
});

/** What reading one run whole adds to it. */
export const runWhole = (one: Run, extra: Partial<RunDetail> = {}): RunDetail => ({
  ...one, event: { ...one.event, fields: [] }, runStartedAt: null, operations: [], report: null, output: null, received: undefined, returned: undefined, newer: null, older: null, ...extra,
});

export const listOf = (automations: Automation[], aiLimit: AutomationList["aiLimit"] = null) => ({ automations, aiLimit });

/** Puts the directory and each automation window's separate reads in the cache. */
export function seedAutomations(data: ReturnType<typeof screenData>, list: ReturnType<typeof listOf>, runs: Record<string, Run[]> = {}, recent: Record<string, NonNullable<ListedAutomation["recent"]>> = {}) {
  queryClient.setQueryData(["automations", data.info.root, data.info.automationsVersion],
    { ...list, automations: list.automations.map(one => listRowFromAutomation(one, { recent: recent[one.id] ?? { by: "run", marks: [], running: false, asked: [] } })) });
  for (const one of list.automations) seedOne(data, one);
  for (const [id, each] of Object.entries(runs)) seedResults(data, { automation: id }, each.map(one => result(one)), id);
}

/** What one run came to, standing for itself alone unless told otherwise. */
export const result = (one: Run, extra: Partial<Result> = {}): Result => ({
  automationId: one.automationId, run: one, runs: [[one.number, one.at]], count: 1, alike: true, received: null, followed: one.tasks.map(task => task.id), reported: null, deliverables: [], usualMs: null,
  outcome: one.state === "waiting" || one.state === "running" ? "active" : one.state === "done" ? one.tasks.length || one.notify ? "result" : "quiet" : one.state, ...extra,
});

/** Puts what runs came to, newest first, where the reads that ask the server for `ask` find it: of one automation, or of all. */
export function seedResults(data: ReturnType<typeof screenData>, ask: Record<string, string>, rows: Result[], automation: string | null = null, nextCursor: string | null = null) {
  const params = new URLSearchParams({ ...ask, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }).toString();
  const dayOf = (each: Result) => localDay(Date.parse(each.run.at));
  const days = [...new Set(rows.map(dayOf))].map(day => ({ day, from: day, rows: rows.filter(each => dayOf(each) === day) }));
  const count = (outcome?: string) => rows.filter(each => !outcome || each.outcome === outcome).reduce((sum, each) => sum + each.count, 0);
  queryClient.setQueryData(["automation-runs", data.info.root, "results", params], { pageParams: [null], pages: [{ days, nextCursor, asked: ask,
    counts: { all: count(), result: count("result"), failed: count("failed") }, moved: `${data.info.automationsVersion} ${madeTasksKey(data.tasks, automation)}` }] });
}

/** Puts what each automation last came to, the one that ran last first, where the reads that ask the server for `ask` find it. */
export function seedLatest(data: ReturnType<typeof screenData>, ask: Record<string, string>, results: (Result & Partial<LatestResult>)[]) {
  queryClient.setQueryData(["automation-runs", data.info.root, "latest", new URLSearchParams(ask).toString(), data.info.automationsVersion, madeTasksKey(data.tasks, null)],
    { results: results.map(each => ({ running: false, ...each })), asked: ask } satisfies LatestResults);
}

/** Puts one run, read whole, where its page reads it. */
export function seedRunWhole(data: ReturnType<typeof screenData>, one: RunDetail) {
  queryClient.setQueryData(["automation-run", data.info.root, one.automationId, one.number, `${data.info.automationsVersion} ${madeTasksKey(data.tasks, one.automationId)}`], one);
}

/** Puts what the tasks of a run say, made and changed where the page of the run reads it. */
export function seedRunWork(data: ReturnType<typeof screenData>, automationId: string, number: number, tasks: RunWork[], changes: HistoryEntry[] = []) {
  const scope: ChangeHistoryScope = { madeBy: automationId, madeByRun: number };
  queryClient.setQueryData([...changeHistoryKey, data.info.root, null, null, ...CHANGE_HISTORY_SCOPE_KEYS.map(key => scope[key] ?? null), "", null],
    { pages: [{ entries: changes, nextBefore: null, through: null, asked: scope }], pageParams: [undefined] });
  queryClient.setQueryData(["automation-run-work", data.info.root, automationId, number, `${data.info.automationsVersion} ${madeTasksKey(data.tasks, automationId)}`], { tasks });
}

/** Puts one automation, read whole, where its window reads it. */
export function seedOne(data: ReturnType<typeof screenData>, one: Automation) {
  queryClient.setQueryData(["automation", data.info.root, one.id, data.info.automationsVersion, madeTasksKey(data.tasks, one.id)], one);
}

export const serverCandidate = (ref: string) => ({
  kind: "signal", ref, at: "2026-11-27T00:37:00.000Z", title: "service: api", fields: [["service", "api"]], hasMore: false,
});

/** A showing as the server answers it: `condition` alone, or with what `run` would do. */
export const serverPreview = (ref: string, reason: string, intents: unknown[] = [], summary: string | null = null, ran = summary !== null) => ({
  hash: `p-${ref}${intents.length ? "-run" : ""}`, condition: { run: true, reason }, ran, intents, judgments: [],
  outcome: { state: "done", summary, error: null } });

/** A run as the server answers it. */
export const serverRun = (number: number, mode: "live" | "trial" = "live") => ({ number, version: 1, digest: "a".repeat(64), activationRevision: null,
  event: { kind: "signal", action: null, ref: `s${number}`, manual: false }, startedBy: null, mode, state: "done", phase: null, at: "2026-11-27T01:00:00.000Z", lastAt: "2026-11-27T01:00:00.000Z",
  startedAt: null, phaseStartedAt: null, runStartedAt: null, finishedAt: null, count: 1, reasonKind: null, reason: null, condition: null, summary: "did it",
  report: null, notify: false, delivery: null, error: null, operations: [], output: [] });
