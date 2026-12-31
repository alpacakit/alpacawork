import { expect, test } from "vitest";
import { automationOperations, type AutomationVersion } from "@alpacawork/contract/automation-program";
import { listRowFromAutomation, toList, toPreview, toRunDetail, toVersion } from "../src/features/automations/adapt";
import { writtenEvent } from "../src/features/automations/data";
import { automation, serverPreview } from "./automation-fixture";

// The server's own answers, turned into what the screen draws.

test("directory deltas retain unchanged rows and remove deleted rows without aggregate counts", () => {
  const automations = ["A1", "A2", "A3"].map(id => listRowFromAutomation(automation({ id }), { recent: { by: "run", marks: [], running: false, asked: [] } }));
  const previous = { automations, aiLimit: null, cursor: "first" };
  const aiLimit = { calls: 200, until: "2026-11-28T00:00:00.000Z" };
  const zero = toList({ automations: [], aiLimit, removed: [], cursor: "zero" }, previous);
  expect(zero.automations).toBe(automations);
  expect([zero.cursor, zero.aiLimit]).toEqual(["zero", aiLimit]);
  const { next: _next, attention: _attention, latest, ...row } = automations[0]!;
  const version = { ...latest, when: { ...latest.when, on: latest.when.on.map(({ event, before }) => ({ event, before, where: {} })) } };
  const changed = toList({ automations: [{ ...row, latest: version, live: version, nextAt: null, attention: [], name: "Changed" }], aiLimit: null,
    removed: ["A2"], cursor: "next" }, zero);
  expect(changed.automations.map(({ id, name }) => [id, name])).toEqual([["A1", "Changed"], ["A3", "Morning"]]);
});

test("a version the coordinator saved says so, with the person's words it was asked in", () => {
  const facts = { when: { on: [{ event: "signal", before: false, where: null }], filter: null },
    limits: { perDay: 1, cooldownMinutes: 0, waitForPrevious: true, until: null, timeoutMinutes: 10, valueWithinSeconds: null, aiCallsPerDay: 20, tasksPerRun: 0, timezone: "UTC" }, ai: [], outside: [], directNetwork: false, coordinator: false } as AutomationVersion["facts"];
  const version = (savedBy: unknown) => toVersion({ digest: "sha256:" + "a".repeat(64), contractVersion: 1, savedAt: "2026-11-27T00:00:00.000Z", savedBy, files: [],
    facts, docs: { run: { summary: "s", body: "", params: [], returns: null, throws: [] }, condition: null }, parts: [], outsideEffects: [], sourceRequest: null, missingDestinations: [],
    preview: null });
  expect(version({ kind: "main", provider: "claude", conversationId: "c1", quote: "only from 3 on" }).savedBy).toEqual({ kind: "coordinator", name: null, request: "only from 3 on" });
  expect(version({ kind: "main", provider: "claude", conversationId: "c1" }).savedBy).toEqual({ kind: "coordinator", name: null, request: null });
  expect(version({ kind: "human" }).savedBy.kind).toBe("person");
  expect(version({ kind: "placement", placementId: "P1" }).savedBy.kind).toBe("agent");
});

test("a showing whose run failed after condition let it through is one where run was shown, with its error", () => {
  const failed = { ...serverPreview("s1", "passes", [], null, true), outcome: { state: "failed", summary: null, error: { code: null, message: "boom" } } };
  const shown = toPreview(failed as Parameters<typeof toPreview>[0]);
  expect([shown.ran, shown.outcome.error?.message]).toEqual([true, "boom"]);
});

test("what a person writes for a signal goes to the server as one signal holding it", () => {
  const signal = writtenEvent("signal", '{"result":"failed"}') as { kind: string; manual: boolean; count: number; items: { data: unknown; by: unknown }[] };
  expect([signal.kind, signal.manual, signal.count, signal.items[0]!.data, signal.items[0]!.by]).toEqual(["signal", true, 1, { result: "failed" }, { kind: "user" }]);
});

test("an AI row is said as a short judgement or as whom a task goes to only when the server read it used one way alone", () => {
  const facts = { when: { on: [{ event: "signal", before: false, where: null }], filter: null },
    limits: { perDay: 1, cooldownMinutes: 0, waitForPrevious: true, until: null, timeoutMinutes: 10, valueWithinSeconds: null, aiCallsPerDay: 20, tasksPerRun: 1, timezone: "UTC" }, outside: [], directNetwork: false, coordinator: false,
    ai: [{ name: "judge", agent: "claude", model: "haiku", effort: "low", purpose: null, uses: ["condition.agent.run"], costHint: null },
      { name: "summarizer", agent: "claude", model: "haiku", effort: "low", purpose: null, uses: ["run.agent.run"], costHint: null },
      { name: "coord", agent: "claude", model: "opus", effort: "high", purpose: null, uses: ["coordinator.run"], costHint: null },
      { name: "coordAndTask", agent: "codex", model: "sol", effort: "high", purpose: null, uses: ["coordinator.run", "tasks.request"], costHint: null },
      { name: "worker", agent: "codex", model: "sol", effort: "high", purpose: null, uses: ["tasks.createAndRequest"], costHint: null },
      { name: "both", agent: "codex", model: "sol", effort: "high", purpose: null, uses: ["condition.agent.run", "tasks.request"], costHint: null },
      { name: "bothAsk", agent: "claude", model: "haiku", effort: "low", purpose: null, uses: ["condition.agent.run", "run.agent.run"], costHint: null },
      { name: "legacy", agent: "claude", model: "haiku", effort: "low", purpose: null, uses: ["agent.run"], costHint: null },
      { name: "unread", agent: "codex", model: "sol", effort: "high", purpose: null, uses: null, costHint: null }] } as AutomationVersion["facts"];
  const shown = toVersion({ digest: "sha256:" + "a".repeat(64), contractVersion: 1, savedAt: "2026-11-27T00:00:00.000Z", savedBy: { kind: "main", provider: "claude", conversationId: "c1" },
    files: [], facts, docs: { run: { summary: "s", body: "", params: [], returns: null, throws: [] }, condition: null }, parts: [], missingDestinations: [],
    outsideEffects: [{ kind: "file", text: "Reads ~/.agents/skills" }], sourceRequest: { id: "m1", text: "only from 3 on" },
    preview: null } as AutomationVersion);
  expect(shown.facts.ai.map(row => [row.use ?? null, row.stage ?? null])).toEqual([
    ["agent", "condition"], ["agent", "run"], ["coordinator", "run"], [null, "run"], ["task", "run"], [null, "both"], ["agent", "both"], ["agent", null], [null, null],
  ]);
  // The person's words the coordinator was given, and what it does outside alpacawork.
  expect([shown.savedBy.request, shown.direct]).toEqual(["only from 3 on", [{ kind: "file", text: "Reads ~/.agents/skills" }]]);
});

test("aiPills labels each call by its purpose or a default label for the call, never by the author's alias, and merges identical pills by stage", async () => {
  const { i18n, startI18n } = await import("@alpacawork/i18n");
  startI18n(); await i18n.changeLanguage("en");
  const t = i18n.getFixedT("en", "automations") as never;
  const say = (key: string, options: Record<string, unknown>) =>
    (t as unknown as (key: string, options?: Record<string, unknown>) => string)(key, options);
  const { aiPills } = await import("../src/features/automations/words");
  const facts = (ai: {
    name: string | null; agent: string; model: string; effort: string; purpose: string | null;
    use?: "agent" | "coordinator" | "task"; stage?: "condition" | "run" | "both";
  }[]) => ({
    when: { on: [{ event: "signal" as const, before: false, where: {} }], filter: null },
    limits: { perDay: 1, cooldownMinutes: 0, waitForPrevious: true, until: null, timeoutMinutes: 10, valueWithinSeconds: null, aiCallsPerDay: 20, tasksPerRun: 1, timezone: "UTC" },
    outside: [], directNetwork: false,
    ai: ai.map(row => ({ ...row, costHint: null })),
  });
  const pills = aiPills(t, facts([
    { name: "first", agent: "claude", model: "haiku", effort: "low", purpose: null, use: "agent", stage: "condition" },
    { name: "first", agent: "claude", model: "haiku", effort: "low", purpose: "Pick rules", use: "agent", stage: "run" },
    { name: null, agent: "claude", model: "haiku", effort: "low", purpose: "Pick rules", use: "agent", stage: "run" },
    { name: "first", agent: "claude", model: "haiku", effort: "low", purpose: "Summarize", use: "agent", stage: "run" },
    { name: "second", agent: "codex", model: "sol", effort: "high", purpose: null, use: "task", stage: "run" },
    { name: "third", agent: "claude", model: "opus", effort: "high", purpose: null, use: "coordinator", stage: "run" },
    { name: "fourth", agent: "codex", model: "sol", effort: "high", purpose: null, use: "agent", stage: "both" },
    { name: "fifth", agent: "codex", model: "sol", effort: "medium", purpose: null, use: "agent" },
    { name: "sixth", agent: "claude", model: "sonnet", effort: "high", purpose: null },
  ]));
  expect(pills.condition).toEqual([say("ai.agent", { ai: "haiku(low)" }), say("ai.agent", { ai: "sol(high)" })]);
  expect(pills.run).toEqual([
    say("ai.purpose", { purpose: "Pick rules", ai: "haiku(low)" }),
    say("ai.purpose", { purpose: "Summarize", ai: "haiku(low)" }),
    say("ai.taskRequest", { ai: "sol(high)" }),
    say("ai.coordinator", { ai: "opus(high)" }),
    say("ai.agent", { ai: "sol(high)" }),
  ]);
  expect(pills.other).toEqual([say("ai.agent", { ai: "sol(medium)" })]);
  for (const label of [...pills.condition, ...pills.run, ...pills.other])
    for (const alias of ["first", "second", "third", "fourth", "fifth", "sixth"]) expect(label).not.toContain(alias);
});

test("aiPills says the current owner or default model for tasks.request with omitted ai", async () => {
  const { i18n, startI18n } = await import("@alpacawork/i18n");
  startI18n(); await i18n.changeLanguage("en");
  const t = i18n.getFixedT("en", "automations") as never;
  const say = (key: string, options: Record<string, unknown>) =>
    (t as unknown as (key: string, options?: Record<string, unknown>) => string)(key, options);
  const { aiPills } = await import("../src/features/automations/words");
  const row = (purpose: string | null, uses: ("tasks.request" | "tasks.createAndRequest")[]) => ({
    name: null, agent: "claude", model: "haiku", effort: "low", purpose, uses, costHint: null,
  });
  const shown = toVersion({
    digest: "sha256:" + "a".repeat(64), contractVersion: 4, savedAt: "2026-11-27T00:00:00.000Z", savedBy: { kind: "human" },
    files: [], parts: [], outsideEffects: [], sourceRequest: null, missingDestinations: [],
    facts: {
      when: { on: [{ event: "signal", before: false, where: null }], filter: null },
      limits: { perDay: 1, cooldownMinutes: 0, waitForPrevious: true, until: null, timeoutMinutes: 10, valueWithinSeconds: null, aiCallsPerDay: 20, tasksPerRun: 1, timezone: "UTC" },
      ai: [row(null, ["tasks.request"]), row("Follow up", ["tasks.request"]), row(null, ["tasks.createAndRequest"])],
      outside: [], directNetwork: false, coordinator: false,
    },
    docs: { run: { summary: "s", body: "", params: [], returns: null, throws: [] }, condition: null },
    preview: null,
  });
  const owner = say("ai.ownerOrDefault", { ai: "haiku(low)" });
  expect(aiPills(t, shown.facts).run).toEqual([
    say("ai.taskRequest", { ai: owner }),
    say("ai.purpose", { purpose: "Follow up", ai: owner }),
    say("ai.taskRequest", { ai: "haiku(low)" }),
  ]);
});

test("the AI daily limit keeps the configured value whether AI runs in condition, in run, or only makes tasks", async () => {
  const { i18n, startI18n } = await import("@alpacawork/i18n");
  startI18n(); await i18n.changeLanguage("en");
  const t = i18n.getFixedT("en", "automations");
  const { limitItems } = await import("../src/features/automations/words");
  const facts = (ai: { name: string; agent: string; model: string; effort: string; purpose: null; use?: "agent" | "task"; stage?: "condition" | "run" | "both"; costHint: null }[]) => ({
    when: { on: [{ event: "signal" as const, before: false, where: {} }], filter: null },
    limits: { perDay: 10, cooldownMinutes: 0, waitForPrevious: true, until: null, timeoutMinutes: 10, valueWithinSeconds: null, aiCallsPerDay: 12, tasksPerRun: 0, timezone: "UTC" },
    ai, outside: [], directNetwork: false,
  });
  const cases = [
    [{ name: "worker", agent: "claude", model: "opus", effort: "high", purpose: null, use: "task" as const, stage: "run" as const, costHint: null }],
    [{ name: "asker", agent: "claude", model: "haiku", effort: "low", purpose: null, use: "agent" as const, stage: "run" as const, costHint: null }],
    [{ name: "shared", agent: "claude", model: "haiku", effort: "low", purpose: null, use: "agent" as const, stage: "both" as const, costHint: null }],
  ];
  for (const ai of cases)
    expect(limitItems(t as never, facts(ai)).filter(item => item.key === "aiCallsPerDay"))
      .toEqual([{ key: "aiCallsPerDay", label: t("limits.label.aiCallsPerDay"), value: t("limits.perDay", { count: 12 }) }]);
});

test("the server's reason kinds are said in words, a limit naming the operation whose limit it met", async () => {
  const { i18n, startI18n } = await import("@alpacawork/i18n");
  startI18n(); await i18n.changeLanguage("en");
  const t = i18n.getFixedT("en", "automations") as never;
  const { reasonText } = await import("../src/features/automations/words");
  expect([
    reasonText(t, { reasonKind: "limit:tasks.create", reasonText: null }),
    reasonText(t, { reasonKind: "limit:tasks.createAndRequest", reasonText: null }),
    reasonText(t, { reasonKind: "limit:tasks.request", reasonText: null }),
    reasonText(t, { reasonKind: "limit:destinations.send", reasonText: null }),
    reasonText(t, { reasonKind: "timeout", reasonText: "The automation exceeded its time limit" }),
    reasonText(t, { reasonKind: "previous_task_active", reasonText: "T12" }),
  ]).toEqual([
    "Reached the limit of tasks one run may make",
    "Reached the limit of tasks one run may make",
    "Reached the limit of tasks one run may make",
    "Reached the limit of destinations.send",
    "Stopped at its time limit",
    "The previous task T12 was not over yet",
  ]);
});

test("what becomes of a run while the previous task is not over is said either way, and only where a task can be left", async () => {
  const { i18n, startI18n } = await import("@alpacawork/i18n");
  startI18n(); await i18n.changeLanguage("en");
  const t = i18n.getFixedT("en", "automations");
  const { limitItems } = await import("../src/features/automations/words");
  const said = (event: "schedule" | "signal", limits: { waitForPrevious: boolean; tasksPerRun?: number; valueWithinSeconds?: number }) => limitItems(t, {
    when: { on: [{ event, before: false, where: {} }], filter: null },
    limits: { perDay: 1, cooldownMinutes: 0, until: null, timeoutMinutes: 10, valueWithinSeconds: null, aiCallsPerDay: 20, tasksPerRun: 1, timezone: "UTC", ...limits },
  }).find(({ key }) => key === "waitForPrevious")?.value;
  expect(said("schedule", { waitForPrevious: true })).toBe("Skip the run");
  expect(said("signal", { waitForPrevious: true })).toBe("Wait until it is over");
  expect(said("schedule", { waitForPrevious: false })).toBe("Run anyway");
  expect(said("schedule", { waitForPrevious: true, tasksPerRun: 0 })).toBeUndefined();
  expect(said("schedule", { waitForPrevious: false, valueWithinSeconds: 30 })).toBeUndefined();
});

test("an operation's target is said in the person's words: a destination by name and host, never a showing's own task number; a read is a read", async () => {
  const { i18n, startI18n } = await import("@alpacawork/i18n");
  startI18n(); await i18n.changeLanguage("en");
  const t = i18n.getFixedT("en", "automations") as never;
  const { operationText } = await import("../src/features/automations/words");
  const run = toRunDetail("A6", { event: null, tasks: [], run: {
    number: 1, version: 1, digest: "sha256:" + "a".repeat(64), activationRevision: null, event: { kind: "signal", action: null, ref: "s1", manual: false }, startedBy: null, mode: "live", state: "failed",
    phase: null, at: "2026-11-27T00:00:00.000Z", lastAt: "2026-11-27T00:00:00.000Z", startedAt: null, phaseStartedAt: null, runStartedAt: null, finishedAt: null, count: 1,
    reasonKind: "temporary", reason: null, condition: null, summary: null, report: null, notify: false, delivery: null, error: { code: "temporary", message: null, file: null, line: null }, output: [],
    operations: [
      { ordinal: 1, at: "2026-11-27T00:00:00.000Z", durationMs: 1, taskState: null, outcome: "done", name: "destinations.get", target: { name: "status", host: "status.example.com" }, input: {}, replaced: false, result: { status: 200 }, code: null, usage: null },
      { ordinal: 2, at: "2026-11-27T00:00:00.000Z", durationMs: 1, taskState: null, outcome: "done", name: "tasks.comment", target: { task: "preview-1" }, input: {}, replaced: true, result: null, code: null, usage: null },
      { ordinal: 3, at: "2026-11-27T00:00:00.000Z", durationMs: 1, taskState: null, outcome: "failed", name: "destinations.send", target: { name: "ledger", host: "hooks.receiver.test" }, input: {}, replaced: false, result: { status: 500 }, code: "temporary", usage: null },
    ] } } as never);
  expect(run.operations.map(operation => operationText(t, operation))).toEqual(["Read status (status.example.com)", "Add a note to the new task",
    "Could not send to ledger (hooks.receiver.test): The destination responded with HTTP 500"]);
  const { reasonText } = await import("../src/features/automations/words");
  expect(reasonText(t, run)).toBe("The destination responded with HTTP 500");
});

test("task write operations render human-readable text for live, preview, and failed outcomes without raw operation names", async () => {
  const { i18n, startI18n } = await import("@alpacawork/i18n");
  startI18n(); await i18n.changeLanguage("en");
  const t = i18n.getFixedT("en", "automations") as never;
  const { operationText } = await import("../src/features/automations/words");
  const facts = {
    when: { on: [{ event: "signal" as const, before: false, where: {} }], filter: null },
    limits: { perDay: 1, cooldownMinutes: 0, waitForPrevious: true, until: null, timeoutMinutes: 10, valueWithinSeconds: null, aiCallsPerDay: 20, tasksPerRun: 2, timezone: "UTC" },
    ai: [{ name: "worker", agent: "codex", model: "sol", effort: "high", purpose: null, use: "task" as const, stage: "run" as const, costHint: null }],
    outside: [], directNetwork: false,
  };
  const cases = [
    { name: "tasks.createAndRequest", target: null, input: { title: "Audit" }, replaced: true, result: null, code: null, usage: null },
    { name: "tasks.createAndRequest", target: "T4", input: { title: "Audit" }, replaced: false, result: { taskId: "T4" }, code: null, usage: null },
    { name: "tasks.request", target: null, input: { ai: "worker" }, replaced: true, result: null, code: null, usage: null },
    { name: "tasks.request", target: "T7", input: {}, replaced: true, result: null, code: null, usage: null },
    { name: "tasks.request", target: "T7", input: { ai: "worker" }, replaced: false, result: { taskId: "T7" }, code: null, usage: null },
    { name: "tasks.request", target: "T7", input: {}, replaced: false, result: null, code: "conflict", failed: true, usage: null },
    { name: "tasks.stop", target: null, input: {}, replaced: true, result: null, code: null, usage: null },
    { name: "tasks.stop", target: "T7", input: {}, replaced: true, result: null, code: null, usage: null },
    { name: "tasks.stop", target: "T7", input: {}, replaced: false, result: { taskId: "T7" }, code: null, usage: null },
    { name: "tasks.stop", target: "T7", input: {}, replaced: false, result: null, code: "conflict", failed: true, usage: null },
  ];
  const lines = cases.map(op => operationText(t, op, facts));
  expect(lines).toEqual([
    "Create task \"Audit\" and assign to AI",
    "Created task T4 and assigned to AI",
    "Assign the new task to sol(high)",
    "Send a request to T7",
    "Sent a request to T7 (sol(high))",
    "Could not send a request to T7: The task could not accept this action in its current state",
    "Stop the new task",
    "Stop task T7",
    "Stopped task T7",
    "Could not stop task T7: The task could not accept this action in its current state",
  ]);
  for (const line of lines) {
    expect(line).not.toMatch(/tasks\.(create|createAndRequest|request|stop)/);
  }
});

test("every kind of write reads as a plan and as a failure, never by its internal name", async () => {
  const { i18n, startI18n } = await import("@alpacawork/i18n");
  startI18n(); await i18n.changeLanguage("en");
  const t = i18n.getFixedT("en", "automations") as never;
  const { operationText } = await import("../src/features/automations/words");
  const planned = (name: string, failed = false) => ({ name, target: name.startsWith("tasks.") ? "T7" : "hook", input: { title: "Audit" },
    replaced: true, result: null, code: null, failed, usage: null });
  for (const name of Object.entries(automationOperations).filter(([, spec]) => spec.write).map(([name]) => name)) {
    expect(operationText(t, planned(name)), name).not.toContain(name);
    expect(operationText(t, planned(name, true)), name).toMatch(/^Could not /);
  }
  expect(operationText(t, planned("coordinator.run"))).toBe("Run the coordinator, which creates and requests tasks as needed");
});
