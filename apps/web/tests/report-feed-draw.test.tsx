import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { startI18n } from "@alpacawork/i18n";
import { ReportFeed } from "../src/features/reader/ReportFeed";
import { useInboxStore } from "../src/features/inbox/state";
import { queryClient } from "../src/data/query-client";
import { readQuery } from "../src/data/read-model";
import { requestOlder } from "../src/data/read-demand";
import { indexKey, receivePatch, resources } from "../src/data/resources";
import { serverPatch } from "./receipt-fixture";
import { turnResources } from "../src/data/turns";
import { LiveReaderPeopleContext, useLiveReaderPeople } from "../src/data/queries";
import * as historyRows from "../src/domain/history-rows";
import * as historyTurns from "../src/domain/history-turns";
import { historyCursor } from "@alpacawork/contract";
import { eventKey } from "../src/domain/history";
import { useViewStore } from "../src/state/view-store";
import { snapshotJson } from "./conversation-fixture";
import { decideItem, dto, historyFixture, indexOf, questionFixture, run, screenData, taskFixture, TestWorkspace, tree, userBall } from "./fixtures";

// A deferred render that never ends, as under a stream of live updates that each begin it again: a value deferred from
// an initial one stays at that initial one.
vi.mock("react", async (actual) => {
  const react = await actual<typeof import("react")>();
  return { ...react, useDeferredValue: <T,>(value: T, initial?: T) => (initial === undefined ? value : initial) };
});

beforeAll(() => startI18n());
afterEach(() => { cleanup(); queryClient.clear(); useViewStore.setState({ event: null, image: null }); useInboxStore.setState(useInboxStore.getInitialState()); vi.useRealTimers(); vi.restoreAllMocks(); });

test("opening a held History shows its content without a loading placeholder even when deferred rendering is busy", () => {
  vi.useFakeTimers();
  const value = tree({ tasks: [dto()] });
  const data = screenData(value);
  queryClient.setQueryData(indexKey, indexOf(value));
  queryClient.setQueryData(resources.history(value.root, "T1").queryKey, { pages: [{ events: [], nextBefore: null, live: null }], pageParams: [null] } as never);
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));
  render(<TestWorkspace data={{ ...data, seed: () => {} }}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  expect(document.querySelector("[data-report-feed][data-history-exhausted]")).not.toBeNull();
  expect(document.querySelector('[data-skeleton="reports"]')).toBeNull();
});

test("a long single turn shows its newest records before drawing the rest", async () => {
  vi.useFakeTimers();
  const value = tree({ tasks: [dto()] });
  const data = screenData(value);
  const events = historyFixture(Array.from({ length: 50 }, (_, index) => ({
    id: `L${index}`,
    kind: "comment",
    at: new Date(Date.UTC(2026, 8, 24, 10, 0, 50 - index)).toISOString(),
    title: `Record ${index}`,
    turn: { key: "long-turn", part: "notice" },
  })));
  queryClient.setQueryData(indexKey, indexOf(value));
  queryClient.setQueryData(resources.history(value.root, "T1").queryKey, { pages: [{ events, nextBefore: null, live: null }], pageParams: [null] });
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));
  render(<TestWorkspace data={{ ...data, seed: () => {} }}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);

  const row = (id: string) => document.querySelector(`[data-report-key="log:T1:${id}"]`);
  // Advance in small increments so the first draw and the frame that yields to it stay separate.
  for (let elapsed = 0; !row("L0") && elapsed < 1000; elapsed += 5) {
    await act(() => vi.advanceTimersByTimeAsync(5));
  }
  expect(row("L0")).not.toBeNull();
  expect(row("L49")).toBeNull();
  for (let step = 0; step < 4; step++) await act(() => vi.advanceTimersByTimeAsync(25));
  expect(row("L49")).not.toBeNull();
});

test("a long History mounts remaining rows in chunks without re-rendering mounted rows across chunks or unrelated refetches", async () => {
  vi.useFakeTimers();
  const renders = new Map<string, number>();
  const actualClosedSaysAll = historyRows.closedSaysAll;
  vi.spyOn(historyRows, "closedSaysAll").mockImplementation((row, ...rest) => {
    renders.set(row.key, (renders.get(row.key) ?? 0) + 1);
    return actualClosedSaysAll(row, ...rest);
  });

  const value = tree({ tasks: [dto({ id: "T1" }), dto({ id: "T2" })] });
  const data = screenData(value);
  const events = historyFixture(Array.from({ length: 60 }, (_, index) => ({
    id: `L${index}`,
    kind: "comment",
    at: new Date(Date.UTC(2026, 8, 24, 10, 0, 60 - index)).toISOString(),
    title: `Record ${index}`,
    summary: `Detailed body for record ${index}`,
    turn: { key: `turn-${Math.floor(index / 10)}`, part: "notice" },
  })));
  queryClient.setQueryData(indexKey, indexOf(value));
  queryClient.setQueryData(resources.history(value.root, "T1").queryKey, { pages: [{ events, nextBefore: null, live: null }], pageParams: [null] });
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));

  const onFollow = () => {};
  const workspaceData = { ...data, seed: () => {} };
  const view = render(<TestWorkspace data={workspaceData}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={onFollow} /></TestWorkspace>);
  const row = (index: number) => document.querySelector(`[data-report-key="log:T1:L${index}"]`);
  const mountedCount = () => document.querySelectorAll("li[data-report-key]").length;

  for (let elapsed = 0; !row(0) && elapsed < 1000; elapsed += 5) {
    await act(() => vi.advanceTimersByTimeAsync(5));
  }
  expect(mountedCount()).toBe(18);
  expect(row(17)).not.toBeNull();
  expect(row(18)).toBeNull();
  expect(row(59)).toBeNull();

  // First chunk after initial paint advances by one chunk instead of mounting all remaining rows in a single commit.
  await act(() => vi.advanceTimersByTimeAsync(20));
  expect(mountedCount()).toBe(34);
  expect(row(33)).not.toBeNull();
  expect(row(34)).toBeNull();
  expect(row(59)).toBeNull();

  // Remaining chunks finish mounting all 60 rows across subsequent frames.
  for (let step = 0; step < 4; step++) await act(() => vi.advanceTimersByTimeAsync(25));
  expect(mountedCount()).toBe(60);
  expect(row(59)).not.toBeNull();

  // Every row mounted exactly once across all staging commits.
  for (let i = 0; i < 60; i++) {
    expect(renders.get(`log:T1:L${i}`)).toBe(1);
  }

  // Task refetch with fresh array references for unchanged files/questions and unrelated metadata must not re-render rows.
  const refetchedTask = { ...data.tasks[0]!, hash: "next-hash", files: [], questions: [] };
  view.rerender(<TestWorkspace data={workspaceData}><ReportFeed task={refetchedTask} people={data.people} onFollow={onFollow} /></TestWorkspace>);
  for (let i = 0; i < 60; i++) {
    expect(renders.get(`log:T1:L${i}`)).toBe(1);
  }

  // Opening one row re-renders only that row, leaving the other 59 untouched.
  const button = row(0)!.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
  fireEvent.click(button);
  expect(renders.get("log:T1:L0")).toBe(2);
  for (let i = 1; i < 60; i++) {
    expect(renders.get(`log:T1:L${i}`)).toBe(1);
  }
});

test("opening a long History with a target event mounts all rows immediately without staging", () => {
  vi.useFakeTimers();
  const value = tree({ tasks: [dto()] });
  const data = screenData(value);
  const events = historyFixture(Array.from({ length: 60 }, (_, index) => ({
    id: `L${index}`,
    kind: "comment",
    at: new Date(Date.UTC(2026, 8, 24, 10, 0, 60 - index)).toISOString(),
    title: `Record ${index}`,
    turn: { key: "long-turn", part: "notice" },
  })));
  queryClient.setQueryData(indexKey, indexOf(value));
  queryClient.setQueryData(resources.history(value.root, "T1").queryKey, { pages: [{ events, nextBefore: null, live: null }], pageParams: [null] });
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));
  useViewStore.setState({ event: "log:T1:L59" });

  render(<TestWorkspace data={{ ...data, seed: () => {} }}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  expect(document.querySelector('[data-report-key="log:T1:L59"]')).not.toBeNull();
  expect(document.querySelectorAll("li[data-report-key]").length).toBe(60);
});

test("opening an already-mounted row (including a question interleaved with notices in the same turn) during staged mounting does not flush all remaining rows", async () => {
  vi.useFakeTimers();
  const value = tree({ tasks: [dto()] });
  const data = screenData(value);
  // Mix a visible question (Q1, newest) with 59 notices in the same turn so `turnRail` interleaves asks and above by time.
  const events = historyFixture([
    {
      id: "Q1",
      kind: "question",
      at: new Date(Date.UTC(2026, 8, 24, 10, 1, 5)).toISOString(),
      title: "Proceed with staging?",
      summary: "Extra question details",
      askedTo: "user",
      turn: { key: "mixed-turn", part: "ask" },
    },
    ...Array.from({ length: 59 }, (_, index) => ({
      id: `L${index}`,
      kind: "comment" as const,
      at: new Date(Date.UTC(2026, 8, 24, 10, 0, 59 - index)).toISOString(),
      title: `Record ${index}`,
      summary: `Detailed body for record ${index}`,
      turn: { key: "mixed-turn", part: "notice" as const },
    })),
  ]);
  queryClient.setQueryData(indexKey, indexOf(value));
  queryClient.setQueryData(resources.history(value.root, "T1").queryKey, { pages: [{ events, nextBefore: null, live: null }], pageParams: [null] });
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));

  const qKey = eventKey(events[0]!);
  render(<TestWorkspace data={{ ...data, seed: () => {} }}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  for (let elapsed = 0; !document.querySelector(`[data-report-key="${qKey}"]`) && elapsed < 1000; elapsed += 5) {
    await act(() => vi.advanceTimersByTimeAsync(5));
  }
  expect(document.querySelectorAll("li[data-report-key]").length).toBe(18);

  // Toggling the already-mounted question writes `event` in view-store when reopened, and must keep staged mounting intact.
  const button = document.querySelector<HTMLButtonElement>(`[data-report-key="${qKey}"] button[aria-expanded]`)!;
  if (button.getAttribute("aria-expanded") === "true") fireEvent.click(button);
  fireEvent.click(button);
  expect(useViewStore.getState().event).toBe(qKey);
  expect(document.querySelectorAll("li[data-report-key]").length).toBe(18);
});

test("opening the 18th visible row in an idle live turn (no working runs) does not flush all remaining staged rows", async () => {
  vi.useFakeTimers();
  const value = tree({ tasks: [dto()] });
  const data = screenData(value);
  // Include a question so the idle live turn is selected as `liveTurn` (and therefore `placed`) even with no working runs.
  const events = historyFixture([
    {
      id: "Q0",
      kind: "question" as const,
      at: new Date(Date.UTC(2026, 8, 24, 10, 1, 5)).toISOString(),
      title: "Idle live turn question?",
      summary: "Question body",
      askedTo: "user",
      turn: { key: "idle-live-turn", part: "ask" as const },
    },
    ...Array.from({ length: 59 }, (_, index) => ({
      id: `L${index}`,
      kind: "comment" as const,
      at: new Date(Date.UTC(2026, 8, 24, 10, 0, 59 - index)).toISOString(),
      title: `Record ${index}`,
      summary: `Detailed body for record ${index}`,
      turn: { key: "idle-live-turn", part: "notice" as const },
    })),
  ]);
  queryClient.setQueryData(indexKey, indexOf(value));
  queryClient.setQueryData(resources.history(value.root, "T1").queryKey, {
    pages: [{
      events,
      nextBefore: null, live: null,
      turns: {
        "idle-live-turn": {
          number: 1,
          from: new Date(Date.UTC(2026, 8, 24, 9, 59, 0)).toISOString(),
          to: null,
          seats: 0,
          tokens: null,
          version: "v1",
          live: true,
          reasons: [],
        },
      },
    }],
    pageParams: [null],
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));

  render(<TestWorkspace data={{ ...data, seed: () => {} }}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  for (let elapsed = 0; !document.querySelector('[data-report-key="log:T1:L16"]') && elapsed < 1000; elapsed += 5) {
    await act(() => vi.advanceTimersByTimeAsync(5));
  }
  expect(document.querySelectorAll("li[data-report-key]").length).toBe(18);

  // Opening the 18th (last visible) row in the first staged slice must not flush the remaining 42 rows.
  const button = document.querySelector<HTMLButtonElement>('[data-report-key="log:T1:L16"] button[aria-expanded]')!;
  fireEvent.click(button);
  expect(useViewStore.getState().event).toBe("log:T1:L16");
  expect(document.querySelectorAll("li[data-report-key]").length).toBe(18);
});

test("toggling a History row updates only that row without re-rendering day or turn sections", () => {
  const rowRenders = new Map<string, number>();
  const actualClosedSaysAll = historyRows.closedSaysAll;
  vi.spyOn(historyRows, "closedSaysAll").mockImplementation((row, ...rest) => {
    rowRenders.set(row.key, (rowRenders.get(row.key) ?? 0) + 1);
    return actualClosedSaysAll(row, ...rest);
  });
  let turnSectionRenders = 0;
  const actualTurnEnd = historyTurns.turnEnd;
  vi.spyOn(historyTurns, "turnEnd").mockImplementation(turn => {
    turnSectionRenders++;
    return actualTurnEnd(turn);
  });

  const value = tree({ tasks: [dto()] });
  const data = screenData(value);
  const events = historyFixture([
    { id: "L0", kind: "comment", at: "2026-09-25T10:00:00.000Z", title: "Day 2 turn A", summary: "Body A", turn: { key: "turn-a", part: "notice" } },
    { id: "L1", kind: "comment", at: "2026-09-25T09:00:00.000Z", title: "Day 2 turn B", summary: "Body B", turn: { key: "turn-b", part: "notice" } },
    { id: "L2", kind: "comment", at: "2026-09-24T10:00:00.000Z", title: "Day 1 turn C", summary: "Body C", turn: { key: "turn-c", part: "notice" } },
    { id: "L3", kind: "comment", at: "2026-09-24T09:00:00.000Z", title: "Day 1 turn D", summary: "Body D", turn: { key: "turn-d", part: "notice" } },
  ]);
  queryClient.setQueryData(indexKey, indexOf(value));
  queryClient.setQueryData(resources.history(value.root, "T1").queryKey, { pages: [{ events, nextBefore: null, live: null }], pageParams: [null] });
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));

  render(<TestWorkspace data={{ ...data, seed: () => {} }}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const buttonOf = (id: string) => document.querySelector<HTMLButtonElement>(`[data-report-key="log:T1:${id}"] button[aria-expanded]`)!;
  expect(turnSectionRenders).toBe(4);

  const turnsBefore = turnSectionRenders;
  rowRenders.clear();

  // Open L1, then open L3, then close L1: user-visible state changes while all 4 turn sections and untouched rows skip re-rendering.
  fireEvent.click(buttonOf("L1"));
  expect(buttonOf("L1").getAttribute("aria-expanded")).toBe("true");
  expect(useViewStore.getState().event).toBe("log:T1:L1");

  fireEvent.click(buttonOf("L3"));
  expect(buttonOf("L3").getAttribute("aria-expanded")).toBe("true");
  expect(useViewStore.getState().event).toBe("log:T1:L3");

  fireEvent.click(buttonOf("L1"));
  expect(buttonOf("L1").getAttribute("aria-expanded")).toBe("false");
  expect(buttonOf("L3").getAttribute("aria-expanded")).toBe("true");

  expect(turnSectionRenders - turnsBefore).toBe(0);
  expect(rowRenders.get("log:T1:L0")).toBeUndefined();
  expect(rowRenders.get("log:T1:L1")).toBeGreaterThan(0);
  expect(rowRenders.get("log:T1:L2")).toBeUndefined();
  expect(rowRenders.get("log:T1:L3")).toBeGreaterThan(0);
});

test("working card placed under a waiting question (askedNow) renders liveWorkingTurn.work even before its turn arrives in History", () => {
  const question = questionFixture({ id: "Q1", askedAt: "2026-09-25T10:01:00.000Z", decide: [decideItem("Approve next step?")] });
  const value = tree({
    tasks: [taskFixture({
      id: "T1",
      ball: userBall("question", "Q1", "2026-09-25T10:01:00.000Z", { questionId: "Q1" }),
    })],
    questions: [question],
    userQuestions: { T1: [{ ...question, destination: { kind: "user" as const }, taskTitle: "Task one" }] },
    placements: [{
      id: "P1", taskId: "T1", agentId: "AP1", profileKey: "codex", responsible: true,
      active: true, revision: 1, startedAt: "2026-09-25T10:00:00.000Z", endedAt: null, headRunId: "R1",
      runtime: { displayState: "running" as const, reason: null, sourceRunIds: [], runningCount: 1, queuedCount: 0, since: "2026-09-25T10:00:00.000Z" },
    }],
    runs: [run("R1", { state: "running", startedAt: "2026-09-25T10:00:00.000Z", endedAt: null })],
  });
  const data = screenData(value);
  const events = historyFixture([
    {
      id: "Q1",
      kind: "question",
      at: "2026-09-25T10:01:00.000Z",
      title: "Approve next step?",
      summary: "Waiting on user confirmation",
      askedTo: "user",
      turn: { key: "turn-question", part: "result" },
    },
  ]);
  const liveProjection = {
    key: "turn-live-not-in-history",
    head: { number: 2, from: "2026-09-25T10:00:00.000Z", to: null, seats: 2, tokens: null, version: "v-live", live: true, reasons: [] },
    work: {
      version: "v-live",
      ms: 5000,
      toResult: false,
      tokens: null,
      seats: [
        { key: "o", role: "owner" as const, task: "T1", title: null, agent: "claude", modelId: "opus", effort: null, agents: 1, ms: 5000, tokens: null, skills: [], mcp: [], anew: 0, compacted: 0, aim: null },
        { key: "m", role: "member" as const, task: "T1", title: null, agent: "codex", modelId: "gpt-6.2-sol", effort: null, agents: 1, ms: 2000, tokens: null, skills: [], mcp: [], anew: 0, compacted: 0, aim: null },
      ],
      jobs: [{
        id: "j-live",
        seat: "m",
        asker: "o",
        placement: "P2",
        request: { id: "req-1", at: "2026-09-25T10:00:10.000Z", words: "Check details", more: false, again: null, answers: null, asker: "o" },
        requests: [],
        ending: null,
        report: { run: "R2" as never, at: "2026-09-25T10:00:30.000Z", receivedAt: "2026-09-25T10:00:30.000Z", words: "Projected member summary", more: false, failure: null },
        verdicts: [],
        runs: ["R2" as never],
        skills: [],
        mcp: [],
        conversation: [],
        placed: null,
      }],
      notes: [],
      working: [],
      verdicts: [],
    },
  };
  const historyKey = resources.history(value.root, "T1").queryKey;
  queryClient.setQueryData(indexKey, indexOf(value));
  queryClient.setQueryData(historyKey, { pages: [{ events, nextBefore: null, live: liveProjection }], pageParams: [null] });
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));

  function LiveFeed() {
    return <LiveReaderPeopleContext value={useLiveReaderPeople("T1")}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></LiveReaderPeopleContext>;
  }
  render(<TestWorkspace data={{ ...data, seed: () => {} }}><LiveFeed /></TestWorkspace>);
  const card = document.querySelector('li[data-turn="turn-question"] [data-working-row]');
  expect(card).not.toBeNull();
  expect(document.querySelector('[data-report-feed] > ol > [data-working-row]')).toBeNull();
  expect(card!.textContent).not.toContain("Projected member summary");
  expect(card!.querySelector("[data-live-flow-reports]")?.textContent).toBe("1 report");
  fireEvent.click(card!.querySelector("[data-turn-everyone]")!);
  expect(card!.textContent).toContain("Projected member summary");
});

test("working card stands under a waiting question from the first frame while History is still pending", () => {
  const question = questionFixture({ id: "Q1", askedAt: "2026-09-25T10:01:00.000Z", decide: [decideItem("Approve next step?")] });
  const value = tree({
    tasks: [taskFixture({
      id: "T1",
      ball: userBall("question", "Q1", "2026-09-25T10:01:00.000Z", { questionId: "Q1" }),
    })],
    questions: [question],
    userQuestions: { T1: [{ ...question, destination: { kind: "user" as const }, taskTitle: "Task one" }] },
    placements: [{
      id: "P1", taskId: "T1", agentId: "AP1", profileKey: "codex", responsible: true,
      active: true, revision: 1, startedAt: "2026-09-25T10:00:00.000Z", endedAt: null, headRunId: "R1",
      runtime: { displayState: "running" as const, reason: null, sourceRunIds: [], runningCount: 1, queuedCount: 0, since: "2026-09-25T10:00:00.000Z" },
    }],
    runs: [run("R1", { state: "running", startedAt: "2026-09-25T10:00:00.000Z", endedAt: null })],
    liveTurnStarts: { T1: { key: "req-1", from: "2026-09-25T10:00:00.000Z" } },
  });
  const data = screenData(value);
  const historyKey = resources.history(value.root, "T1").queryKey;
  queryClient.setQueryData(indexKey, indexOf(value));
  queryClient.removeQueries({ queryKey: historyKey });
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));

  function LiveFeed() {
    return <LiveReaderPeopleContext value={useLiveReaderPeople("T1")}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></LiveReaderPeopleContext>;
  }
  render(<TestWorkspace data={{ ...data, seed: () => {} }}><LiveFeed /></TestWorkspace>);
  expect(document.querySelector('[data-report-feed] > ol > [data-working-row]')).toBeNull();
  const rows = [...document.querySelectorAll<HTMLElement>('[data-report-feed] li[data-report-key], [data-report-feed] li[data-working-row]')];
  expect(rows.map(row => row.hasAttribute('data-working-row'))).toEqual([false, true]);
});

test("a turn with both a waiting question and a live working card renders its check band only once", () => {
  const question = questionFixture({ id: "Q1", askedAt: "2026-09-25T10:01:00.000Z", decide: [decideItem("Approve next step?")] });
  const value = tree({
    tasks: [taskFixture({
      id: "T1",
      ball: userBall("question", "Q1", "2026-09-25T10:01:00.000Z", { questionId: "Q1" }),
    })],
    questions: [question],
    userQuestions: { T1: [{ ...question, destination: { kind: "user" as const }, taskTitle: "Task one" }] },
    placements: [{
      id: "P1", taskId: "T1", agentId: "AP1", profileKey: "codex", responsible: true,
      active: true, revision: 1, startedAt: "2026-09-25T10:00:00.000Z", endedAt: null, headRunId: "R1",
      runtime: { displayState: "running" as const, reason: null, sourceRunIds: [], runningCount: 1, queuedCount: 0, since: "2026-09-25T10:00:00.000Z" },
    }],
    runs: [run("R1", { state: "running", startedAt: "2026-09-25T10:00:00.000Z", endedAt: null })],
  });
  const data = screenData(value);
  const events = historyFixture([
    {
      id: "Q1",
      kind: "question",
      at: "2026-09-25T10:01:00.000Z",
      title: "Approve next step?",
      summary: "Waiting on user confirmation",
      askedTo: "user",
      turn: { key: "turn-question", part: "result" },
    },
  ]);
  const head = { number: 2, from: "2026-09-25T10:00:00.000Z", to: null, seats: 1, tokens: null, version: "v-live", live: true, reasons: [] };
  const liveProjection = {
    key: "turn-question",
    head,
    work: { version: "v-live", ms: 5000, toResult: false, tokens: null, seats: [], jobs: [], notes: [], working: [], verdicts: [] },
  };
  const emptyChecklist = { summary: { unchecked: 0, ok: 0, ng: 0, excluded: 0 }, senders: {}, groups: [] };
  queryClient.setQueryData(indexKey, indexOf(value));
  queryClient.setQueryData(resources.history(value.root, "T1").queryKey, {
    pages: [{ events, nextBefore: null, live: liveProjection, turns: { "turn-question": head }, checklist: "1:" }],
    pageParams: [null],
  });
  queryClient.setQueryData(turnResources.checklist(value.root, "T1", "1:").queryKey, { of: "1:", checklist: emptyChecklist } as never);
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));

  function LiveFeed() {
    return <LiveReaderPeopleContext value={useLiveReaderPeople("T1")}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></LiveReaderPeopleContext>;
  }
  render(<TestWorkspace data={{ ...data, seed: () => {} }}><LiveFeed /></TestWorkspace>);
  const turn = document.querySelector<HTMLElement>('li[data-turn="turn-question"]')!;
  expect(turn.querySelector("[data-working-row]")).not.toBeNull();
  expect(turn.querySelectorAll("[data-question-turn-checks]")).toHaveLength(1);
  expect(turn.querySelectorAll("[data-working-turn-checks]")).toHaveLength(0);
  expect(turn.querySelectorAll("[data-turn-check-empty]")).toHaveLength(1);
});

test("working card under a waiting question keeps its check band until the question turn receives its head", () => {
  const question = questionFixture({ id: "Q1", askedAt: "2026-09-25T10:01:00.000Z", decide: [decideItem("Approve next step?")] });
  const value = tree({
    tasks: [taskFixture({
      id: "T1",
      ball: userBall("question", "Q1", "2026-09-25T10:01:00.000Z", { questionId: "Q1" }),
    })],
    questions: [question],
    userQuestions: { T1: [{ ...question, destination: { kind: "user" as const }, taskTitle: "Task one" }] },
    placements: [{
      id: "P1", taskId: "T1", agentId: "AP1", profileKey: "codex", responsible: true,
      active: true, revision: 1, startedAt: "2026-09-25T10:00:00.000Z", endedAt: null, headRunId: "R1",
      runtime: { displayState: "running" as const, reason: null, sourceRunIds: [], runningCount: 1, queuedCount: 0, since: "2026-09-25T10:00:00.000Z" },
    }],
    runs: [run("R1", { state: "running", startedAt: "2026-09-25T10:00:00.000Z", endedAt: null })],
  });
  const data = screenData(value);
  const liveProjection = {
    key: "turn-live-not-in-history",
    head: { number: 2, from: "2026-09-25T10:00:00.000Z", to: null, seats: 1, tokens: null, version: "v-live", live: true, reasons: [] },
    work: { version: "v-live", ms: 5000, toResult: false, tokens: null, seats: [], jobs: [], notes: [], working: [], verdicts: [] },
  };
  queryClient.setQueryData(indexKey, indexOf(value));
  queryClient.setQueryData(resources.history(value.root, "T1").queryKey, {
    pages: [{ events: [], nextBefore: "cursor-older", live: liveProjection }],
    pageParams: [null],
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));

  function LiveFeed() {
    return <LiveReaderPeopleContext value={useLiveReaderPeople("T1")}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></LiveReaderPeopleContext>;
  }
  render(<TestWorkspace data={{ ...data, seed: () => {} }}><LiveFeed /></TestWorkspace>);
  const workingTurn = document.querySelector<HTMLElement>('[data-working-row][data-turn="turn-live-not-in-history"]');
  expect(workingTurn).not.toBeNull();
  expect(workingTurn!.querySelector('[data-working-turn-checks] [data-turn-check-for="turn-live-not-in-history"]')).not.toBeNull();
  expect(workingTurn!.querySelectorAll("[data-turn-check-empty]")).toHaveLength(1);
  expect(document.querySelectorAll("[data-question-turn-checks]")).toHaveLength(0);
});

test("a turn jump that first lands on the fallback working card opens the enclosing waiting question once its turn arrives, without reopening after manual close", async () => {
  const question = questionFixture({ id: "Q1", askedAt: "2026-09-25T10:01:00.000Z", decide: [decideItem("Approve next step?")] });
  const value = tree({
    tasks: [taskFixture({
      id: "T1",
      ball: userBall("question", "Q1", "2026-09-25T10:01:00.000Z", { questionId: "Q1" }),
    })],
    questions: [question],
    userQuestions: { T1: [{ ...question, destination: { kind: "user" as const }, taskTitle: "Task one" }] },
    placements: [{
      id: "P1", taskId: "T1", agentId: "AP1", profileKey: "codex", responsible: true,
      active: true, revision: 1, startedAt: "2026-09-25T10:00:00.000Z", endedAt: null, headRunId: "R1",
      runtime: { displayState: "running" as const, reason: null, sourceRunIds: [], runningCount: 1, queuedCount: 0, since: "2026-09-25T10:00:00.000Z" },
    }],
    runs: [run("R1", { state: "running", startedAt: "2026-09-25T10:00:00.000Z", endedAt: null })],
  });
  const data = screenData(value);
  const head = { number: 2, from: "2026-09-25T10:00:00.000Z", to: null, seats: 1, tokens: null, version: "v-live", live: true, reasons: [] };
  const liveProjection = {
    key: "turn-delayed",
    head,
    work: { version: "v-live", ms: 5000, toResult: false, tokens: null, seats: [], jobs: [], notes: [], working: [], verdicts: [] },
  };
  const emptyChecklist = { summary: { unchecked: 0, ok: 0, ng: 0, excluded: 0 }, senders: {}, groups: [] };
  const historyKey = resources.history(value.root, "T1").queryKey;
  queryClient.setQueryData(indexKey, indexOf(value));
  queryClient.setQueryData(historyKey, {
    pages: [{ events: [], nextBefore: "cursor-older", live: liveProjection, checklist: "1:" }],
    pageParams: [null],
  });
  queryClient.setQueryData(turnResources.checklist(value.root, "T1", "1:").queryKey, { of: "1:", checklist: emptyChecklist } as never);
  const arrivedEvents = historyFixture([{
    id: "Q1",
    kind: "question",
    at: "2026-09-25T10:01:00.000Z",
    title: "Approve next step?",
    summary: "Waiting on user confirmation",
    askedTo: "user",
    turn: { key: "turn-delayed", part: "result" },
  }]);
  const arrivedHead = { ...head, result: {
    key: eventKey(arrivedEvents[0]!), cursor: historyCursor(arrivedEvents[0]!), heading: { text: arrivedEvents[0]!.title },
  } };
  let releaseOlder: ((response: Response) => void) | undefined;
  vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("before=cursor-older")) {
      return new Promise<Response>((resolve) => { releaseOlder = resolve; });
    }
    return new Promise<Response>(() => {});
  });

  function LiveFeed() {
    return <LiveReaderPeopleContext value={useLiveReaderPeople("T1")}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></LiveReaderPeopleContext>;
  }
  render(<TestWorkspace data={{ ...data, seed: () => {} }}><LiveFeed /></TestWorkspace>);

  const questionToggle = () => document.querySelector<HTMLButtonElement>('li[data-report-key="log:T1:Q1"] button[aria-expanded]')!;
  // Close the waiting question card before jumping to its turn.
  expect(questionToggle().getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(questionToggle());
  expect(questionToggle().getAttribute("aria-expanded")).toBe("false");

  // Jump while the older page holding Q1's turn head has not arrived yet: lands on the fallback WorkingCard.
  act(() => { useInboxStore.getState().showHistory("T1", "shown"); useInboxStore.getState().moveHistoryTo("T1", { kind: "turn", turnKey: "turn-delayed" }); });
  expect(document.querySelector('[data-working-row][data-turn="turn-delayed"] [data-working-turn-checks]')).not.toBeNull();
  expect(questionToggle().getAttribute("aria-expanded")).toBe("false");

  // Now the older page loads through the real read-model path with Q1 inside turn-delayed and its TurnHead:
  // the same jump nonce hands off and opens Q1.
  const olderLoad = requestOlder(readQuery(queryClient, historyKey)!);
  await waitFor(() => expect(releaseOlder).toBeDefined());
  await act(async () => {
    releaseOlder!(new Response(snapshotJson({
      generation: "a",
      sourcePv: 0,
      events: arrivedEvents,
      hasOlder: false,
      live: { ...liveProjection, head: arrivedHead },
      turns: { "turn-delayed": arrivedHead },
      checklist: "1:",
      oldestKey: historyCursor(arrivedEvents[0]!),
    })));
    await olderLoad;
  });

  await waitFor(() => expect(questionToggle().getAttribute("aria-expanded")).toBe("true"));
  expect(document.querySelectorAll("[data-question-turn-checks]")).toHaveLength(1);
  expect(document.querySelectorAll("[data-working-turn-checks]")).toHaveLength(0);

  // Closing the question manually afterwards must stay closed (same move nonce does not reopen it).
  fireEvent.click(questionToggle());
  await waitFor(() => expect(questionToggle().getAttribute("aria-expanded")).toBe("false"));
});

test("a live turn without a WorkingCard (e.g. waiting on a queued child) places its checks inside WorkRow's tray without toggling TurnWork", () => {
  const value = tree({ tasks: [dto({ id: "T1" })] });
  const data = screenData(value);
  const events = historyFixture([
    {
      id: "R1",
      kind: "request",
      at: "2026-09-25T10:00:00.000Z",
      title: "Continue with child task",
      turn: { key: "turn-child-wait", part: "ask" },
    },
  ]);
  const head = { number: 3, from: "2026-09-25T10:00:00.000Z", to: null, seats: 2, tokens: null, version: "v3", live: true, reasons: [] };
  const checklist = {
    summary: { unchecked: 0, ok: 0, ng: 1, excluded: 0 },
    senders: {},
    groups: [{
      path: null,
      summary: { unchecked: 0, ok: 0, ng: 1, excluded: 0 },
      items: [{
        id: "C1", text: "Fix child wait check", pass: "Pass", how: "self", path: null, source: { kind: "none" },
        version: 1, generation: 1, status: "ng", ngs: 1,
        events: [
          { seq: 1, item: 1, at: "2026-09-25T09:00:00.000Z", run: null, because: null, uncounted: null, kind: "added",
            detail: { pass: "Pass", how: "self", path: null, text: "Fix child wait check", source: { kind: "none" } } },
          { seq: 2, item: 1, at: "2026-09-25T09:30:00.000Z", run: null, because: null, uncounted: null, kind: "ng",
            detail: { version: 1, generation: 1, receivedVersion: 1, receivedGeneration: 1, how: "self", via: "ng" } },
        ],
      }],
    }],
  };
  const liveWork = {
    version: "v3", ms: 5000, toResult: false, tokens: null,
    seats: [
      { key: "o", role: "owner" as const, task: "T1", title: null, agent: "claude", modelId: "opus", effort: null, agents: 1, ms: 5000, tokens: null, skills: [], mcp: [], anew: 0, compacted: 0, aim: null },
      { key: "c", role: "child" as const, task: "T2", title: "Queued child", agent: "claude", modelId: "opus", effort: null, agents: 1, ms: 0, tokens: null, skills: [], mcp: [], anew: 0, compacted: 0, aim: null },
    ],
    jobs: [{
      id: "j-child", seat: "c", asker: "o", placement: "P2",
      request: { id: "req-c", at: "2026-09-25T10:00:10.000Z", words: "Wait for dependency", more: false, again: null, answers: null, asker: "o" },
      requests: [], ending: null, report: null, verdicts: [], runs: ["R2" as never], skills: [], mcp: [], conversation: [], placed: null,
    }],
    notes: [], working: [], verdicts: [],
  };
  queryClient.setQueryData(indexKey, indexOf(value));
  queryClient.setQueryData(resources.history(value.root, "T1").queryKey, {
    pages: [{ events, nextBefore: null, live: { key: "turn-child-wait", head, work: liveWork }, turns: { "turn-child-wait": head }, checklist: "2:" }],
    pageParams: [null],
  });
  queryClient.setQueryData(turnResources.checklist(value.root, "T1", "2:").queryKey, { of: "2:", checklist } as never);
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));

  render(<TestWorkspace data={{ ...data, seed: () => {} }}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const turn = document.querySelector<HTMLElement>('li[data-turn="turn-child-wait"]')!;
  const workRow = turn.querySelector<HTMLElement>('li[data-work-row="turn-child-wait"]')!;
  expect(workRow).not.toBeNull();
  const tray = workRow.querySelector<HTMLElement>("[data-turn-footer-tray]")!;
  expect(tray).not.toBeNull();
  expect(tray.querySelector("[data-working-turn-checks]")).not.toBeNull();
  expect(tray.querySelector('[data-turn-work="turn-child-wait"]')).not.toBeNull();
  expect(turn.querySelectorAll("[data-working-turn-checks]")).toHaveLength(1);
  // Toggling the check band collapses checks and leaves TurnWork closed.
  const checkToggle = tray.querySelector<HTMLButtonElement>('[data-turn-check-toggle="working"]')!;
  const workToggle = tray.querySelector<HTMLButtonElement>("[data-turn-work-head]")!;
  expect(checkToggle.getAttribute("aria-expanded")).toBe("true");
  expect(workToggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(checkToggle);
  expect(checkToggle.getAttribute("aria-expanded")).toBe("false");
  expect(workToggle.getAttribute("aria-expanded")).toBe("false");
});

test("a resultless turn without WorkRow renders its check band as a rail row inside the turn list", () => {
  const value = tree({ tasks: [dto({ id: "T1" })] });
  const data = screenData(value);
  const events = historyFixture([
    {
      id: "R1",
      kind: "request",
      at: "2026-09-25T10:00:00.000Z",
      title: "Resultless turn",
      turn: { key: "turn-no-work", part: "ask" },
    },
  ]);
  const head = { number: 1, from: "2026-09-25T10:00:00.000Z", to: "2026-09-25T10:05:00.000Z", seats: 0, tokens: null, version: "v1", live: false, reasons: [] };
  const emptyChecklist = { summary: { unchecked: 0, ok: 0, ng: 0, excluded: 0 }, senders: {}, groups: [] };
  queryClient.setQueryData(indexKey, indexOf(value));
  queryClient.setQueryData(resources.history(value.root, "T1").queryKey, {
    pages: [{ events, nextBefore: null, live: null, turns: { "turn-no-work": head }, checklist: "1:" }],
    pageParams: [null],
  });
  queryClient.setQueryData(turnResources.checklist(value.root, "T1", "1:").queryKey, { of: "1:", checklist: emptyChecklist } as never);
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));

  render(<TestWorkspace data={{ ...data, seed: () => {} }}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const railRow = document.querySelector<HTMLElement>('li[data-turn="turn-no-work"] > ol > li[data-turn-checks-row="turn-no-work"]');
  expect(railRow).not.toBeNull();
  expect(railRow!.querySelector("[data-turn-footer-tray] [data-turn-check-static='past']")).not.toBeNull();
});

test("WorkRow and rail-only turns share live, past, and loading check bands consistently", () => {
  const value = tree({ tasks: [dto({ id: "T1" })] });
  const data = screenData(value);
  const events = historyFixture([
    { id: "R3", kind: "request", at: "2026-09-25T12:00:00.000Z", title: "Live rail only", turn: { key: "turn-live-rail", part: "ask" } },
    { id: "R2", kind: "request", at: "2026-09-25T11:00:00.000Z", title: "Live work row", turn: { key: "turn-live-work", part: "ask" } },
    { id: "R1", kind: "request", at: "2026-09-25T10:00:00.000Z", title: "Past work row", turn: { key: "turn-past-work", part: "ask" } },
  ]);
  const liveRailHead = { number: 3, from: "2026-09-25T12:00:00.000Z", to: null, seats: 0, tokens: null, version: "v3", live: true, reasons: [] };
  const liveWorkHead = { number: 2, from: "2026-09-25T11:00:00.000Z", to: "2026-09-25T12:00:00.000Z", seats: 1, tokens: null, version: "v2", live: true, reasons: [] };
  const pastWorkHead = { number: 1, from: "2026-09-25T10:00:00.000Z", to: "2026-09-25T11:00:00.000Z", seats: 1, tokens: 100, version: "v1", live: false, reasons: [] };
  const emptyChecklist = { summary: { unchecked: 0, ok: 0, ng: 0, excluded: 0 }, senders: {}, groups: [] };
  queryClient.setQueryData(indexKey, indexOf(value));
  queryClient.setQueryData(resources.history(value.root, "T1").queryKey, {
    pages: [{
      events, nextBefore: null, live: null,
      turns: { "turn-live-rail": liveRailHead, "turn-live-work": liveWorkHead, "turn-past-work": pastWorkHead },
      checklist: "1:",
    }],
    pageParams: [null],
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));

  // While the checklist is still loading, live and past WorkRows and live rail rows all hold their slot.
  const view = render(<TestWorkspace data={{ ...data, seed: () => {} }}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  expect(document.querySelector('li[data-turn-checks-row="turn-live-rail"] [data-turn-check-held]')).not.toBeNull();
  expect(document.querySelector('li[data-work-row="turn-live-work"] [data-turn-footer-tray] [data-turn-check-held]')).not.toBeNull();
  expect(document.querySelector('li[data-work-row="turn-past-work"] [data-turn-footer-tray] [data-turn-check-held]')).not.toBeNull();

  // Once loaded (0 checks), live turns render static working bands and past turns render static past bands.
  queryClient.setQueryData(turnResources.checklist(value.root, "T1", "1:").queryKey, { of: "1:", checklist: emptyChecklist } as never);
  view.rerender(<TestWorkspace data={{ ...data, seed: () => {} }}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  expect(document.querySelector('li[data-turn-checks-row="turn-live-rail"] [data-working-turn-checks] [data-turn-check-static="working"]')).not.toBeNull();
  expect(document.querySelector('li[data-work-row="turn-live-work"] [data-turn-footer-tray] [data-working-turn-checks] [data-turn-check-static="working"]')).not.toBeNull();
  expect(document.querySelector('li[data-work-row="turn-past-work"] [data-turn-footer-tray] [data-turn-check-footer] [data-turn-check-static="past"]')).not.toBeNull();
});

test("the card at work stays the same element while the work passes from a member to the responsible person", async () => {
  const placement = (id: string, responsible: boolean) => ({
    id, taskId: "T1", agentId: `A${id}`, profileKey: "codex", responsible, active: true, revision: 1,
    startedAt: "2026-09-25T10:00:00.000Z", endedAt: null, headRunId: null,
    runtime: { displayState: "running" as const, reason: null, sourceRunIds: [], runningCount: 1, queuedCount: 0, since: "2026-09-25T10:00:00.000Z" },
  });
  const atWork = (id: string, placementId: string) =>
    run(id, { placementId, state: "running", startedAt: "2026-09-25T10:00:00.000Z", endedAt: null });
  const ended = (id: string, placementId: string) => ({ ...atWork(id, placementId), state: "succeeded" as const, endedAt: "2026-09-25T10:05:00.000Z" });
  const work = (runs: ReturnType<typeof run>[]) => tree({
    tasks: [taskFixture({ id: "T1" })], placements: [placement("P1", true), placement("P2", false)], runs,
    liveTurnStarts: { T1: { key: "turn-live", from: "2026-09-25T10:00:00.000Z" } },
  });
  const value = work([atWork("R2", "P2")]);
  const data = screenData(value);
  const events = historyFixture([{ id: "E1", kind: "report", at: "2026-09-25T10:00:00.000Z", title: "Asked a member", summary: "Asked a member",
    turn: { key: "turn-live", part: "work" } }]);
  const head = { number: 1, from: "2026-09-25T10:00:00.000Z", to: null, seats: 2, tokens: null, version: "v-live", live: true, reasons: [] };
  queryClient.setQueryData(indexKey, indexOf(value));
  queryClient.setQueryData(resources.history(value.root, "T1").queryKey, {
    pages: [{ events, nextBefore: null, turns: { "turn-live": head }, checklist: "1:", live: { key: "turn-live", head,
      work: { version: "v-live", ms: 5000, toResult: false, tokens: null, seats: [], jobs: [], notes: [], working: [], verdicts: [] } } }],
    pageParams: [null],
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));

  function LiveFeed() {
    return <LiveReaderPeopleContext value={useLiveReaderPeople("T1")}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></LiveReaderPeopleContext>;
  }
  render(<TestWorkspace data={{ ...data, seed: () => {} }}><LiveFeed /></TestWorkspace>);
  const card = () => document.querySelector("[data-working-row]");
  const people = () => [...document.querySelectorAll<HTMLElement>("[data-working-person]")];
  // As the live feed sends it: the Runs and rows that changed, with whether a return will wake the responsible person.
  const receive = async (runs: ReturnType<typeof run>[], resumes = false) => {
    const index = queryClient.getQueryData<ReturnType<typeof indexOf>>(indexKey)!, next = indexOf(work(runs));
    await act(async () => {
      receivePatch(queryClient, { ...serverPatch(index, []), runs: { upsert: next.runs, remove: [] },
        tasks: { upsert: next.tasks.map(task => ({ ...task, rowFacts: { ...task.rowFacts, resumes } })), remove: [] } });
      await new Promise(done => setTimeout(done));
    });
  };
  const first = card();
  expect(people().map(row => row.dataset.workingPerson)).toEqual(["P2"]);
  // The member's Run has ended and the responsible person's is not made yet.
  await receive([ended("R2", "P2")], true);
  await waitFor(() => expect(people().at(-1)?.dataset.workingPerson).toBe("P1"));
  const waiting = document.querySelector('[data-working-person="P1"]');
  expect(waiting!.textContent).toContain("Queued");
  expect(card()).toBe(first);
  await receive([atWork("R3", "P1")]);
  await waitFor(() => expect(waiting!.textContent).not.toContain("Queued"));
  expect(document.querySelector('[data-working-person="P1"]')).toBe(waiting);
  expect(card()).toBe(first);
  await receive([ended("R3", "P1")]);
  await waitFor(() => expect(document.querySelector("[data-working-person]")).toBeNull());
});
