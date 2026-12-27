import { queryClient } from "../src/data/query-client";
import { listRowFromAutomation } from "../src/features/automations/adapt";
import { madeTasksKey } from "../src/features/automations/data";
import type { Automation, AutomationList, Doc, Run, Version } from "../src/features/automations/shape";
import type { screenData } from "./fixtures";

const doc = (summary: string): Doc => ({ summary, body: "", params: [], returns: null, throws: [] });

/** One version: a program run by a signal, up to 10 a day, asking an AI for a task. */
export const version = (extra: Partial<Version> = {}): Version => ({
  digest: "sha256:" + "a".repeat(64), contractVersion: 1, savedAt: "2026-11-27T05:00:00.000Z",
  savedBy: { kind: "coordinator", name: null, request: "only from 3 on" },
  files: [{ path: "main.ts", bytes: 400 }],
  facts: { when: { on: [{ event: "signal", where: {} }], filter: null },
    limits: { perDay: 10, cooldownMinutes: 0, waitForPrevious: true, until: null, timeoutMinutes: 10, aiCallsPerDay: 20, tasksPerRun: 1, timezone: "UTC" },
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
    id: "A2", project: "P1", name: "Morning", builtin: null,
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
  reasonKind: null, reasonText: null, error: null, startedAt: null, endedAt: null, tasks: [], httpStatus: null, ...extra,
});

export const listOf = (automations: Automation[], aiLimit: AutomationList["aiLimit"] = null) => ({ automations, aiLimit });

/** Puts the directory and each automation window's separate reads in the cache. */
export function seedAutomations(data: ReturnType<typeof screenData>, list: ReturnType<typeof listOf>, runs: Record<string, Run[]> = {}, more = false) {
  queryClient.setQueryData(["automations", data.info.root, data.info.automationsVersion],
    { ...list, automations: list.automations.map(listRowFromAutomation) });
  for (const one of list.automations) seedOne(data, one);
  for (const [id, each] of Object.entries(runs)) queryClient.setQueryData(["automation-runs", data.info.root, id, data.info.automationsVersion, madeTasksKey(data.tasks, id)], { runs: each, more });
}

/** Puts the runs of several automations where the reads that ask the server for `ask` find them, such as `limit=50`. */
export function seedAllRuns(data: ReturnType<typeof screenData>, ask: string, runs: Run[], ranLast = [...new Set(runs.map(run => run.automationId))]) {
  queryClient.setQueryData(["automation-runs", data.info.root, "all", ask, data.info.automationsVersion, madeTasksKey(data.tasks, null)], { runs, ranLast });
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
