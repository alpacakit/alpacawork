import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { useLayoutEffect, useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { i18n, startI18n } from "@alpacawork/i18n";
import {
  analysisDrilldownViewSchema, analysisListInput, analysisTasksBreakdownViewSchema,
  analysisTasksCoreViewSchema, analysisTasksProcessViewSchema, analysisTasksReworkViewSchema, analysisTasksViewSchema,
  analysisTasksWaitingViewSchema, analysisTurnsActivityViewSchema, analysisTurnsViewSchema, analysisUnitListSchema,
  analysisUsageBreakdownViewSchema, analysisUsageChoicesViewSchema, analysisUsageDimensionsViewSchema,
  analysisUsageHistoryBreakdownViewSchema, analysisUsageOperationsViewSchema, analysisUsageViewSchema,
  type AnalysisDrilldownView, type AnalysisTasksCoreView, type AnalysisTasksCostView,
} from "@alpacawork/contract/analysis";
import { api, receiveFullIndex, recoverReads } from "../src/data/resources";
import { useConnection } from "../src/data/connection";
import { createWorkspaceStore, publishWorkspace, WorkspaceContext, type WorkspaceData } from "../src/data/workspace-store";
import type { ProjectedIndexDTO } from "@alpacawork/contract/control";
import {
  AnalysisLiveProvider, FRESH_AFTER_MS, drilldownQuery, useChangeDates, useCheckDetail, useCore, useDrilldown,
  useTasksView, useUnitList, useUsageCost, useWaiting,
} from "../src/features/analysis/data";
import { analysisCompareChoicesSchema } from "@alpacawork/contract/analysis-compare";
import { resolveAnalysisViewCodec } from "../src/features/analysis/codecs";
import { AnalysisLayerPane, AnalysisLayers } from "../src/features/analysis/AnalysisLayers";
import { ChangeTab } from "../src/features/analysis/ChangeTab";
import { placeLabels } from "../src/features/analysis/CompareParts";
import { UsageHistoryDetails } from "../src/features/analysis/UsageHistoryDetails";
import { analysisCodecsModule } from "../src/features/analysis/codecs-lazy";
import { AnalysisReadVisibility } from "../src/features/analysis/live";
import { IssueTab } from "../src/features/analysis/IssueTab";
import { ReadPart } from "../src/features/analysis/parts";
import { SkillTab } from "../src/features/analysis/SkillTab";
import { Swap, useChosenNow } from "../src/features/analysis/swap";
import { useAnalysisRebuild } from "../src/features/analysis/rebuild";
import {
  analysisHome, analysisSurfaces, analysisValues, belowLayer, normalizeDrill, readAnalysis, type DrilldownSelection, type Span,
} from "../src/features/analysis/place";
import { useViewStore } from "../src/state/view-store";
import { indexOf, narrowScreen, screenData, tree } from "./fixtures";

beforeAll(async () => { startI18n(); await i18n.changeLanguage("ja"); });

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups.splice(0).reverse().forEach(stop => stop());
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  observerInstances.length = 0;
});

// ---- minimal valid analysis responses ----
const DAYS: Record<string, { from: string; to: string }> = {
  "7d": { from: "2026-12-12", to: "2026-12-18" },
  "28d": { from: "2026-11-21", to: "2026-12-18" },
};
const headOf = (period = "7d") => ({ timeZone: "UTC", today: "2026-12-18", firstDay: "2026-11-01", project: null,
  period: DAYS[period] ?? DAYS["7d"]!, previous: null });
const fraction = { numerator: 1, denominator: 1, value: 1 };
const average = { total: 100, perTask: 100 };
const decisionCounts = { taken: [], causes: [], aspects: [] };
const checkCounts = { active: 0, judged: 0, unreached: 0, firstNg: 0, regressed: 0, regressedTasks: 0, repeated: 0,
  ngItems: 0, verdicts: 0, ng: 0, excluded: 0, excludedWithNg: 0, withSubject: 0, withoutSubject: 0, withNote: 0 };
const checkRates = { ...checkCounts, firstNgRate: null, regressedRate: null, repeatedRate: null, ngRate: null };
const checkGroup = { ...checkRates, key: "K42", label: "Check 42", category: null };
const corePayload = (period: string): AnalysisTasksCoreView => ({
  head: headOf(period),
  counts: { value: { accepted: 1, stopped: 0, withoutChoiceOrCorrection: 1, withChoiceWithoutCorrection: 0, corrected: 0,
    sentBack: 0, withoutQuestionsOneSubmission: 1, withoutCorrectionRate: fraction, withoutChoiceOrCorrectionRate: fraction,
    tokens: { first: average, later: average, total: average },
    time: { aiMs: average, thisTaskWaitMs: average, awayWaitMs: 0, otherTasksWaitMs: 0 } }, previous: null },
  activeWork: [], daily: [], weekBefore: { withoutCorrection: fraction, withoutChoiceOrCorrection: fraction, tokensPerTask: fraction,
    thisTaskWaitMsPerTask: fraction },
});
const waitingPayload = (period: string) => ({
  head: headOf(period), waitingForUser: { review: 0, answer: 0 },
  waitAges: { under1Day: 0, from1To3Days: 0, from3To7Days: 0, atLeast7Days: 0 },
  grass: { from: "2026-11-01", finished: [] },
});
const dimensionsPayload = (period: string) => ({ head: headOf(period), by: "model", rows: [], total: 0, cursor: null });
const checkPayload = (period: string) => ({
  head: headOf(period), check: checkGroup,
  calls: { perTurn: fraction, perTask: fraction, attribution: { assigned: 0, merged: 0, unknown: 0 } },
  convergence: { firstOk: 0, oneNgThenOk: 0, multipleNgThenOk: 0, endedNg: 0 },
  followUp: { intervals: 0, runMs: fraction, tokens: fraction, parallelWorkIncluded: true, overlappingRuns: 0,
    measured: 0, tokensUnknown: 0, live: 0, endedTimeUnknown: 0 },
  topModelSequences: [], skills: { recordedRuns: 0, runs: 0, rows: [] },
  comparisons: { rows: [], total: 0, cursor: null },
});
const drilldownPayload = (period: string): AnalysisDrilldownView => ({
  head: headOf(period), source: "checkNg", total: 0, cursor: null, tab: "tasks", rows: [],
});
const acceptedTotals = { leadMedianMs: 0, submits: 0, questions: 0, deliverablePrs: 0, time: { review: 0, answer: 0, ai: 0, other: 0 },
  waits: { away: 0, otherTasks: 0, thisTask: 0 },
  answerItems: { total: 0, choice: 0, recommended: 0, recommendable: 0, other: 0, stop: 0, unmatched: 0 },
  decisions: { ...decisionCounts, total: 0, unclassifiedInstructions: 0, by: { user: decisionCounts, ai: decisionCounts } },
  questionsReplaced: 0, noQuestions: 0, passedNoQuestions: 0, rounds: { first: { ms: 0, tokens: 0 }, later: { ms: 0, tokens: 0 } } };
const taskCounts = { passed: 0, reworked: 0, stopped: 0, doneUnaccepted: 0, accepted: 0, finished: 0, share: null };
const tasksFullPayload = (period: string) => ({
  head: headOf(period), counts: { value: taskCounts, previous: null }, accepted: { value: acceptedTotals, previous: null },
  judgments: { value: { answers: 0, accepts: 0, sendBacks: 0, stops: 0 }, previous: null },
  waitingForUser: { value: { review: 0, answer: 0 }, previous: null },
  waitAges: { value: { under1Day: 0, from1To3Days: 0, from3To7Days: 0, atLeast7Days: 0 }, previous: null },
  ever: null, breakdown: null, activeWork: [],
  unfinished: { tasks: 0, time: { review: 0, answer: 0 }, waits: { away: 0, otherTasks: 0, thisTask: 0 } },
});
const usageCostPayload = (period: string) => ({ head: headOf(period), total: { cost: 0, tokens: 0 }, unpriced: 0, unrecorded: 0, models: [], weeks: [],
  tokens: { total: 0, models: [] }, totals: { day: [], week: [], month: [] } });
const tasksCostPayload = (period: string): AnalysisTasksCostView => ({ head: headOf(period), daily: [], aiMsMedian: null,
  counts: { value: { accepted: 0, unpriced: 0, unrecorded: 0, median: null, roles: { owner: 0, worker: 0, reviewer: 0 } }, previous: null },
  perTask: { models: [], day: [], week: [], month: [] } });
const unitListPayload = (period: string) => ({ head: headOf(period), total: 0, rows: [], cursor: null });

type Ask = { url: URL; view: string | null; path: string };
type Stub = { asks: Ask[]; failOnce: Set<string>; holdCore28: boolean; releaseCore28: () => void; held: boolean; accepted: number };

function stubAnalysisFetch(): Stub {
  const asks: Ask[] = [];
  const failOnce = new Set<string>();
  let resolveHeld: (() => void) | null = null;
  const stub: Stub = { asks, failOnce, holdCore28: false, releaseCore28: () => { resolveHeld?.(); }, held: false, accepted: 1 };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://fixture");
    const view = url.searchParams.get("view");
    const period = url.searchParams.get("period") ?? "7d";
    const path = url.pathname;
    asks.push({ url, view, path });
    const group = path.split("/").at(-1) ?? "";
    const key = group === "tasks" ? "tasks" : group === "usage" ? "usage" : group;
    const accepted = stub.accepted;
    if (failOnce.delete(`${key}:${view ?? "full"}`)) return new Response("unavailable", { status: 503 });
    if (stub.holdCore28 && url.pathname.endsWith("/analysis/tasks") && view === "core" && url.searchParams.get("period") === "28d") {
      stub.held = true;
      await new Promise<void>(resolve => { resolveHeld = resolve; });
    }
    if (path.endsWith("/analysis/tasks")) {
      if (view === "core") {
        const payload = corePayload(period);
        payload.counts.value.accepted = accepted;
        return Response.json(payload);
      }
      if (view === "waiting") return Response.json(waitingPayload(period));
      if (view === "check") {
        const detail = checkPayload(period);
        return Response.json({ ...detail, comparisons: {
          ...detail.comparisons, cursor: url.searchParams.has("cursor") ? null : "more-comparisons",
        } });
      }
      if (view === "breakdown") return Response.json({ head: headOf(period), breakdown: { by: "model", rows: [], total: 0, cursor: null } });
      return Response.json(tasksFullPayload(period));
    }
    if (path.endsWith("/analysis/usage")) {
      if (view === "cost") return Response.json(usageCostPayload(period));
      return Response.json({ head: headOf(period), counts: { value: { launches: 0, runMs: 0, live: 0, newConversations: 0,
        tokens: { output: 0, input: 0, cache: 0 }, tokensUnknown: 0, tasks: 0, wasted: { stopped: 0, stalled: 0 } }, previous: null },
        ever: null, breakdown: null });
    }
    if (path.endsWith("/analysis/compare") && view !== "choices") return Response.json({ by: "check", head: headOf(period),
      counted: { all: 0, unpriced: 0, unrecorded: 0, skillsUnknown: 0 }, total: 0, cursor: null, rows: [], detail: null });
    if (path.endsWith("/analysis/list")) {
      if (view === "drilldown") return Response.json(drilldownPayload(period));
      return Response.json(unitListPayload(period));
    }
    throw new Error("Unexpected HTTP " + url.pathname + url.search);
  }));
  return stub;
}

// ---- IntersectionObserver control ----
class MockIntersectionObserver {
  targets = new Set<Element>();
  readonly root = null;
  readonly rootMargin: string;
  readonly thresholds = [0];
  constructor(readonly callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    this.rootMargin = options?.rootMargin ?? "0px";
    observerInstances.push(this);
  }
  observe(target: Element) { this.targets.add(target); }
  unobserve(target: Element) { this.targets.delete(target); }
  disconnect() { this.targets.clear(); }
  takeRecords(): IntersectionObserverEntry[] { return []; }
}
const observerInstances: MockIntersectionObserver[] = [];
function observeLayer(element: Element, prefetch: boolean, isIntersecting: boolean) {
  act(() => {
    for (const observer of observerInstances) {
      if ((parseFloat(observer.rootMargin) > 0) === prefetch && observer.targets.has(element)) {
        observer.callback([{ target: element, isIntersecting, intersectionRatio: isIntersecting ? 1 : 0 } as IntersectionObserverEntry],
          observer as unknown as IntersectionObserver);
      }
    }
  });
}
const nearLayer = (element: Element) => observeLayer(element, true, true);
const farLayer = (element: Element) => observeLayer(element, true, false);
const showLayer = (element: Element) => observeLayer(element, false, true);
const hideLayer = (element: Element) => observeLayer(element, false, false);

function RebuildButton() {
  const { rebuild } = useAnalysisRebuild();
  return <button onClick={() => void rebuild()}>{i18n.t("analysis:rebuild.action")}</button>;
}

function LayersHarness({ span, check = null, drill = null, rebuild = false }:
  { span: Span; check?: string | null; drill?: DrilldownSelection | null; rebuild?: boolean }) {
  const [scrollRoot, setScrollRoot] = useState<HTMLElement | null>(null);
  const core = useCore(null, span);
  const usageCost = useUsageCost(null, span, scrollRoot);
  const waiting = useWaiting(null, span, scrollRoot);
  const checkDetail = useCheckDetail(null, span, check);
  const drilldown = useDrilldown(null, span, drill);
  return <div ref={setScrollRoot} data-scroll-root="">
    {rebuild && <RebuildButton />}
    <output data-value="core">{core.data ? "ready" : core.isError ? "error" : "empty"}</output>
    <output data-value="core-period">{core.data?.head.period.from ?? "none"}</output>
    <output data-value="core-accepted">{core.data?.counts.value.accepted}</output>
    <output data-value="core-placeholder">{String(core.isPlaceholderData)}</output>
    <div ref={usageCost.ref} data-layer="cost">
      <output data-value="cost">{usageCost.usage.data ? "ready" : usageCost.usage.isError ? "error" : "empty"}</output>
    </div>
    <div ref={waiting.ref} data-layer="waiting">
      <output data-value="waiting">{waiting.waiting.data ? "ready" : "empty"}</output>
    </div>
    <output data-value="check">{checkDetail.data ? "ready" : checkDetail.isError ? "error" : "empty"}</output>
    {checkDetail.hasNextPage && <button onClick={() => void checkDetail.fetchNextPage()}>More comparisons</button>}
    <output data-value="drilldown">{drilldown.data ? "ready" : "empty"}</output>
  </div>;
}

type Store = ReturnType<typeof createWorkspaceStore>;
function Surface({ client, store, data, children }: { client: QueryClient; store: Store; data: WorkspaceData; children: ReactNode }) {
  useLayoutEffect(() => { publishWorkspace(store, data); }, [store, data]);
  return <QueryClientProvider client={client}><WorkspaceContext value={store}><AnalysisLiveProvider>{children}</AnalysisLiveProvider></WorkspaceContext></QueryClientProvider>;
}
function setup(data: WorkspaceData) {
  const client = makeClient();
  const store = createWorkspaceStore(data);
  const surface = (current: WorkspaceData, props: Parameters<typeof LayersHarness>[0]) =>
    <Surface client={client} store={store} data={current}><LayersHarness {...props} /></Surface>;
  return { client, store, surface };
}
function makeClient() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  receiveFullIndex(client, indexOf(tree()));
  cleanups.push(() => client.clear());
  return client;
}
const output = (view: ReturnType<typeof render>, name: string) => view.container.querySelector(`[data-value="${name}"]`)?.textContent;

test("the first analysis request starts while its response codec is loading", async () => {
  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  const stub = stubAnalysisFetch();
  const codecs = await import("../src/features/analysis/codecs");
  let releaseCodec!: (module: typeof codecs) => void;
  const loading = new Promise<typeof codecs>(resolve => { releaseCodec = resolve; });
  vi.spyOn(analysisCodecsModule, "load").mockReturnValue(loading);
  const data = screenData();
  const { surface } = setup(data);
  const view = render(surface(data, { span: { period: "7d" } }));
  try {
    await waitFor(() => expect(stub.asks.some(ask => ask.view === "core")).toBe(true));
    expect(output(view, "core")).toBe("empty");
  } finally {
    releaseCodec(codecs);
  }
  await waitFor(() => expect(output(view, "core")).toBe("ready"));
});

test("a section below the first screen is read when it comes near, and a check or drill-down when it is chosen", async () => {
  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  const stub = stubAnalysisFetch();
  const data = screenData();
  const { surface } = setup(data);
  const span: Span = { period: "7d" };
  const view = render(surface(data, { span }));
  await waitFor(() => expect(output(view, "core")).toBe("ready"));
  const views = (period = "7d") => stub.asks.filter(({ url }) => url.searchParams.get("period") === period)
    .map(ask => `${ask.path.split("/").at(-1)}:${ask.view ?? ""}`).sort();
  expect(views()).toEqual(["tasks:core"]);

  const layer = (name: string) => view.container.querySelector(`[data-layer="${name}"]`)!;
  nearLayer(layer("cost")); showLayer(layer("cost"));
  await waitFor(() => expect(output(view, "cost")).toBe("ready"));
  expect(views()).toEqual(["tasks:core", "usage:cost"]);
  nearLayer(layer("waiting")); showLayer(layer("waiting"));
  await waitFor(() => expect(output(view, "waiting")).toBe("ready"));
  expect(views()).toEqual(["tasks:core", "tasks:waiting", "usage:cost"]);

  view.rerender(surface(data, { span, check: "K42", drill: { source: "checkNg" } }));
  await waitFor(() => expect(output(view, "check")).toBe("ready"));
  await waitFor(() => expect(output(view, "drilldown")).toBe("ready"));
  expect(stub.asks.filter(ask => ask.view === "check")).toHaveLength(1);
  expect(stub.asks.find(ask => ask.view === "check")!.url.searchParams.get("check")).toBe("K42");
  const drillRequest = stub.asks.find(ask => ask.view === "drilldown")!;
  expect(drillRequest.url.searchParams.get("set")).toBe("accepted");
  expect(drillRequest.url.searchParams.get("source")).toBe("checkNg");
  act(() => { view.getByRole("button", { name: "More comparisons" }).click(); });
  await waitFor(() => expect(view.queryByRole("button", { name: "More comparisons" })).toBeNull());
  expect(stub.asks.filter(ask => ask.view === "check").map(ask => ask.url.searchParams.get("cursor"))).toEqual([null, "more-comparisons"]);

  for (const name of ["cost", "waiting"]) { hideLayer(layer(name)); farLayer(layer(name)); }
  view.rerender(surface(data, { span: { period: "28d" } }));
  await waitFor(() => expect(output(view, "core-period")).toBe("2026-11-21"));
  expect(views("28d")).toEqual(["tasks:core"]);
  nearLayer(layer("cost"));
  await waitFor(() => expect(views("28d")).toEqual(["tasks:core", "usage:cost"]));
});

test("a revision refetches only visible sections; an off-screen one refetches when it returns to view", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  const stub = stubAnalysisFetch();
  const data = screenData();
  const { client, surface } = setup(data);
  const span: Span = { period: "7d" };
  const view = render(surface(data, { span }));
  await waitFor(() => expect(output(view, "core")).toBe("ready"));
  const layer = (name: string) => view.container.querySelector(`[data-layer="${name}"]`)!;
  for (const name of ["cost", "waiting"]) {
    nearLayer(layer(name)); showLayer(layer(name));
    await waitFor(() => expect(output(view, name)).toBe("ready"));
  }
  hideLayer(layer("waiting"));
  const count = (name: string) => stub.asks.filter(ask => ask.view === name).length;
  expect([count("cost"), count("waiting")]).toEqual([1, 1]);

  const index = client.getQueryData<ProjectedIndexDTO>(["index"])!;
  const nextData = { ...data, info: { ...data.info, rev: data.info.rev + 1 } };
  act(() => { receiveFullIndex(client, { ...index, rev: index.rev + 1 }); });
  view.rerender(surface(nextData, { span }));
  await act(async () => { await vi.advanceTimersByTimeAsync(FRESH_AFTER_MS + 30); });
  await waitFor(() => expect(count("cost")).toBe(2));
  expect(count("waiting")).toBe(1);

  showLayer(layer("waiting"));
  await waitFor(() => expect(count("waiting")).toBe(2));
  expect(count("cost")).toBe(2);
});

test("entering a prefetched layer during a revision waits for the visible refresh", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  const stub = stubAnalysisFetch();
  const data = screenData();
  const { client, surface } = setup(data);
  const span: Span = { period: "7d" };
  const view = render(surface(data, { span }));
  await waitFor(() => expect(output(view, "core")).toBe("ready"));
  const waiting = view.container.querySelector('[data-layer="waiting"]')!;
  nearLayer(waiting);
  await waitFor(() => expect(output(view, "waiting")).toBe("ready"));
  const count = () => stub.asks.filter(ask => ask.view === "waiting").length;
  expect(count()).toBe(1);

  const index = client.getQueryData<ProjectedIndexDTO>(["index"])!;
  act(() => { receiveFullIndex(client, { ...index, rev: index.rev + 1 }); });
  view.rerender(surface({ ...data, info: { ...data.info, rev: data.info.rev + 1 } }, { span }));

  farLayer(waiting);
  nearLayer(waiting);
  showLayer(waiting);
  await act(async () => { await vi.advanceTimersByTimeAsync(50); });
  expect(count()).toBe(1);

  await act(async () => { await vi.advanceTimersByTimeAsync(FRESH_AFTER_MS); });
  await waitFor(() => expect(count()).toBe(2));
});

test("a revision does not refetch a panel first opened at the new revision", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const stub = stubAnalysisFetch();
  const data = screenData();
  const { client, surface } = setup(data);
  const span: Span = { period: "7d" };
  const view = render(surface(data, { span }));
  await waitFor(() => expect(output(view, "core")).toBe("ready"));

  const index = client.getQueryData<ProjectedIndexDTO>(["index"])!;
  const nextData = { ...data, info: { ...data.info, rev: data.info.rev + 1 } };
  act(() => { receiveFullIndex(client, { ...index, rev: index.rev + 1 }); });
  view.rerender(surface(nextData, { span, check: "K42" }));
  await waitFor(() => expect(output(view, "check")).toBe("ready"));
  await act(async () => { await vi.advanceTimersByTimeAsync(FRESH_AFTER_MS + 50); });
  expect(stub.asks.filter(ask => ask.view === "check")).toHaveLength(1);
  expect(stub.asks.filter(ask => ask.view === "core")).toHaveLength(2);
});

test("the open detail and task list refresh once while a closed detail stays idle", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const stub = stubAnalysisFetch();
  const data = screenData();
  const { client, store } = setup(data);
  const span = { period: "7d" } as const;
  function Detail() {
    const read = useTasksView(null, span, "day", null);
    return <output>{read.data ? "Detail ready" : "Detail loading"}</output>;
  }
  function List() {
    const read = useUnitList(null, span, { set: "finished", value: null, group: null, member: null });
    return <output>{read.data ? "List ready" : "List loading"}</output>;
  }
  const surface = (current: WorkspaceData, open: boolean) => <Surface client={client} store={store} data={current}>
    {open && <><Detail /><Detail /></>}
    <List />
  </Surface>;
  const view = render(surface(data, true));
  await view.findByText("List ready");
  expect(await view.findAllByText("Detail ready")).toHaveLength(2);
  const counts = () => ["/analysis/tasks", "/analysis/list"].map(path => stub.asks.filter(ask => ask.path.endsWith(path)).length);
  expect(counts()).toEqual([1, 1]);

  const advance = async (revision: number, open: boolean) => {
    const index = client.getQueryData<ProjectedIndexDTO>(["index"])!;
    act(() => { receiveFullIndex(client, { ...index, rev: index.rev + 1 }); });
    view.rerender(surface({ ...data, info: { ...data.info, rev: data.info.rev + revision } }, open));
    await act(async () => { await vi.advanceTimersByTimeAsync(FRESH_AFTER_MS + 50); });
  };
  await advance(1, true);
  await waitFor(() => expect(counts()).toEqual([2, 2]));
  await advance(2, false);
  await waitFor(() => expect(counts()).toEqual([2, 3]));
});

test("an open detail reads a new period when it comes back into view", async () => {
  const stub = stubAnalysisFetch();
  const data = screenData();
  const { client, store } = setup(data);
  function Detail({ span }: { span: Span }) {
    const { data: view } = useTasksView(null, span, "day", null);
    return <output>{view?.head.period.from}</output>;
  }
  const surface = (period: "7d" | "28d", visible: boolean) => <Surface client={client} store={store} data={data}>
    <AnalysisReadVisibility value={visible}><Detail span={{ period }} /></AnalysisReadVisibility>
  </Surface>;
  const view = render(surface("7d", true));
  await view.findByText("2026-12-12");
  await act(async () => { view.rerender(surface("28d", false)); });
  const periods = () => stub.asks.map(ask => ask.url.searchParams.get("period"));
  expect(periods()).toEqual(["7d"]);
  view.rerender(surface("28d", true));
  await view.findByText("2026-11-21");
  expect(periods()).toEqual(["7d", "28d"]);
});

test("a hidden tab does not refresh; becoming visible refreshes stale visible layers once and recovers a failed one", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  let visibility: DocumentVisibilityState = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  cleanups.push(() => { delete (document as { visibilityState?: DocumentVisibilityState }).visibilityState; });
  const setVisibility = (next: DocumentVisibilityState) => {
    visibility = next;
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  };
  const stub = stubAnalysisFetch();
  stub.failOnce.add("usage:cost");
  const data = screenData();
  const { client, surface } = setup(data);
  const span: Span = { period: "7d" };
  const view = render(surface(data, { span }));
  await waitFor(() => expect(output(view, "core")).toBe("ready"));
  const layer = (name: string) => view.container.querySelector(`[data-layer="${name}"]`)!;
  nearLayer(layer("cost")); showLayer(layer("cost"));
  await waitFor(() => expect(output(view, "cost")).toBe("error"));
  nearLayer(layer("waiting")); showLayer(layer("waiting"));
  await waitFor(() => expect(output(view, "waiting")).toBe("ready"));
  hideLayer(layer("waiting"));
  const waitingReads = () => stub.asks.filter(ask => ask.view === "waiting").length;
  const countOf = (name: string) => stub.asks.filter(ask => ask.view === name).length;
  const before = { core: countOf("core"), cost: countOf("cost") };

  setVisibility("hidden");
  const index = client.getQueryData<ProjectedIndexDTO>(["index"])!;
  const nextData = { ...data, info: { ...data.info, rev: data.info.rev + 1 } };
  act(() => { receiveFullIndex(client, { ...index, rev: index.rev + 1 }); });
  view.rerender(surface(nextData, { span }));
  await act(async () => { await vi.advanceTimersByTimeAsync(FRESH_AFTER_MS + 100); });
  expect(countOf("core")).toBe(before.core);
  expect(countOf("cost")).toBe(before.cost);

  setVisibility("visible");
  await act(async () => { await recoverReads(client); });
  await waitFor(() => expect(output(view, "cost")).toBe("ready"));
  await waitFor(() => expect(countOf("core")).toBe(before.core + 1));
  expect(countOf("cost")).toBe(before.cost + 1);

  expect(waitingReads()).toBe(1);
  await act(async () => { await recoverReads(client); });
  expect(countOf("core")).toBe(before.core + 1);
  expect(countOf("cost")).toBe(before.cost + 1);
});

test("a reused analysis layer scrolls to the top when its place changes and keeps scroll otherwise", async () => {
  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  stubAnalysisFetch();
  const data = screenData();
  const client = makeClient();
  const store = createWorkspaceStore(data);
  const span = { period: "7d" } as const;
  const place = (day: string) => ({ span, list: null, card: null,
    drill: normalizeDrill({ source: "checkNg", tab: "tasks", days: { from: day, to: day } }) });
  const surface = (current: ReturnType<typeof place>) =>
    <Surface client={client} store={store} data={data}><AnalysisLayerPane place={current} project={null} /></Surface>;
  const view = render(surface(place("2026-12-12")));
  const pane = view.container.querySelector<HTMLElement>('[data-analysis-layer="drill"]')!;
  pane.scrollTop = 80;
  view.rerender(surface(place("2026-12-13")));
  expect(pane.scrollTop).toBe(0);
  pane.scrollTop = 40;
  view.rerender(surface(place("2026-12-13")));
  expect(pane.scrollTop).toBe(40);
});

test("a check's detail keeps what its filters do not count when they leave no task, says so, and opens the check's settings", async () => {
  stubAnalysisFetch();
  const data = screenData();
  const place = { ...analysisHome(), check: "K42", filters: { size: "small" } };
  useViewStore.setState({ navigationReady: true, project: "P100", analysis: place });
  cleanups.push(() => useViewStore.setState({ project: null, analysis: null, beside: null }));
  const view = render(<Surface client={makeClient()} store={createWorkspaceStore(data)} data={data}><AnalysisLayerPane place={place} project="P100" /></Surface>);
  await waitFor(() => expect(view.getByText(i18n.t("analysis:empty.filtered"))).toBeTruthy());
  expect(view.getByText(i18n.t("analysis:overview.row.checkTurns"))).toBeTruthy();
  expect(view.getByText(i18n.t("analysis:issues.belowWhole"))).toBeTruthy();
  act(() => view.getByRole("button", { name: i18n.t("analysis:issues.pass") }).click());
  act(() => view.getByRole("button", { name: i18n.t("analysis:issues.catalog") }).click());
  expect(useViewStore.getState()).toMatchObject({ analysis: { check: "K42" }, changes: null, beside: "check-catalog:P100/K42" });
});

test("a check's number is said once on a phone, by the sheet's title, and before the heading where no title says it", async () => {
  stubAnalysisFetch();
  const data = screenData();
  const place = { ...analysisHome(), check: "K42" };
  useViewStore.setState({ navigationReady: true, project: "P100", analysis: place });
  const phone = narrowScreen(true);
  cleanups.push(() => useViewStore.setState({ project: null, analysis: null }), phone.restore);
  const view = render(<Surface client={makeClient()} store={createWorkspaceStore(data)} data={data}><AnalysisLayers place={place} project="P100" days={null} /></Surface>);
  const heading = await view.findByRole("heading", { level: 3, name: "Check 42" });
  expect(view.getByRole("dialog", { name: `${i18n.t("analysis:overview.checkDetail")} K42` }).textContent!.match(/K42/g)).toHaveLength(1);
  phone.set(false);
  expect(heading.textContent).toBe("K42Check 42");
});

test("a read dropped because the connection was not up yet is made once it is, though nothing has changed since", async () => {
  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  const stub = stubAnalysisFetch();
  useConnection.setState({ offline: true });
  cleanups.push(() => useConnection.setState({ offline: false }));
  const data = screenData();
  const { client, surface } = setup(data);
  const view = render(surface(data, { span: { period: "7d" } }));
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(output(view, "core")).toBe("empty");
  await act(async () => { useConnection.setState({ offline: false }); await recoverReads(client); });
  await waitFor(() => expect(output(view, "core")).toBe("ready"));
  expect(stub.asks.filter(ask => ask.view === "core")).toHaveLength(1);
});

test("a visible layer that failed recovers on the next revision", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  const stub = stubAnalysisFetch();
  stub.failOnce.add("tasks:core");
  const data = screenData();
  const { client, surface } = setup(data);
  const view = render(surface(data, { span: { period: "7d" } }));
  await waitFor(() => expect(output(view, "core")).toBe("error"));
  const index = client.getQueryData<ProjectedIndexDTO>(["index"])!;
  const nextData = { ...data, info: { ...data.info, rev: data.info.rev + 1 } };
  act(() => { receiveFullIndex(client, { ...index, rev: index.rev + 1 }); });
  view.rerender(surface(nextData, { span: { period: "7d" } }));
  await act(async () => { await vi.advanceTimersByTimeAsync(FRESH_AFTER_MS + 50); });
  await waitFor(() => expect(output(view, "core")).toBe("ready"));
  expect(stub.asks.filter(ask => ask.path.endsWith("/analysis/tasks") && ask.view === "core")).toHaveLength(2);
});

test("a new choice is drawn once, when the last read of it is in, a read within a read too; its control answers at once, and a failed read holds nothing until it is chosen again", async () => {
  const held = new Map<string, () => void>(), broken = new Set<string>();
  let hold = false;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://fixture"), view = url.searchParams.get("view")!, period = url.searchParams.get("period")!;
    if (hold) await new Promise<void>(resolve => { held.set(view, resolve); });
    if (broken.has(view)) return new Response("unavailable", { status: 503 });
    return Response.json(view === "core" ? corePayload(period) : checkPayload(period));
  }));
  function Days() { const { span } = useChosenNow(); return <output data-testid="chosen">{"period" in span && span.period}</output>; }
  function Within({ span }: { span: Span }) {
    return <ReadPart reads={[useCheckDetail(null, span, "K42")]} skeleton="…">{([data]) => (data as { pages: { head: { period: { from: string } } }[] }).pages[0]!.head.period.from}</ReadPart>;
  }
  function Around({ span }: { span: Span }) {
    return <>{"period" in span && span.period} <ReadPart reads={[useCore(null, span)]} skeleton="…">{([data]) =>
      <>{(data as AnalysisTasksCoreView).head.period.from} <Within span={span} /></>}</ReadPart></>;
  }
  const data = screenData(), client = makeClient(), store = createWorkspaceStore(data), drawn: string[] = [];
  const surface = (span: Span) => <Surface client={client} store={store} data={data}>
    <Swap choice={{ project: null, span, filters: {} }}>{shown => <><Days /><p data-testid="body"><Around span={shown.span} /></p></>}</Swap></Surface>;
  const view = render(surface({ period: "7d" })), body = () => view.getByTestId("body").textContent!;
  const week = "7d 2026-12-12 2026-12-12", month = "28d 2026-11-21 2026-11-21";
  await waitFor(() => expect(body()).toBe(week));
  const watch = new MutationObserver(() => { if (drawn.at(-1) !== body()) drawn.push(body()); });
  watch.observe(view.container, { subtree: true, childList: true, characterData: true });
  cleanups.push(() => watch.disconnect());
  const choose = async (period: "7d" | "28d") => {
    client.removeQueries({ queryKey: ["analysis-view"], type: "inactive" });
    held.clear(); drawn.length = 0; hold = true;
    view.rerender(surface({ period }));
    expect(view.getByTestId("chosen").textContent).toBe(period);
    // Both are asked at once, not one after the other.
    await waitFor(() => expect([...held.keys()].sort()).toEqual(["check", "core"]));
  };
  const answer = (name: string) => act(async () => held.get(name)!());
  for (const [period, first, last, before, after] of [["28d", "core", "check", week, month], ["7d", "check", "core", month, week]] as const) {
    await choose(period);
    await answer(first);
    expect(body()).toBe(before);
    await answer(last);
    await waitFor(() => expect(body()).toBe(after));
    expect(drawn.filter(text => text !== before)).toEqual([after]);
  }
  broken.add("check");
  await choose("28d");
  await answer("check");
  await answer("core");
  await waitFor(() => expect(view.container.querySelector("[data-read-failure]")).not.toBeNull());
  expect(body().startsWith("28d 2026-11-21 ")).toBe(true);
  // Chosen again it is read again, however lately it failed.
  broken.clear(); hold = false;
  view.rerender(surface({ period: "7d" }));
  await waitFor(() => expect(body()).toBe(week));
  view.rerender(surface({ period: "28d" }));
  await waitFor(() => expect(body()).toBe(month));
});

test("while a new choice of a tab is read, the skill used most is read beside its detail, and the checks stay marked as sorted", async () => {
  const asked: string[] = [], waiting: (() => void)[] = [];
  let hold = false;
  const side = { count: 12, good: 9, cost: 1, priced: 12, tokens: 1, relativeCost: 1, sized: 12, aiMs: 1000 };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const { pathname, searchParams: ask } = new URL(String(input), "http://fixture"), period = ask.get("period")!, by = ask.get("by");
    if (hold) { asked.push(`${by} ${ask.get("key") ?? ask.get("order") ?? ""}`.trim()); await new Promise<void>(resolve => { waiting.push(resolve); }); }
    if (!pathname.endsWith("/compare")) return new Response("unavailable", { status: 503 });
    return Response.json({ by, head: headOf(period), counted: { all: 12, unpriced: 0, unrecorded: 0, skillsUnknown: 0 }, total: 1, cursor: null, detail: null,
      rows: [by === "skill" ? { key: "draft-reply", used: side, unused: side, quality: "unclear", costDifference: "unclear" }
        : { key: "K1", label: "Check 1", folder: null, judged: 9, firstNg: 3, ng: 4, mostNg: 2, regressed: 1, repeated: 2, rework: { total: 1, median: 1 }, weeks: [] }] });
  }));
  const data = screenData(), store = createWorkspaceStore(data), client = makeClient();
  const surface = (Tab: typeof SkillTab | typeof IssueTab, filters: { size?: "small" }) => <Surface client={client} store={store} data={data}>
    <Swap choice={{ project: null, span: { period: "7d" }, filters }}>{shown => <Tab {...shown} open={() => {}} openList={() => {}} openCheck={() => {}} root={null} />}</Swap></Surface>;
  const view = render(surface(SkillTab, {}));
  await waitFor(() => expect(view.container.textContent).toContain("75%"));
  hold = true;
  view.rerender(surface(SkillTab, { size: "small" }));
  await waitFor(() => expect(asked).toEqual(expect.arrayContaining(["skill", "skill draft-reply"])));

  hold = false;
  await act(async () => { waiting.splice(0).forEach(answer => answer()); });
  view.rerender(surface(IssueTab, {}));
  const sorted = () => view.container.querySelectorAll('[aria-sort="descending"]').length;
  await waitFor(() => expect(sorted()).toBe(1));
  hold = true;
  fireEvent.click(view.getByText(i18n.t("analysis:overview.metric.repeated")));
  await waitFor(() => expect(asked).toContain("check repeated"));
  expect(sorted()).toBe(1);
});

test("the previous value stays shown while another span is loading", async () => {
  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  const stub = stubAnalysisFetch();
  stub.holdCore28 = true;
  const data = screenData();
  const { surface } = setup(data);
  const view = render(surface(data, { span: { period: "7d" } }));
  await waitFor(() => expect(output(view, "core")).toBe("ready"));
  expect(output(view, "core-period")).toBe("2026-12-12");
  expect(output(view, "core-placeholder")).toBe("false");

  view.rerender(surface(data, { span: { period: "28d" } }));
  await waitFor(() => expect(stub.held).toBe(true));
  expect(output(view, "core")).toBe("ready");
  expect(output(view, "core-period")).toBe("2026-12-12");
  expect(output(view, "core-placeholder")).toBe("true");
  stub.releaseCore28();
  await waitFor(() => expect(output(view, "core-period")).toBe("2026-11-21"));
  expect(output(view, "core-placeholder")).toBe("false");
});

test("rebuilding while a new period is loading shows the rebuilt result for that period", async () => {
  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  const stub = stubAnalysisFetch();
  vi.spyOn(api, "runWithin").mockImplementation(async () => {
    stub.accepted = 30;
    stub.holdCore28 = false;
    return { rebuiltAt: "2026-12-18T12:00:00Z", durationMs: 1, tasks: 30, units: 30, runs: 80 };
  });
  const data = screenData();
  const { surface } = setup(data);
  const view = render(surface(data, { span: { period: "7d" }, rebuild: true }));
  await waitFor(() => expect(output(view, "core-period")).toBe("2026-12-12"));

  stub.holdCore28 = true;
  view.rerender(surface(data, { span: { period: "28d" }, rebuild: true }));
  try {
    await waitFor(() => expect(stub.held).toBe(true));
    expect(output(view, "core-placeholder")).toBe("true");
    act(() => view.getByRole("button", { name: i18n.t("analysis:rebuild.action") }).click());
    await waitFor(() => expect(output(view, "core-period")).toBe("2026-11-21"));
    expect(output(view, "core-accepted")).toBe("30");
    expect(output(view, "core-placeholder")).toBe("false");
    expect(stub.asks.filter(ask => ask.view && ask.view !== "core")).toEqual([]);
  } finally {
    await act(async () => stub.releaseCore28());
  }
  expect(output(view, "core-accepted")).toBe("30");
});

test("a period with more changes than one page holds has all of them", async () => {
  const at = "2026-12-14T01:00:00Z";
  const change = (id: number) => ({ id: `policy:P1:${id + 1}`, kind: "policy", target: { id: "P1", title: "Policy", project: "P100" },
    firstAt: at, lastAt: at, editsInHistory: [at] });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://fixture"), next = url.searchParams.has("cursor");
    return Response.json({ head: { ...headOf("7d"), scope: "subtree", generatedAt: at }, total: 101, cursor: next ? null : "page-2",
      changes: next ? [change(100)] : Array.from({ length: 100 }, (_, at) => change(at)) });
  }));
  const data = screenData(), client = makeClient(), store = createWorkspaceStore(data);
  function Count() { return <output>{useChangeDates(null, { period: "7d" }, ["policy"]).data?.changes.length}</output>; }
  const view = render(<Surface client={client} store={store} data={data}><Count /></Surface>);
  await view.findByText("101");
});

test("a change come to from elsewhere can be left where scrolling into view answers with a promise", () => {
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => Promise.resolve() as unknown as void);
  const data = screenData(), client = makeClient(), store = createWorkspaceStore(data);
  const tab = (change?: string) => <Surface client={client} store={store} data={data}>
    <ChangeTab project={null} span={{ period: "28d" }} filters={{ change }} root={null} open={() => {}} openList={() => {}} /></Surface>;
  const view = render(tab("check:1"));
  expect(scroll).toHaveBeenCalled();
  view.rerender(tab());
  expect(view.container.querySelector("[data-analysis-section]")).toBeNull();
  // Both states are asked for in one read, each as a value of its own.
  const asked = vi.mocked(fetch).mock.calls.map(([url]) => new URL(String(url), "http://fixture")).find(url => url.searchParams.has("state"));
  expect(asked?.searchParams.getAll("state")).toEqual(["waiting", "different"]);
  scroll.mockRestore();
});

test("every model in a crowded chart keeps its name at a phone's width, told from the other dots, and no name covers another or is crossed by a line", () => {
  const dots = [["sonnet-5-6(high)", 117, 38, 7], ["opus-5-6(medium)", 91, 64, 11], ["opus-5-5(high)", 149, 87, 16], ["opus-5-5(medium)", 133, 101, 9], ["opencode-go/deepseek-v4.1-flash(high)", 136, 95, 5],
    ["sonnet-5-5(high)", 80, 163, 6], ["gpt-6.2-sol(high)", 110, 163, 10], ["gemini-4-neon(high)", 226, 184, 10]] as const;
  const names = placeLabels(dots.map(([key, x, y, r]) => ({ key, name: key, x, y, r })), { left: 36, width: 288, height: 240 });
  expect(names).toHaveLength(dots.length);
  const over = (name: typeof names[number], x: number, y: number, half = 8) => x > name.x && x < name.x + name.key.length * 6.4 && Math.abs(y - name.y) < half;
  for (const name of names.filter(name => !name.line)) {
    const gap = ([, x, y, r]: typeof dots[number]) => Math.hypot(Math.max(name.x - x, 0, x - name.x - name.key.length * 6.4), Math.max(Math.abs(y - name.y) - 8, 0)) - r;
    expect([...dots].sort((a, b) => gap(a) - gap(b))[0]![0], "the dot nearest to a name without a line").toBe(name.key);
  }
  for (const name of names) for (const other of names) {
    if (other === name) continue;
    for (let at = 0; at <= 20; at++) {
      expect(over(name, other.x + other.key.length * 6.4 * at / 20, other.y, 16), `${name.key} / ${other.key}`).toBe(false);
      if (other.line) expect(over(name, other.line.x1 + (other.line.x2 - other.line.x1) * at / 20, other.line.y1 + (other.line.y2 - other.line.y1) * at / 20), `${name.key} / the line of ${other.key}`).toBe(false);
    }
  }
});

test("codecs route every analysis view without a cross-view union", () => {
  const codec = (...parts: unknown[]) => resolveAnalysisViewCodec(["analysis-view", "P1", ...parts]);
  expect(codec("tasks", "period=7d")).toBe(analysisTasksViewSchema);
  const taskBreakdownCodec = codec("tasks", "period=7d&view=breakdown&by=model")!;
  expect(taskBreakdownCodec).not.toBe(analysisTasksBreakdownViewSchema);
  expect(taskBreakdownCodec.safeParse({ pages: [{ head: headOf("7d"), breakdown: { by: "model", rows: [], total: 0, cursor: null } }], pageParams: [null] }).success).toBe(true);
  expect(codec("tasks", "period=7d&view=core")).toBe(analysisTasksCoreViewSchema);
  expect(codec("tasks", "period=7d&view=rework")).toBe(analysisTasksReworkViewSchema);
  expect(codec("tasks", "period=7d&view=waiting")).toBe(analysisTasksWaitingViewSchema);
  expect(codec("tasks", "period=7d&view=check&check=K42")?.safeParse({ pages: [checkPayload("7d")], pageParams: [null] }).success).toBe(true);
  expect(codec("tasks", "period=7d&view=process")).toBe(analysisTasksProcessViewSchema);
  expect(codec("compare", "period=7d&view=choices")).toBe(analysisCompareChoicesSchema);
  expect(codec("usage", "period=7d&view=history")).toBe(analysisUsageViewSchema);
  expect(codec("usage", "period=7d")).toBe(analysisUsageViewSchema);
  const usageBreakdownCodec = codec("usage", "period=7d&view=breakdown&by=model")!;
  expect(usageBreakdownCodec).not.toBe(analysisUsageBreakdownViewSchema);
  expect(usageBreakdownCodec.safeParse({ pages: [{ head: headOf("7d"), breakdown: { by: "model", since: null,
    filters: { model: null, effort: null, effortMissing: false }, counted: null, groups: null, series: null, rows: [], total: 0, cursor: null } }], pageParams: [null] }).success).toBe(true);
  expect(codec("usage", "period=7d&view=history-breakdown&by=skill")).toBe(analysisUsageHistoryBreakdownViewSchema);
  const usageChoicesCodec = codec("usage", "period=all&view=choices&by=model&limit=100")!;
  expect(usageChoicesCodec).not.toBe(analysisUsageChoicesViewSchema);
  expect(usageChoicesCodec.safeParse({ pages: [{ head: headOf("all"), by: "model", choices: [], total: 0, cursor: null }], pageParams: [null] }).success).toBe(true);
  expect(codec("usage", "period=7d&view=operations")).toBe(analysisUsageOperationsViewSchema);
  const dimensionCodec = codec("usage", "period=7d&view=dimensions&by=model")!;
  expect(dimensionCodec).not.toBe(analysisUsageDimensionsViewSchema);
  expect(dimensionCodec.safeParse({ pages: [dimensionsPayload("7d")], pageParams: [null] }).success).toBe(true);
  expect(codec("turns", "period=7d")).toBe(analysisTurnsViewSchema);
  expect(codec("turns", "period=7d&view=activity")).toBe(analysisTurnsActivityViewSchema);
  const listCodec = codec("list", "period=7d&set=finished&limit=100")!;
  expect(listCodec).not.toBe(analysisUnitListSchema);
  expect(listCodec.safeParse({ pages: [unitListPayload("7d")], pageParams: [null] }).success).toBe(true);
  const drillCodec = codec("list", "period=7d&view=drilldown&set=accepted&source=checkNg&tab=tasks")!;
  expect(drillCodec).not.toBe(analysisDrilldownViewSchema);
  expect(drillCodec.safeParse({ pages: [drilldownPayload("7d")], pageParams: [null] }).success).toBe(true);
  expect(codec("tasks", "period=7d&view=unknown")).toBeUndefined();
  expect(codec("usage", "period=7d&view=core")).toBeUndefined();
  expect(codec("turns", "period=7d&view=drilldown")).toBeUndefined();
  expect(codec("list", "period=7d&view=core")).toBeUndefined();
  expect(resolveAnalysisViewCodec(["analysis-view", "P1", "tasks"])).toBeUndefined();
});

test("the check history can open above its check detail and close first", () => {
  const url = new URLSearchParams("face=analysis&span=28d&check=K42&drill=checkNg&drillTab=history&drillTask=T5"
    + "&drillCheck=K42&drillMetric=firstNg&drillSubjectMissing=1");
  const place = readAnalysis(url)!;
  expect(place.drill).toEqual({ source: "checkNg", tab: "history", task: "T5", check: "K42", metric: "firstNg",
    cause: null, model: null, effort: null, subjectMissing: true });
  expect(readAnalysis(new URLSearchParams(analysisValues(place)))).toEqual(place);
  expect(analysisSurfaces(belowLayer(place, 1))).toEqual(["check:K42"]);
  expect(analysisSurfaces(belowLayer(place, 0))).toEqual([]);
  url.set("card", "7d");
  expect(analysisSurfaces(readAnalysis(url))).toEqual(["check:K42", expect.stringMatching(/^drill:/), "card"]);
});

test("drill-down links keep only the source's valid tab and filters", () => {
  const url = new URLSearchParams("face=analysis&drill=runFailures&drillTab=history&drillCheck=K42&drillTask=not-a-task"
    + "&drillMetric=firstNg&drillCause=model_limit&drillModel=opus&drillEffort=-&drillSubjectMissing=1");
  const place = readAnalysis(url)!;
  expect(place.drill).toEqual({ source: "runFailures", tab: "tasks", task: null, check: null, metric: null,
    cause: "model_limit", model: "opus", effort: "-", subjectMissing: false });
  const input = drilldownQuery(place.drill!);
  expect(input.effort).toBeNull();
  expect(input.effortMissing).toBe("true");
  expect(analysisListInput.safeParse({
    ...Object.fromEntries(Object.entries(input).filter(([key, val]) => key !== "effortMissing" && val !== null)),
    view: "drilldown", period: "7d", effortMissing: true,
  }).success).toBe(true);
  expect(new URLSearchParams(analysisValues({ ...place, drill: { ...place.drill!, check: "K42", tab: "history" } })).toString())
    .toBe("face=analysis&drill=runFailures&drillCause=model_limit&drillModel=opus&drillEffort=-");
  expect(readAnalysis(new URLSearchParams("face=analysis&span=28d"))).toEqual({ span: { period: "28d" }, list: null, card: null });
});

test("UsageHistoryDetails loads additional model and effort choices on demand without truncating past page 1", async () => {
  const client = makeClient();
  const data = screenData();
  const store = createWorkspaceStore(data);
  const emptyUsageCounts = {
    launches: 2, runMs: 1000, live: 0, newConversations: 1,
    tokens: { output: 10, input: 20, cache: 0 }, tokensUnknown: 0, tasks: 1, wasted: { stopped: 0, stalled: 0 },
  };
  const emptyTaskCounts = { passed: 1, reworked: 0, stopped: 0, doneUnaccepted: 0, accepted: 1, finished: 1, share: 1 };
  const point = { from: "2026-11-01", to: "2026-11-01", complete: true };
  const asks: URL[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://fixture");
    asks.push(url);
    const view = url.searchParams.get("view");
    const by = url.searchParams.get("by");
    const cursor = url.searchParams.get("cursor");
    if (url.pathname.endsWith("/analysis/tasks") && view === "cost") return Response.json(tasksCostPayload("7d"));
    if (url.pathname.endsWith("/analysis/tasks")) {
      const base = tasksFullPayload("7d");
      return Response.json({
        ...base,
        counts: { value: emptyTaskCounts, previous: null },
        series: { bucket: "day", points: [{ ...point, counts: emptyTaskCounts, accepted: base.accepted.value,
          judgments: base.judgments.value, waitingForUser: base.waitingForUser.value, waitAges: base.waitAges.value }] },
      });
    }
    if (url.pathname.endsWith("/analysis/usage") && view === "history") {
      return Response.json({
        head: headOf("7d"), counts: { value: emptyUsageCounts, previous: null }, ever: emptyUsageCounts,
        series: { bucket: "day", points: [{ ...point, counts: emptyUsageCounts }] }, breakdown: null,
      });
    }
    if (url.pathname.endsWith("/analysis/usage") && view === "history-breakdown") {
      return Response.json({
        head: headOf("7d"),
        breakdown: {
          by: by ?? "model", since: by === "skill" ? "2026-11-01" : null,
          filters: { model: url.searchParams.get("model"), effort: url.searchParams.get("effort"), effortMissing: false },
          counted: by === "skill" ? { value: { calls: 0, launches: 0 }, previous: null } : null,
          groups: by === "model" ? [
            { key: "k1", label: "model-1", value: "model-1", total: 1, period: 1 },
            { key: "k2", label: "model-105", value: "model-105", total: 1, period: 1 },
          ] : [],
          series: [{ ...point, calls: by === "skill" ? 0 : null, launches: 2, counts: by === "model" ? [[0, 1], [1, 1]] : [] }],
        },
      });
    }
    if (url.pathname.endsWith("/analysis/usage") && view === "cost") return Response.json(usageCostPayload("7d"));
    if (url.pathname.endsWith("/analysis/usage") && view === "choices") {
      if (by === "model") {
        return Response.json(cursor
          ? { head: headOf("all"), by: "model", choices: [{ key: "k2", label: "model-105", value: "model-105", launches: 1 }], total: 2, cursor: null }
          : { head: headOf("all"), by: "model", choices: [{ key: "k1", label: "model-1", value: "model-1", launches: 1 }], total: 2, cursor: "page-2" });
      }
      return Response.json(cursor
        ? { head: headOf("all"), by: "effort", choices: [{ key: "e2", label: "custom-effort", value: "custom-effort", launches: 1 }], total: 2, cursor: null }
        : { head: headOf("all"), by: "effort", choices: [{ key: "e1", label: "high", value: "high", launches: 1 }], total: 2, cursor: "effort-2" });
    }
    throw new Error("Unexpected HTTP " + url.pathname + url.search);
  }));
  const view = render(
    <Surface client={client} store={store} data={data}>
      <UsageHistoryDetails project={null} span={{ period: "7d" }} openList={() => {}} open={() => {}} />
    </Surface>,
  );
  const chip = async (name: string) => { fireEvent.click((await view.findAllByRole("button", { name: new RegExp(`^${name}`) })).find(each => each.getAttribute("aria-haspopup") === "dialog")!); return view.findByRole("dialog"); };
  const more = (by: string) => document.querySelector<HTMLButtonElement>(`[data-usage-choices-more="${by}"] button`);
  const options = () => [...document.querySelectorAll('[role="dialog"] button[aria-pressed]')].map(each => each.textContent);
  for (const [by, name, first, second] of [["model", "モデル", "model-1", "model-105"], ["effort", "effort", "high", "custom-effort"]] as const) {
    const asked = asks.filter(url => url.searchParams.get("by") === by && url.searchParams.has("cursor"));
    // Page 2 is never auto-fetched on initial render.
    expect(asked).toHaveLength(0);
    await chip(name);
    expect(options().slice(1)).toEqual([first]);
    fireEvent.click(more(by)!);
    await waitFor(() => expect(options()).toContain(second));
    expect(more(by)).toBeNull();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  }
});

test("a list of tasks is put in order and searched by the server, its rows standing until the answer comes", async () => {
  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  const asks: URL[] = [];
  let answer: (() => void) | null = null;
  const row = (id: string) => ({ task: id, title: `Title of ${id}`, count: 1, tokens: null, runMs: null, finishedAt: "2026-12-12T01:00:00Z", cost: 2 });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), location.origin);
    asks.push(url);
    const arranged = url.searchParams.has("order") || url.searchParams.has("text");
    if (arranged) await new Promise<void>(resolve => { answer = resolve; });
    const rows = url.searchParams.has("text") ? [row("T9")] : arranged ? [row("T8")] : [row("T7")];
    return Response.json({ head: headOf("7d"), source: "checkNg", tab: "tasks", rows, matches: 20, total: url.searchParams.has("text") ? 1 : 20, cursor: null });
  }));
  const data = screenData(), client = makeClient(), store = createWorkspaceStore(data);
  const place = { ...analysisHome(), drill: normalizeDrill({ source: "checkNg" }) };
  const view = render(<Surface client={client} store={store} data={data}><AnalysisLayerPane place={place} project={null} /></Surface>);
  await view.findByText("Title of T7");
  fireEvent.click(view.getByRole("button", { name: i18n.t("analysis:compare.costOne") }));
  await waitFor(() => expect(asks.at(-1)!.searchParams.get("order")).toBe("cost"));
  expect(view.getByText("Title of T7").closest("[data-answer]")!.getAttribute("data-answer")).toBe("other");
  await act(async () => answer!());
  await view.findByText("Title of T8");
  fireEvent.change(view.getByRole("searchbox"), { target: { value: "T9" } });
  await waitFor(() => expect([asks.at(-1)!.searchParams.get("text"), asks.at(-1)!.searchParams.get("order")]).toEqual(["T9", "cost"]));
  expect(view.getByText("Title of T8")).toBeTruthy();
  await act(async () => answer!());
  await view.findByText("Title of T9");
  // What found one task is still there to be changed.
  expect((view.getByRole("searchbox") as HTMLInputElement).value).toBe("T9");
});

test("a list opened from a model says the model by its name", async () => {
  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), location.origin);
    if (url.pathname.endsWith("/analysis/list")) return Response.json(unitListPayload("7d"));
    return Response.json({ head: headOf("7d"), breakdown: { by: "agent", total: 1, cursor: null, rows: [{ key: "k1", label: "claude",
      finished: 1, accepted: 1, passed: 1, share: 1, leadMedianMs: null, submitsPerAccepted: null }] } });
  }));
  const data = screenData(), client = makeClient(), store = createWorkspaceStore(data);
  const place = { ...analysisHome(), list: { set: "finished", value: null, group: "agent", member: "k1" } as const };
  const view = render(<Surface client={client} store={store} data={data}><AnalysisLayerPane place={place} project={null} /></Surface>);
  await waitFor(() => expect(view.container.textContent).toMatch(/claude・/));
  expect(view.container.textContent).not.toContain("[object");
});

test("days whose answer is kept from an earlier visit are shown and read again when they are chosen", async () => {
  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  const stub = stubAnalysisFetch();
  const data = screenData(), earlier = setup(data), later = setup(data);
  const first = render(earlier.surface(data, { span: { period: "28d" } }));
  await waitFor(() => expect(output(first, "core")).toBe("ready"));
  for (const { queryKey, state } of earlier.client.getQueryCache().findAll({ queryKey: ["analysis-view"] }))
    if (state.data !== undefined) later.client.setQueryData(queryKey, state.data);
  first.unmount();
  stub.accepted = 2;
  const failed: unknown[] = [];
  later.client.getQueryCache().subscribe(event => { if (event.type === "updated" && event.action.type === "error") failed.push(event.action.error); });
  const view = render(later.surface(data, { span: { period: "7d" } }));
  await waitFor(() => expect(output(view, "core")).toBe("ready"));
  view.rerender(later.surface(data, { span: { period: "28d" } }));
  await waitFor(() => expect([output(view, "core-period"), output(view, "core-accepted")]).toEqual(["2026-11-21", "2"]));
  expect(failed).toEqual([]);
});
