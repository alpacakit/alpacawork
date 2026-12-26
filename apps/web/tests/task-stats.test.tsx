import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { notifyManager } from "@tanstack/react-query";
import { i18n } from "@alpacawork/i18n";
import type { TaskRunStats } from "@alpacawork/contract";
import type { ProjectedIndexDTO } from "@alpacawork/contract/control";
import { useTaskHistory, useWorkspaceInfo } from "../src/data/queries";
import { queryClient } from "../src/data/query-client";
import { receiveFullIndex, resources } from "../src/data/resources";
import { StatsCard } from "../src/features/inbox/RightPanel";
import { ModelShares, TaskStats } from "../src/features/reader/turns/TaskStats";
import { TurnWordsScope } from "../src/features/reader/turns/task-facts";
import { HomeTaskList } from "../src/features/inbox/HomeTaskList";
import { TestWorkspace, dto, homeFixture, run, tree } from "./fixtures";
import { canonical, minute, now, served, setupRows } from "./row-fixture";

setupRows();

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await i18n.changeLanguage("en");
});

const historyFor = (_taskId: string, self = "v-self", subtree = "v-sub") => ({
  generation: "a",
  sourcePv: 0,
  events: [],
  turns: {},
  live: null,
  figures: { self, subtree },
  hasOlder: false,
  oldestKey: null,
});

function renderStats(taskId: string, byScope: { self: TaskRunStats; subtree?: TaskRunStats }, listedTaskIds = [taskId]) {
  const data = served(tree({ tasks: listedTaskIds.map(id => dto({ id })) }));
  vi.stubGlobal("fetch", async (url: string) => {
    const parsed = new URL(String(url), "http://fixture");
    if (parsed.pathname === "/api/task/history") return Response.json(historyFor(taskId));
    if (parsed.pathname === "/api/task/run-stats") {
      const scope = parsed.searchParams.get("scope") === "subtree" ? "subtree" : "self";
      return Response.json(scope === "subtree" ? (byScope.subtree ?? byScope.self) : byScope.self);
    }
    throw new Error("Unexpected fetch: " + url);
  });
  return render(
    <TestWorkspace data={data}>
      <TurnWordsScope>
        <TaskStats taskId={taskId} />
      </TurnWordsScope>
    </TestWorkspace>,
  );
}

test("TokenParts renders above Models used, distinguishes childMember, and ticks live totals for unlisted tasks", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now });
  await i18n.changeLanguage("ja");
  const liveStart = now - 5 * minute;
  const selfStats: TaskRunStats = {
    ms: 10 * minute,
    runningSince: [],
    runs: 2,
    tokens: { output: 20_000, input: 80_000, cacheWrite: 100_000, cacheRead: 800_000 },
    tokensUnknown: 0,
    usesUnknown: 0,
    models: [
      { agent: "claude", modelId: "opus", effort: "medium", role: "owner", runs: 2, ms: 10 * minute, runningSince: [], tokens: 1_000_000, output: 20_000, words: ["Check layout"] },
    ],
    skills: [{ name: "alpacawork", calls: 2 }],
    mcp: [],
  };
  const subtreeStats: TaskRunStats = {
    ms: 25 * minute,
    runningSince: [liveStart],
    runs: 4,
    tokens: { output: 30_000, input: 120_000, cacheWrite: 150_000, cacheRead: 1_200_000 },
    tokensUnknown: 1,
    usesUnknown: 0,
    models: [
      { agent: "claude", modelId: "opus", effort: "medium", role: "owner", runs: 2, ms: 10 * minute, runningSince: [], tokens: 1_000_000, output: 20_000, words: ["Check layout"] },
      { agent: "claude", modelId: "fable", effort: "high", role: "childMember", runs: 2, ms: 15 * minute, runningSince: [liveStart], tokens: 500_000, output: 10_000, words: ["Review stats"] },
    ],
    skills: [{ name: "alpacawork", calls: 2 }],
    mcp: [],
  };
  // T999 is absent from the listed task index so work time must come purely from stats.ms + stats.runningSince.
  const { container, getByRole } = renderStats("T999", { self: selfStats, subtree: subtreeStats }, ["T1"]);
  await waitFor(() => expect(container.querySelector("[data-stats-token-parts]")).toBeTruthy());

  const parts = container.querySelector("[data-stats-token-parts]")!;
  const models = container.querySelector("[data-stats-models]")!;
  expect(Boolean(parts.compareDocumentPosition(models) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);

  // Switch to subtree scope and check live time, live run count, and childMember label.
  fireEvent.click(getByRole("button", { name: "配下のタスクも含む" }));
  await waitFor(() => expect(container.textContent).toContain("子タスクの作業者・実行2回（実行中 1）"));
  expect(container.querySelector("[data-stats-total]")?.textContent).toContain("30分");
  expect(container.querySelector("[data-stats-total]")?.textContent).toContain("1.5M");
  expect(container.querySelector("[data-stats-total]")?.textContent).toContain("実行4回（実行中 1）");
  // Model row shows 15 + 5 = 20 minutes while live.
  expect(container.querySelector("[data-stats-models]")?.textContent).toContain("20分");

  act(() => { vi.advanceTimersByTime(3 * minute); });
  expect(container.querySelector("[data-stats-total]")?.textContent).toContain("33分");
  expect(container.querySelector("[data-stats-models]")?.textContent).toContain("23分");
});

test("TaskStats shows no-record for null tokens, hides TokenParts, and omits output line in disclosure", async () => {
  await i18n.changeLanguage("ja");
  const unknownOnly: TaskRunStats = {
    ms: 4 * minute,
    runningSince: [now - 2 * minute],
    runs: 2,
    tokens: null,
    tokensUnknown: 1,
    usesUnknown: 1,
    models: [
      { agent: "claude", modelId: "fable", effort: "high", role: "member", runs: 2, ms: 4 * minute, runningSince: [now - 2 * minute], tokens: null, output: null, words: ["Inspect live run"] },
    ],
    skills: [],
    mcp: [],
  };
  const { container } = renderStats("T998", { self: unknownOnly }, ["T1"]);
  await waitFor(() => expect(container.querySelector("[data-stats-total]")).toBeTruthy());
  expect(container.querySelector("[data-stats-total]")?.textContent).toContain("記録なし");
  expect(container.querySelector("[data-stats-token-parts]")).toBeNull();
  const modelButton = container.querySelector<HTMLButtonElement>("[data-stats-models] button")!;
  expect(modelButton.textContent).toContain("–");
  fireEvent.click(modelButton);
  expect(container.querySelector("[data-stats-models]")?.textContent).toContain("Inspect live run");
  expect(container.querySelector("[data-stats-models]")?.textContent).not.toContain("出力トークン");
});

test("RowStatus TokenLines displays total row matching sum, orders output before input, and shows unknown-only state", async () => {
  await i18n.changeLanguage("ja");
  const tokens = { input: 100_000, output: 50_000, cacheWrite: 200_000, cacheRead: 650_000 };
  const tasks = [dto({ id: "T1", state: "doing" }), dto({ id: "T2", state: "doing" })];
  const placements = [
    { ...canonical.placements[0]!, id: "P1", taskId: "T1" },
    { ...canonical.placements[0]!, id: "P2", taskId: "T2" },
  ];
  const runs = [
    run("R1", { taskId: "T1", placementId: "P1", state: "running", startedAt: new Date(now - 5 * minute).toISOString(), endedAt: null }),
    run("R2", { taskId: "T2", placementId: "P2", state: "running", startedAt: new Date(now - 5 * minute).toISOString(), endedAt: null }),
  ];
  const data = served(tree({
    tasks,
    placements,
    runs,
    usage: {
      T1: { usage: { runs: 1, runMs: 5 * minute, tokens, tokensUnknown: 0 }, usageBelow: null },
      T2: { usage: { runs: 1, runMs: 5 * minute, tokens: null, tokensUnknown: 2 }, usageBelow: null },
    },
    home: homeFixture([{ taskId: "T1", section: "doing" }, { taskId: "T2", section: "doing" }]),
  }));

  render(<TestWorkspace data={data}><HomeTaskList mode="inbox" widthTier="wide" /></TestWorkspace>);

  const row1Btn = document.querySelector<HTMLElement>('[data-row="T1"] [data-row-status]')!;
  fireEvent.click(row1Btn);
  const tip1 = document.querySelector("[data-time-tip]")!;
  expect(tip1.querySelector("[data-work-time-note]")?.textContent).toBe("実行中の経過時間を含みます。");
  expect(tip1.querySelector('[data-work-token="total"]')?.textContent).toBe("合計1.0M");
  const keys = Array.from(tip1.querySelectorAll<HTMLElement>("[data-work-token]"), el => el.dataset.workToken);
  expect(keys).toEqual(["total", "output", "input", "cacheWrite", "cacheRead"]);
  fireEvent.keyDown(tip1, { key: "Escape" });

  const row2Btn = document.querySelector<HTMLElement>('[data-row="T2"] [data-row-status]')!;
  fireEvent.click(row2Btn);
  const tip2 = document.querySelector("[data-time-tip]")!;
  expect(tip2.querySelector("[data-work-tokens]")).toBeTruthy();
  expect(tip2.querySelector('[data-work-token="total"]')?.textContent).toBe("合計記録なし");
  expect(tip2.textContent).toContain("トークン数未取得の実行が2回あります。");
  expect(tip2.textContent).not.toContain("終了した実行の合計です。");
  expect(tip2.textContent).not.toContain("ほか 2回");
});

test("StatsCard clarifies self scope on desktop, phone, and finished parents, and resyncs when History marks change", async () => {
  await i18n.changeLanguage("ja");
  let currentStats: TaskRunStats = {
    ms: 10 * minute,
    runningSince: [now - 5 * minute],
    runs: 3,
    tokens: null,
    tokensUnknown: 2,
    usesUnknown: 0,
    models: [],
    skills: [],
    mcp: [],
  };
  let t10Version: [string, string] = ["s1", "all1"];
  let statsReads = 0, historyReads = 0, sourcePv = 0, answer = Promise.resolve();
  vi.stubGlobal("fetch", async (url: string) => {
    const parsed = new URL(String(url), "http://fixture");
    if (parsed.pathname === "/api/task/history") {
      const task = parsed.searchParams.get("task") ?? "T10";
      historyReads++;
      await answer;
      return Response.json(task === "T11" ? historyFor(task, "s1", "s1") : { ...historyFor(task, t10Version[0], t10Version[1]), sourcePv });
    }
    if (parsed.pathname === "/api/task/run-stats") {
      statsReads++;
      return Response.json(currentStats);
    }
    throw new Error("Unexpected fetch: " + url);
  });
  // T10 is a finished parent absent from the live workspace index; T11 is a childless task (self === subtree).
  const data = served(tree({
    tasks: [dto({ id: "T11", state: "doing" })],
    history: {
      T10: historyFor("T10", "s1", "all1") as never,
      T11: historyFor("T11", "s1", "s1") as never,
    },
  }));
  function WithHistory({ taskId, children }: { taskId: string; children: ReactNode }) {
    const root = useWorkspaceInfo(info => info.root);
    useTaskHistory(root, taskId);
    return <>{children}</>;
  }
  const { container } = render(
    <TestWorkspace data={data}>
      <TurnWordsScope>
        <WithHistory taskId="T10">
          <StatsCard taskId="T10" />
          <StatsCard taskId="T10" phone />
        </WithHistory>
        <StatsCard taskId="T11" />
      </TurnWordsScope>
    </TestWorkspace>,
  );
  await waitFor(() => expect(container.querySelectorAll('[data-inbox-widget="stats"]')).toHaveLength(3));
  const cards = container.querySelectorAll<HTMLElement>('[data-inbox-widget="stats"]');
  expect(cards[0]?.textContent).toContain("このタスクのみ");
  expect(cards[0]?.textContent).toContain("記録なし");
  expect(cards[1]?.textContent).toContain("記録なし");
  expect(cards[1]?.textContent).toContain("このタスクのみ: 実行3回（実行中 1）");
  expect(cards[2]?.textContent).not.toContain("このタスクのみ");

  // When a run finishes and History's figures mark advances, StatsCard refetches via useKeptUp.
  const readsBefore = statsReads;
  t10Version = ["s2", "all2"];
  currentStats = {
    ...currentStats,
    ms: 25 * minute,
    runningSince: [],
    runs: 4,
    tokens: { input: 200_000, output: 100_000, cacheWrite: 0, cacheRead: 700_000 },
    tokensUnknown: 0,
  };
  await act(async () => {
    await queryClient.refetchQueries({ queryKey: resources.history(data.info.root, "T10").queryKey });
  });
  await waitFor(() => expect(statsReads).toBeGreaterThan(readsBefore));
  await waitFor(() => expect(container.querySelectorAll<HTMLElement>('[data-inbox-widget="stats"]')[0]?.textContent).toContain("1.0M"));
  expect(container.querySelectorAll<HTMLElement>('[data-inbox-widget="stats"]')[1]?.textContent).toContain("1.0M");
  expect(container.querySelectorAll<HTMLElement>('[data-inbox-widget="stats"]')[1]?.textContent).toContain("このタスクのみ: 実行4回");

  // A record that moves the History but not the figures reads the History again, never the figures.
  const readsAfter = statsReads, historyRead = historyReads;
  sourcePv = 1;
  let arrive!: () => void;
  answer = new Promise(resolve => { arrive = resolve; });
  const index = queryClient.getQueryData<ProjectedIndexDTO>(["index"])!;
  act(() => { receiveFullIndex(queryClient, { ...index, rev: index.rev + 1,
    requiredPv: { ...index.requiredPv, history: { ...index.requiredPv.history, T10: 1 as never } } }); });
  await waitFor(() => expect(historyReads).toBeGreaterThan(historyRead));
  // Readers are told of a change in a task of their own: one queued behind theirs runs once they have drawn.
  const drawn = () => act(() => new Promise<void>(resolve => notifyManager.schedule(resolve)));
  await drawn();
  arrive();
  await waitFor(() => expect(queryClient.getQueryState(resources.history(data.info.root, "T10").queryKey)?.fetchStatus).toBe("idle"));
  await drawn();
  expect(statsReads).toBe(readsAfter);
});

test("StatsCard says there is no record when the figures cannot be read, never zero", async () => {
  await i18n.changeLanguage("ja");
  vi.stubGlobal("fetch", async () => Response.json({ error: { code: "forbidden", message: "no" } }, { status: 403 }));
  const data = served(tree({ tasks: [dto({ id: "T11" })], history: { T11: historyFor("T11", "s1", "s1") as never } }));
  const { container } = render(
    <TestWorkspace data={data}>
      <TurnWordsScope><StatsCard taskId="T11" /><StatsCard taskId="T11" phone /></TurnWordsScope>
    </TestWorkspace>,
  );
  await waitFor(() => expect(container.querySelectorAll('[data-inbox-widget="stats"]')).toHaveLength(2));
  for (const card of container.querySelectorAll('[data-inbox-widget="stats"]')) {
    expect(card.textContent).toContain("記録なし");
    expect(card.textContent).not.toMatch(/\d/);
  }
});

test("a model whose tokens left no record says so in the Overview, never zero", async () => {
  await i18n.changeLanguage("ja");
  const model = (modelId: string, tokens: number | null) => ({ role: "member", agent: "claude", modelId, effort: "high", tokens }) as never;
  const { container } = render(
    <TestWorkspace data={served(tree({ tasks: [dto({ id: "T11" })] }))}>
      <TurnWordsScope><ModelShares models={[model("opus", 2_000_000), model("sonnet", null)]} /></TurnWordsScope>
    </TestWorkspace>,
  );
  const rows = container.querySelectorAll("li");
  expect(rows[0]?.textContent).toContain("2.0M");
  expect(rows[1]?.textContent).toContain("–");
  expect(rows[1]?.textContent).not.toContain("0");
});
