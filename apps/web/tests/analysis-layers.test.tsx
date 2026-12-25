import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useLayoutEffect, useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { i18n, startI18n } from "@alpacawork/i18n";
import {
  analysisConditionChangesViewSchema, analysisDrilldownViewSchema, analysisListInput, analysisTasksBreakdownViewSchema,
  analysisTasksCoreViewSchema, analysisTasksProcessViewSchema, analysisTasksReworkViewSchema, analysisTasksViewSchema,
  analysisTasksWaitingViewSchema, analysisTurnsActivityViewSchema, analysisTurnsViewSchema, analysisUnitListSchema,
  analysisUsageBreakdownViewSchema, analysisUsageChoicesViewSchema, analysisUsageDimensionsViewSchema,
  analysisUsageHistoryBreakdownViewSchema, analysisUsageOperationsViewSchema, analysisUsageViewSchema,
  type AnalysisDrilldownView, type AnalysisTasksCoreView,
} from "@alpacawork/contract/analysis";
import { api, receiveFullIndex, recoverReads } from "../src/data/resources";
import { createWorkspaceStore, publishWorkspace, WorkspaceContext, type WorkspaceData } from "../src/data/workspace-store";
import type { ProjectedIndexDTO } from "@alpacawork/contract/control";
import {
  AnalysisLiveProvider, FRESH_AFTER_MS, drilldownQuery, useCheckDetail, useCoreLayer, useDrilldown,
  useOperationsLayer, useProcessLayer, useReworkLayer, useTasksView, useUnitList,
} from "../src/features/analysis/data";
import { resolveAnalysisViewCodec } from "../src/features/analysis/codecs";
import { AnalysisLayerPane } from "../src/features/analysis/AnalysisLayers";
import { UsageHistoryDetails } from "../src/features/analysis/UsageHistoryDetails";
import { analysisCodecsModule } from "../src/features/analysis/codecs-lazy";
import { AnalysisReadVisibility } from "../src/features/analysis/live";
import { RebuildAnalysisButton } from "../src/features/analysis/RebuildAnalysisButton";
import {
  analysisSurfaces, analysisValues, belowLayer, normalizeDrill, readAnalysis, type DrilldownSelection, type Span,
} from "../src/features/analysis/place";
import { indexOf, screenData, tree } from "./fixtures";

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
const sendBackCost = { tasks: 0, events: 0, tokens: average, aiMs: average, elapsedMedianMs: null };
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
  activeWork: [], daily: [],
});
const reworkPayload = (period: string) => ({
  head: headOf(period),
  sendBacks: { accepted: 1, all: sendBackCost, multipleTokenShare: fraction, multipleAiShare: fraction,
    afterAcceptance: 0, frequency: { zero: sendBackCost, one: sendBackCost, multiple: sendBackCost },
    buckets: { oneSubmission: sendBackCost, multipleSubmissions: sendBackCost, once: sendBackCost,
      twice: sendBackCost, threeOrMore: sendBackCost, noSubmission: sendBackCost, noResubmission: sendBackCost } },
  decisions: { user: decisionCounts },
  questions: { closed: 0, open: 0, corrected: { questions: 0, tasks: 0, direct: 0, relayed: 0, unknownSource: 0, accept: 0, choose: 0 },
    normal: 0, replaced: { questions: 0, tasks: 0 }, withdrawn: 0,
    response: { count: 0, medianMs: null, within30Minutes: 0, within30MinutesMedianMs: null } },
  recommendations: { identified: fraction, all: fraction, unidentified: 0 }, daily: [],
});
const processPayload = (period: string) => ({
  head: headOf(period), checks: { total: 0, cursor: null, counts: checkRates, rows: [], addedAfterAcceptance: 0, verdictsAfterAcceptance: 0 },
  deliverables: { measured: 0, initialOnly: 0, revisedOnce: 0, revisedMultiple: 0, revisionRate: null, addedVersions: 0,
    revisedAgainVersions: 0, revisedAgainRate: null, importedWithoutHistory: 0, importedTimingUnknown: 0, withoutVersions: 0,
    addedAfterAcceptance: 0, versionsAfterAcceptance: 0, droppedBeforeAcceptance: 0 },
  aiDecisions: decisionCounts,
});
const turnUsage = { launches: 0, runMs: 0, tokens: null, tokensUnknown: 0, live: 0 };
const activityPayload = (period: string) => ({
  head: headOf(period), turns: 0, noRun: 0, oneRun: 0, multipleRuns: 0,
  attribution: { assigned: turnUsage, merged: turnUsage, unknown: turnUsage }, daily: [],
});
const operationsPayload = (period: string) => ({
  head: headOf(period),
  usage: { launches: 0, measured: 0, tokensUnknown: 0, live: 0, tokens: 0 },
  failures: { failed: 0, failureRate: null, measured: 0, tokensUnknown: 0, tokens: 0 },
  causes: {}, daily: [], wasted: { stopped: 0, stoppedTasks: 0, stalled: 0 },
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
  initialModels: [], topModelSequences: [], skills: { recordedRuns: 0, runs: 0, rows: [] },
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
const conditionChangesPayload = (period: string) => ({ head: headOf(period), runs: { launched: 0, recorded: 0 }, conditionChanges: [], total: 0, cursor: null });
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
      if (view === "rework") return Response.json(reworkPayload(period));
      if (view === "process") return Response.json(processPayload(period));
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
    if (path.endsWith("/analysis/turns") && view === "activity") return Response.json(activityPayload(period));
    if (path.endsWith("/analysis/usage")) {
      if (view === "operations") return Response.json(operationsPayload(period));
      if (view === "dimensions") return Response.json(dimensionsPayload(period));
      return Response.json({ head: headOf(period), counts: { value: { launches: 0, runMs: 0, live: 0, newConversations: 0,
        tokens: { output: 0, input: 0, cache: 0 }, tokensUnknown: 0, tasks: 0, wasted: { stopped: 0, stalled: 0 } }, previous: null },
        ever: null, breakdown: null });
    }
    if (path.endsWith("/analysis/list")) {
      if (view === "drilldown") return Response.json(drilldownPayload(period));
      return Response.json(unitListPayload(period));
    }
    if (path.endsWith("/analysis/condition-changes")) return Response.json(conditionChangesPayload(period));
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

function LayersHarness({ span, check = null, drill = null, rebuild = false }:
  { span: Span; check?: string | null; drill?: DrilldownSelection | null; rebuild?: boolean }) {
  const [scrollRoot, setScrollRoot] = useState<HTMLElement | null>(null);
  const core = useCoreLayer(null, span, scrollRoot);
  const rework = useReworkLayer(null, span, scrollRoot);
  const process = useProcessLayer(null, span, scrollRoot);
  const operations = useOperationsLayer(null, span, scrollRoot);
  const checkDetail = useCheckDetail(null, span, check);
  const drilldown = useDrilldown(null, span, drill);
  return <div ref={setScrollRoot} data-scroll-root="">
    {rebuild && <RebuildAnalysisButton />}
    <div ref={core.ref} data-layer="core">
      <output data-value="core">{core.tasks.data ? "ready" : core.tasks.isError ? "error" : "empty"}</output>
      <output data-value="core-period">{core.tasks.data?.head.period.from ?? "none"}</output>
      <output data-value="core-accepted">{core.tasks.data?.counts.value.accepted}</output>
      <output data-value="core-placeholder">{String(core.tasks.isPlaceholderData)}</output>
      <output data-value="core-changes">{core.conditionChanges.data ? "ready" : "empty"}</output>
    </div>
    <div ref={rework.ref} data-layer="rework">
      <output data-value="rework">{rework.rework.data ? "ready" : rework.rework.isError ? "error" : "empty"}</output>
    </div>
    <div ref={process.ref} data-layer="process">
      <output data-value="process">{process.process.data ? "ready" : "empty"}</output>
      <output data-value="activity">{process.activity.data ? "ready" : "empty"}</output>
    </div>
    <div ref={operations.ref} data-layer="operations">
      <output data-value="operations">{operations.operations.data ? "ready" : "empty"}</output>
      <output data-value="waiting">{operations.waiting.data ? "ready" : "empty"}</output>
      <output data-value="dimensions">{operations.dimensions.data ? "ready" : "empty"}</output>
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

test("only layer 1 is read first; layers 2-4 wait for the viewport and check/drill-down wait for selection", async () => {
  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  const stub = stubAnalysisFetch();
  const data = screenData();
  const { surface } = setup(data);
  const span: Span = { period: "7d" };
  const view = render(surface(data, { span }));
  await waitFor(() => expect(output(view, "core")).toBe("ready"));
  expect(output(view, "core-changes")).toBe("ready");
  const views = () => stub.asks.map(ask => `${ask.path.split("/").at(-1)}:${ask.view ?? ""}`);
  expect(views().sort()).toEqual(["condition-changes:", "tasks:core"]);
  expect(output(view, "rework")).toBe("empty");
  expect(output(view, "process")).toBe("empty");
  expect(output(view, "operations")).toBe("empty");
  expect(output(view, "check")).toBe("empty");
  expect(output(view, "drilldown")).toBe("empty");

  const layer = (name: string) => view.container.querySelector(`[data-layer="${name}"]`)!;
  nearLayer(layer("rework")); showLayer(layer("rework"));
  await waitFor(() => expect(output(view, "rework")).toBe("ready"));
  expect(views().filter(name => name === "tasks:rework")).toHaveLength(1);

  nearLayer(layer("process")); showLayer(layer("process"));
  await waitFor(() => expect(output(view, "process")).toBe("ready"));
  await waitFor(() => expect(output(view, "activity")).toBe("ready"));
  expect(views().filter(name => name === "tasks:process" || name === "turns:activity")).toHaveLength(2);

  nearLayer(layer("operations")); showLayer(layer("operations"));
  await waitFor(() => expect(output(view, "operations")).toBe("ready"));
  await waitFor(() => expect(output(view, "waiting")).toBe("ready"));
  await waitFor(() => expect(output(view, "dimensions")).toBe("ready"));
  expect(stub.asks.some(ask => ask.view === "check" || ask.view === "drilldown")).toBe(false);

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

  for (const name of ["rework", "process", "operations"]) {
    hideLayer(layer(name));
    farLayer(layer(name));
  }
  const switched = () => stub.asks.filter(({ url }) => url.searchParams.get("period") === "28d")
    .map(ask => `${ask.path.split("/").at(-1)}:${ask.view ?? ""}`).sort();
  view.rerender(surface(data, { span: { period: "28d" } }));
  await waitFor(() => expect(output(view, "core-period")).toBe("2026-11-21"));
  expect(switched()).toEqual(["condition-changes:", "tasks:core"]);
  nearLayer(layer("rework"));
  await waitFor(() => expect(switched()).toEqual(["condition-changes:", "tasks:core", "tasks:rework"]));
});

test("a revision refetches only visible layers; an off-screen loaded layer refetches when it returns to view", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  const stub = stubAnalysisFetch();
  const data = screenData();
  const { client, surface } = setup(data);
  const span: Span = { period: "7d" };
  const view = render(surface(data, { span }));
  await waitFor(() => expect(output(view, "core")).toBe("ready"));
  const layer = (name: string) => view.container.querySelector(`[data-layer="${name}"]`)!;
  nearLayer(layer("rework")); showLayer(layer("rework"));
  await waitFor(() => expect(output(view, "rework")).toBe("ready"));
  nearLayer(layer("process")); showLayer(layer("process"));
  await waitFor(() => expect(output(view, "process")).toBe("ready"));
  await waitFor(() => expect(output(view, "activity")).toBe("ready"));
  hideLayer(layer("core"));
  hideLayer(layer("process"));
  const countOf = (path: string, viewName: string | null) => stub.asks.filter(ask => ask.path.endsWith(path) && ask.view === viewName).length;
  const before = { core: countOf("/analysis/tasks", "core"), changes: countOf("/analysis/condition-changes", null), rework: countOf("/analysis/tasks", "rework"),
    process: countOf("/analysis/tasks", "process"), activity: countOf("/analysis/turns", "activity") };

  const index = client.getQueryData<ProjectedIndexDTO>(["index"])!;
  const nextData = { ...data, info: { ...data.info, rev: data.info.rev + 1 } };
  act(() => { receiveFullIndex(client, { ...index, rev: index.rev + 1 }); });
  view.rerender(surface(nextData, { span }));
  await act(async () => { await vi.advanceTimersByTimeAsync(FRESH_AFTER_MS + 30); });
  await waitFor(() => expect(countOf("/analysis/tasks", "rework")).toBe(before.rework + 1));
  expect(countOf("/analysis/tasks", "core")).toBe(before.core);
  expect(countOf("/analysis/condition-changes", null)).toBe(before.changes);
  expect(countOf("/analysis/tasks", "process")).toBe(before.process);
  expect(countOf("/analysis/turns", "activity")).toBe(before.activity);

  // Core has been left stale; coming back into the viewport reads it once, without reading the still hidden process layer.
  showLayer(layer("core"));
  await waitFor(() => expect(countOf("/analysis/tasks", "core")).toBe(before.core + 1));
  await waitFor(() => expect(countOf("/analysis/condition-changes", null)).toBe(before.changes + 1));
  expect(countOf("/analysis/tasks", "process")).toBe(before.process);
  showLayer(layer("process"));
  await waitFor(() => expect(countOf("/analysis/tasks", "process")).toBe(before.process + 1));
  await waitFor(() => expect(countOf("/analysis/turns", "activity")).toBe(before.activity + 1));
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
  const process = view.container.querySelector('[data-layer="process"]')!;
  nearLayer(process);
  await waitFor(() => expect(output(view, "process")).toBe("ready"));
  await waitFor(() => expect(output(view, "activity")).toBe("ready"));
  const count = () => stub.asks.filter(ask => ask.view === "process" || ask.view === "activity").length;
  expect(count()).toBe(2);

  const index = client.getQueryData<ProjectedIndexDTO>(["index"])!;
  act(() => { receiveFullIndex(client, { ...index, rev: index.rev + 1 }); });
  view.rerender(surface({ ...data, info: { ...data.info, rev: data.info.rev + 1 } }, { span }));

  farLayer(process);
  nearLayer(process);
  showLayer(process);
  await act(async () => { await vi.advanceTimersByTimeAsync(50); });
  expect(count()).toBe(2);

  await act(async () => { await vi.advanceTimersByTimeAsync(FRESH_AFTER_MS); });
  await waitFor(() => expect(count()).toBe(4));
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
  stub.failOnce.add("tasks:rework");
  const data = screenData();
  const { client, surface } = setup(data);
  const span: Span = { period: "7d" };
  const view = render(surface(data, { span }));
  await waitFor(() => expect(output(view, "core")).toBe("ready"));
  const layer = (name: string) => view.container.querySelector(`[data-layer="${name}"]`)!;
  nearLayer(layer("rework")); showLayer(layer("rework"));
  await waitFor(() => expect(output(view, "rework")).toBe("error"));
  nearLayer(layer("process")); showLayer(layer("process"));
  await waitFor(() => expect(output(view, "process")).toBe("ready"));
  hideLayer(layer("process"));
  const processReads = () => stub.asks.filter(ask => ask.view === "process").length;
  const countOf = (path: string, viewName: string | null) => stub.asks.filter(ask => ask.path.endsWith(path) && ask.view === viewName).length;
  const before = { core: countOf("/analysis/tasks", "core"), changes: countOf("/analysis/condition-changes", null), rework: countOf("/analysis/tasks", "rework") };

  setVisibility("hidden");
  const index = client.getQueryData<ProjectedIndexDTO>(["index"])!;
  const nextData = { ...data, info: { ...data.info, rev: data.info.rev + 1 } };
  act(() => { receiveFullIndex(client, { ...index, rev: index.rev + 1 }); });
  view.rerender(surface(nextData, { span }));
  await act(async () => { await vi.advanceTimersByTimeAsync(FRESH_AFTER_MS + 100); });
  expect(countOf("/analysis/tasks", "core")).toBe(before.core);
  expect(countOf("/analysis/tasks", "rework")).toBe(before.rework);

  setVisibility("visible");
  await act(async () => { await recoverReads(client); });
  await waitFor(() => expect(output(view, "rework")).toBe("ready"));
  await waitFor(() => expect(countOf("/analysis/tasks", "core")).toBe(before.core + 1));
  await waitFor(() => expect(countOf("/analysis/condition-changes", null)).toBe(before.changes + 1));
  expect(countOf("/analysis/tasks", "rework")).toBe(before.rework + 1);

  expect(processReads()).toBe(1);
  await act(async () => { await recoverReads(client); });
  expect(countOf("/analysis/tasks", "core")).toBe(before.core + 1);
  expect(countOf("/analysis/tasks", "rework")).toBe(before.rework + 1);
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
  const processCodec = codec("tasks", "period=7d&view=process&order=firstNg")!;
  expect(processCodec).not.toBe(analysisTasksProcessViewSchema);
  expect(processCodec.safeParse({ pages: [processPayload("7d")], pageParams: [null] }).success).toBe(true);
  expect(processCodec.safeParse(processPayload("7d")).success).toBe(false);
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
  expect(codec("condition-changes", "period=7d&limit=100")).toBe(analysisConditionChangesViewSchema);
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
      <UsageHistoryDetails project={null} span={{ period: "7d" }} openList={() => {}} />
    </Surface>,
  );
  await waitFor(() => expect(view.container.querySelector('[data-usage-choices-more="model"]')).not.toBeNull());
  expect(view.container.querySelector('[data-usage-choices-more="effort"]')).not.toBeNull();
  // Page 2 is never auto-fetched on initial render.
  expect(asks.filter(url => url.searchParams.get("view") === "choices" && url.searchParams.has("cursor"))).toHaveLength(0);
  const selectOptions = (index: number) => [...view.container.querySelectorAll("select")[index]!.querySelectorAll("option")].map(o => o.value);
  expect(selectOptions(0)).toEqual(["", "model-1"]);
  expect(selectOptions(1)).toEqual(["", "high"]);

  await act(async () => {
    (view.container.querySelector('[data-usage-choices-more="model"]') as HTMLButtonElement).click();
  });
  await waitFor(() => expect(selectOptions(0)).toEqual(["", "model-1", "model-105"]));
  expect(view.container.querySelector('[data-usage-choices-more="model"]')).toBeNull();

  await act(async () => {
    (view.container.querySelector('[data-usage-choices-more="effort"]') as HTMLButtonElement).click();
  });
  await waitFor(() => expect(selectOptions(1)).toEqual(["", "high", "custom-effort"]));
  expect(view.container.querySelector('[data-usage-choices-more="effort"]')).toBeNull();
});
