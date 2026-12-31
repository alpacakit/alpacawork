import { createRef, Profiler } from "react";
import { afterEach, beforeAll, expect, onTestFinished, test, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { startI18n } from "@alpacawork/i18n";
import type { LiveRunDTO, ProjectedIndexDTO } from "@alpacawork/contract/control";
import { applyConnection, useConnection } from "../src/data/connection";
import { queryClient } from "../src/data/query-client";
import { mapWorkspace } from "../src/data/map";
import { createWorkspaceStore, publishWorkspace, WorkspaceContext, type WorkspaceData } from "../src/data/workspace-store";
import { indexPeople } from "../src/domain/people";
import { PhoneDetails } from "../src/features/inbox/PhoneDetails";
import { InboxRightPanel } from "../src/features/inbox/RightPanel";
import { overviewLayout } from "../src/features/inbox/overview-layout";
import { openInboxCheck, openInboxPage, useInboxStore } from "../src/features/inbox/state";
import { TooltipProvider } from "../src/features/inbox/ui/tooltip";
import { useViewStore } from "../src/state/view-store";
import { chooseBesideScope } from "../src/features/inbox/beside-scope";
import { automation, listOf, result, run as automationRun, seedAutomations, seedLatest } from "./automation-fixture";
import { baselines, dto, indexOf, noFigures, run, screenData, seedHistory, seedViews, tree } from "./fixtures";

let familyTreeRenders = 0;

vi.mock("../src/features/reader/FamilyTree", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/features/reader/FamilyTree")>();
  const ActualFamilyTree = actual.FamilyTree;
  return {
    ...actual,
    FamilyTree: (props: Parameters<typeof ActualFamilyTree>[0]) => {
      familyTreeRenders += 1;
      return <ActualFamilyTree {...props} />;
    },
  };
});

beforeAll(() => startI18n());

afterEach(() => {
  cleanup();
  queryClient.clear();
  familyTreeRenders = 0;
  useInboxStore.setState({ seen: {}, historySeen: {}, sourceCheckByTask: {} });
  useViewStore.setState((state) => ({ selected: null, view: "", reader: { ...state.reader, open: false, pane: "task" } }));
});

function toWorkspaceData(index: ProjectedIndexDTO): WorkspaceData {
  const mapped = mapWorkspace(index, baselines([]));
  return {
    ...mapped,
    people: indexPeople(index),
    drawing: { root: index.root, restoredAt: null },
    finishedMarksVersion: `${index.generation}:${index.finishedMarksPv}`,
    info: {
      root: index.root,
      rev: index.rev,
      checkpointAt: "",
      automationsVersion: index.automationsVersion, scopedSettingsRevisions: index.scopedSettingsRevisions, policyRevisions: index.policyRevisions,
      writable: true,
      migrationVerify: false,
      errors: [],
      staleIds: index.staleIds,
      runs: index.runs,
      profiles: [],
      attachmentBytes: 1024,
      projects: index.projects, practice: index.person.practice,
      presence: index.presence,
      host: index.host,
      coordinatorWork: index.coordinatorWork,
      counts: index.counts,
      home: index.home,
    },
  };
}

function makeLiveRun(id: string, toolName: string, startedAt: string): LiveRunDTO {
  return {
    ...run(id, { taskId: "T1", state: "running", startedAt, createdAt: startedAt, endedAt: null }),
    activity: {
      kind: "tool_start",
      at: startedAt,
      toolName,
      doing: null,
      note: null,
    },
    usage: null,
  } as unknown as LiveRunDTO;
}

test("right column skips full redraws on Run activity ticks and center tab switches while updating the active tab", () => {
  const startedAt = new Date().toISOString();
  const initialTree = tree({
    tasks: [
      dto({ id: "T1", title: "Parent task", state: "doing", body: "Important context" }),
      dto({ id: "T2", title: "Child task", parentId: "T1", state: "todo" }),
    ],
  });
  const baseIndex = indexOf(initialTree);
  const initialIndex: ProjectedIndexDTO = {
    ...baseIndex,
    runs: [makeLiveRun("R1", "Step 1", startedAt)],
  };

  seedViews(initialTree);
  seedHistory(initialTree);
  const dataForSeed = screenData(initialTree);
  seedAutomations(
    dataForSeed,
    listOf([automation({ id: "auto-1", name: "Nightly sync" })]),
  );
  seedLatest(dataForSeed, {}, [result(automationRun(1, { automationId: "auto-1", state: "done", notify: true }))]);

  useViewStore.setState((state) => ({
    selected: "T1",
    view: "",
    reader: { ...state.reader, open: true, pane: "task" },
  }));

  const store = createWorkspaceStore(toWorkspaceData(initialIndex));
  chooseBesideScope("automations", "all");
  let nestedUpdates = 0;

  const { container } = render(
    <QueryClientProvider client={queryClient}>
      <WorkspaceContext value={store}>
        <TooltipProvider>
          <Profiler id="right-panel" onRender={(_id, phase) => { if (phase === "nested-update") nestedUpdates += 1; }}>
            <InboxRightPanel placement="pinned" />
          </Profiler>
        </TooltipProvider>
      </WorkspaceContext>
    </QueryClientProvider>,
  );

  expect(container.querySelector("[data-automation-row]")?.textContent).toContain("Nightly sync");
  expect(familyTreeRenders).toBe(1);

  // Activity ticks on a running agent do not redraw the right column.
  const tick1: ProjectedIndexDTO = {
    ...initialIndex,
    rev: initialIndex.rev + 1,
    runs: [makeLiveRun("R1", "Step 2", startedAt)],
  };
  act(() => {
    publishWorkspace(store, toWorkspaceData(tick1));
  });
  expect(familyTreeRenders).toBe(1);

  const tick2: ProjectedIndexDTO = {
    ...tick1,
    rev: tick1.rev + 1,
    runs: [makeLiveRun("R1", "Step 3", startedAt)],
  };
  act(() => {
    publishWorkspace(store, toWorkspaceData(tick2));
  });
  expect(familyTreeRenders).toBe(1);

  // Switching center tabs updates the Context card's active mark without redrawing unrelated widgets.
  const contextCard = () => container.querySelector('[data-widget-open="context"]');
  expect(contextCard()?.hasAttribute("data-active")).toBe(false);

  act(() => {
    openInboxPage("T1", "context");
  });
  expect(contextCard()?.hasAttribute("data-active")).toBe(true);
  expect(familyTreeRenders).toBe(1);

  act(() => {
    useViewStore.getState().setView("", "task");
  });
  expect(contextCard()?.hasAttribute("data-active")).toBe(false);
  expect(familyTreeRenders).toBe(1);

  // Folding a card and opening it again draws no other.
  const fold = container.querySelector<HTMLButtonElement>('[data-inbox-widget="automations"] [data-widget-heading]')!;
  for (const expanded of ["false", "true"]) {
    fireEvent.click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe(expanded);
  }
  expect(familyTreeRenders).toBe(1);

  // A second Run starting redraws nothing in the right column either, and commits without a layout-effect nested update.
  const lifecycleChange: ProjectedIndexDTO = {
    ...tick2,
    rev: tick2.rev + 1,
    runs: [makeLiveRun("R1", "Step 3", startedAt), makeLiveRun("R2", "Second agent step", startedAt)],
  };
  act(() => {
    publishWorkspace(store, toWorkspaceData(lifecycleChange));
  });
  expect(nestedUpdates).toBe(0);
  expect(familyTreeRenders).toBe(1);
});

test("a record that arrives in the overview is unread until it is opened", async () => {
  const one = tree({ tasks: [dto({ id: "T1", title: "First" })] });
  const index = indexOf(one), { root } = index;
  seedViews(one);
  seedHistory(one);
  seedAutomations(screenData(one), listOf([]));
  queryClient.setQueryData(["task-history", root, "T1"], (held: { pages: object[] }) => ({ ...held, pages: [{ ...held.pages[0], checklist: "c1" }] }));
  const check = (id: string) => ({ id, text: `Check ${id}`, pass: "Pass", how: "self", path: null, source: { kind: "none" }, version: 1, generation: 1, status: "ng", ngs: 1, events: [] });
  const items = ["C1", "C2", "C3", "C4"].map(check);
  queryClient.setQueryData(["history-checklist", root, "T1"], { of: "c1", checklist: {
    summary: { unchecked: 0, ok: 0, ng: 4, excluded: 0 }, senders: {}, groups: [{ path: null, summary: { unchecked: 0, ok: 0, ng: 4, excluded: 0 }, items }],
  } });
  // The failures of C1 and C4 are new since the overview was last seen.
  useInboxStore.setState({ seen: { T1: { checklist: "C1@unchecked\nC2@ng\nC3@ng\nC4@unchecked" } } });
  useViewStore.setState((state) => ({ selected: "T1", view: "", reader: { ...state.reader, open: true, pane: "task" } }));
  const { container } = render(
    <QueryClientProvider client={queryClient}>
      <WorkspaceContext value={createWorkspaceStore(toWorkspaceData(index))}>
        <TooltipProvider><InboxRightPanel placement="pinned" /></TooltipProvider>
      </WorkspaceContext>
    </QueryClientProvider>,
  );
  const card = () => container.querySelector('[data-inbox-widget="checklist"]')!;
  const unread = () => [...card().querySelectorAll("[data-summary-line]")].filter((row) => row.textContent!.includes("Unread")).map((row) => row.getAttribute("data-summary-line"));
  await vi.waitFor(() => expect(unread()).toEqual(["C1"]));
  // One of those folded behind "1 more" is unread too.
  expect(card().querySelector("[data-widget-more] [data-unread]")).not.toBeNull();

  act(() => openInboxCheck("T1", "C1"));
  expect(unread()).toEqual([]);
  act(() => useViewStore.getState().setView("", "task"));
  expect(unread()).toEqual([]);
  expect(card().querySelector("[data-widget-more] [data-unread]")).not.toBeNull();
});

test("what arrived while a phone showed History is unread in Overview, folded and unfolded", async () => {
  const one = tree({ tasks: [dto({ id: "T1", title: "First", files: ["old.md", "new.md"].map((name) => ({ name, size: 8, revision: "r1", at: "2026-09-24T09:00:00Z" })) })] });
  const index = indexOf(one);
  seedViews(one);
  seedHistory(one);
  seedAutomations(screenData(one), listOf([]));
  useViewStore.setState((state) => ({ selected: "T1", view: "", reader: { ...state.reader, open: true, pane: "task" } }));
  const store = createWorkspaceStore(toWorkspaceData(index)), foldFlow = createRef<HTMLDivElement>();
  const phone = (open: boolean) => (
    <QueryClientProvider client={queryClient}>
      <WorkspaceContext value={store}>
        <TooltipProvider><PhoneDetails task={store.getState().tasks[0]!} open={open} panel={null} onChange={() => {}} foldFlow={foldFlow} head={null} /></TooltipProvider>
      </WorkspaceContext>
    </QueryClientProvider>
  );
  const { container, rerender } = render(phone(false));
  const seen = () => useInboxStore.getState().seen.T1?.artifacts;
  await vi.waitFor(() => expect(seen()).toContain("new.md"));
  // As if new.md had come after History was opened.
  act(() => useInboxStore.getState().markSeen("T1", "artifacts", seen()!.split("\n").filter((line) => !line.startsWith("new.md")).join("\n")));
  rerender(phone(true));
  const head = container.querySelector<HTMLButtonElement>('[data-inbox-widget="artifacts"] [data-widget-fold-head]')!;
  // Folded, the card names only old.md, so its heading says that another is unread.
  await vi.waitFor(() => expect(head.querySelector(".bg-new")).not.toBeNull());
  fireEvent.click(head);
  expect(head.querySelector(".bg-new")).toBeNull();
  const unread = () => [...container.querySelectorAll('[data-inbox-widget="artifacts"] [data-widget-row-title]')].filter((row) => row.textContent!.includes("Unread")).map((row) => row.textContent);
  await vi.waitFor(() => expect(unread()).toEqual(["Unread new.md"]));
});

test("a card can be added to a task that has nothing for it", () => {
  const one = tree({ tasks: [dto({ id: "T1", title: "First" })] });
  seedViews(one);
  seedHistory(one);
  seedAutomations(screenData(one), listOf([]));
  onTestFinished(() => { overviewLayout.remove(); });
  useViewStore.setState((state) => ({ selected: "T1", view: "", reader: { ...state.reader, open: true, pane: "task" } }));
  const { container } = render(
    <QueryClientProvider client={queryClient}>
      <WorkspaceContext value={createWorkspaceStore(toWorkspaceData(indexOf(one)))}>
        <TooltipProvider><InboxRightPanel placement="pinned" /></TooltipProvider>
      </WorkspaceContext>
    </QueryClientProvider>,
  );
  const card = () => container.querySelector('[data-inbox-widget="artifacts"]');
  expect(card()).toBeNull();
  fireEvent.click(container.querySelector("[data-overview-choose]")!);
  const choice = document.querySelector('[data-overview-choice="artifacts"]')!;
  fireEvent.click(choice);
  expect(card()).not.toBeNull();
  fireEvent.click(choice);
  expect(card()).toBeNull();
});

test("switching tasks keeps the rail's icons in place without the figures of the task left", async () => {
  const both = tree({ tasks: [dto({ id: "T1", title: "First" }), dto({ id: "T2", title: "Second" })] });
  const index = indexOf(both), { root } = index;
  seedViews(both);
  seedHistory(both);
  seedAutomations(screenData(both), listOf([]));
  queryClient.setQueryData(["task-history", root, "T1"], (held: { pages: object[] }) => ({ ...held, pages: [{ ...held.pages[0], checklist: "c1" }] }));
  queryClient.setQueryData(["history-checklist", root, "T1"], { of: "c1", checklist: { summary: { unchecked: 1, ok: 2, ng: 0, excluded: 0 }, senders: {}, groups: [{ path: null, items: (["ok", "ok", "unchecked"] as const).map((status, at) => ({ id: `C${at + 1}`, text: `Check ${at + 1}`, status, checking: null, source: { kind: "none" }, deliverables: [], log: [] })) }] } });
  queryClient.removeQueries({ queryKey: ["task", root, "T2"] });
  let refuse!: (answer: Response) => void;
  vi.spyOn(globalThis, "fetch").mockImplementation((url) => new Promise((resolve) => { if (String(url).includes("/task/view")) refuse = resolve; }));
  const select = (id: string) => useViewStore.setState((state) => ({ selected: id, view: "", reader: { ...state.reader, open: true, pane: "task" } }));
  select("T1");
  const { container } = render(
    <QueryClientProvider client={queryClient}>
      <WorkspaceContext value={createWorkspaceStore(toWorkspaceData(index))}>
        <TooltipProvider><InboxRightPanel placement="strip" /></TooltipProvider>
      </WorkspaceContext>
    </QueryClientProvider>,
  );
  const rail = () => [...container.querySelectorAll("[data-inbox-right-strip-widgets] button")];
  const icons = rail().length;
  expect(rail().map((icon) => icon.textContent)).toContain("2/3");

  act(() => select("T2"));
  expect(rail()).toHaveLength(icons);
  expect(rail().map((icon) => icon.textContent).join("")).toBe("");
  // Past the wait after which the column shows its skeleton, the icons still stand.
  await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
  expect(rail()).toHaveLength(icons);

  // A Task that cannot be read is no longer on its way: nothing of the Task left stays, only its own figures, the cards of the whole app and the policy of its project.
  refuse(new Response(JSON.stringify({ error: { code: "forbidden", message: "no" } }), { status: 403, headers: { "content-type": "application/json" } }));
  await vi.waitFor(() => expect(rail().map((icon) => icon.querySelector("[data-icon]")?.getAttribute("data-icon"))).toEqual(["activity", "changeHistory", "automation", "compass"]));
  vi.restoreAllMocks();
});

test("switching tasks keeps the overview shown until the next task's turns and figures are here, never its checks without them", async () => {
  const both = tree({ tasks: [dto({ id: "T1", title: "First" }), dto({ id: "T2", title: "Second" })] });
  const index = indexOf(both), { root } = index;
  seedViews(both);
  seedHistory(both);
  seedAutomations(screenData(both), listOf([]));
  const at = "2026-09-24T09:00:00Z";
  const page = (id: string) => ({ turns: { [`${id}-turn`]: { from: at, to: null, live: false, number: 1, seats: 0, version: "v1", ask: null } }, nextBefore: null });
  for (const [ok, id] of ["T1", "T2"].entries()) {
    queryClient.setQueryData(["task-history", root, id], (held: { pages: object[] }) => ({ ...held, pages: [{ ...held.pages[0], checklist: "c1" }] }));
    queryClient.setQueryData(["history-checklist", root, id], { of: "c1", checklist: { summary: { unchecked: 0, ok: ok + 1, ng: 0, excluded: 0 }, senders: {}, groups: [{ path: null, summary: { unchecked: 0, ok: ok + 1, ng: 0, excluded: 0 },
      items: Array.from({ length: ok + 1 }, (_, n) => ({ id: `C${n + 1}`, text: `Check ${n + 1}`, pass: "Pass", how: "self", path: null, source: { kind: "none" }, version: 1, generation: 1, status: "ok", ngs: 0, events: [] })) }] } });
  }
  queryClient.setQueryData(["task-history", root, "T2"], (held: { pages: object[] }) => ({ ...held, pages: [{ ...held.pages[0], figures: { self: "f1", subtree: "f1" } }] }));
  queryClient.setQueryData(["history-turn-index", root, "T1"], { pages: [page("T1")], pageParams: [null] });
  queryClient.removeQueries({ queryKey: ["history-turn-index", root, "T2"] });
  queryClient.removeQueries({ queryKey: ["history-run-stats", root, "T2"] });
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
  const select = (id: string) => useViewStore.setState((state) => ({ selected: id, view: "", reader: { ...state.reader, open: true, pane: "task" } }));
  select("T1");
  const { container } = render(
    <QueryClientProvider client={queryClient}>
      <WorkspaceContext value={createWorkspaceStore(toWorkspaceData(index))}>
        <TooltipProvider><InboxRightPanel placement="pinned" /></TooltipProvider>
      </WorkspaceContext>
    </QueryClientProvider>,
  );
  // T1 has one check, T2 two.
  const checks = () => container.querySelector('[data-inbox-widget="checklist"] [data-widget-caption-count]')?.textContent?.match(/\d+$/)?.[0];
  expect(checks()).toBe("1");

  // T2's checklist is here, its turns and figures are not.
  act(() => select("T2"));
  expect(checks()).toBe("1");
  act(() => { queryClient.setQueryData(["history-turn-index", root, "T2"], { pages: [page("T2")], pageParams: [null] }); });
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(checks()).toBe("1");
  act(() => { queryClient.setQueryData(["history-run-stats", root, "T2", "self"], noFigures("f1")); });
  await vi.waitFor(() => expect(checks()).toBe("2"));
  vi.restoreAllMocks();
});

test("tapping on through tasks still being read keeps the last overview; only one long wait blanks it", async () => {
  const both = tree({ tasks: ["T1", "T2", "T3"].map((id) => dto({ id, title: id })) });
  const index = indexOf(both), { root } = index;
  seedViews(both);
  seedHistory(both);
  seedAutomations(screenData(both), listOf([]));
  for (const id of ["T2", "T3"]) queryClient.removeQueries({ queryKey: ["task", root, id] });
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
  const select = (id: string) => useViewStore.setState((state) => ({ selected: id, view: "", reader: { ...state.reader, open: true, pane: "task" } }));
  select("T1");
  const { container } = render(
    <QueryClientProvider client={queryClient}>
      <WorkspaceContext value={createWorkspaceStore(toWorkspaceData(index))}>
        <TooltipProvider><InboxRightPanel placement="pinned" /></TooltipProvider>
      </WorkspaceContext>
    </QueryClientProvider>,
  );
  const cards = () => container.querySelector("[data-widget-right] [data-inbox-widget]");
  const last = cards();
  expect(last).toBeTruthy();

  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  act(() => select("T2"));
  act(() => { vi.advanceTimersByTime(100); });
  act(() => select("T3"));
  act(() => { vi.advanceTimersByTime(100); });
  expect(cards()).toBe(last);
  act(() => { vi.advanceTimersByTime(100); });
  expect(cards()).toBeNull();
  vi.restoreAllMocks();
});

test("phone Overview keeps its cards while the task open gets its first check, and while the next task is read", async () => {
  const both = tree({ tasks: [dto({ id: "T1", title: "First", body: "First context" }), dto({ id: "T2", title: "Second", body: "Second context" })] });
  const index = indexOf(both), { root } = index;
  seedViews(both);
  seedHistory(both);
  seedAutomations(screenData(both), listOf([]));
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
  const store = createWorkspaceStore(toWorkspaceData(index));
  const phone = (id: string) => (
    <QueryClientProvider client={queryClient}>
      <WorkspaceContext value={store}>
        <TooltipProvider>
          <PhoneDetails task={store.getState().tasks.find((item) => item.id === id)!} open panel={null} onChange={() => {}} head={document.body} foldFlow={createRef<HTMLDivElement>()} />
        </TooltipProvider>
      </WorkspaceContext>
    </QueryClientProvider>
  );
  const { container, rerender } = render(phone("T1"));
  const context = container.querySelector('[data-inbox-widget="context"]');
  expect(context).toBeTruthy();

  // The check itself is still being read, for longer than the wait after which another task's cards give way.
  queryClient.setQueryData(["task-history", root, "T1"], (held: { pages: object[] }) => ({ ...held, pages: [{ ...held.pages[0], checklist: "c1" }] }));
  await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
  expect(container.querySelector('[data-inbox-widget="context"]')).toBe(context);
  expect(container.querySelector("[data-widget-right]")?.hasAttribute("inert")).toBe(false);

  queryClient.removeQueries({ queryKey: ["history-turn-index", root, "T2"] });
  rerender(phone("T2"));
  expect(container.querySelector('[data-inbox-widget="context"]')).toBe(context);
  expect(container.querySelector("[data-widget-right]")?.hasAttribute("inert")).toBe(true);
  vi.restoreAllMocks();
});

test("phone details builds a folded section's rows only once it is unfolded, and keeps them across Details and History tab switches", () => {
  const initialTree = tree({
    tasks: [
      dto({ id: "T1", title: "Parent task", state: "doing", body: "Important context" }),
      dto({ id: "T2", title: "Child task", parentId: "T1", state: "todo" }),
    ],
  });
  const initialIndex = indexOf(initialTree);
  seedViews(initialTree);
  seedHistory(initialTree);
  seedAutomations(screenData(initialTree), listOf([]));
  useViewStore.setState((state) => ({
    selected: "T1",
    view: "",
    reader: { ...state.reader, open: true, pane: "task" },
  }));

  const store = createWorkspaceStore(toWorkspaceData(initialIndex));
  const task = store.getState().tasks.find((item) => item.id === "T1")!;
  const foldFlow = createRef<HTMLDivElement>();

  const ui = (open: boolean) => (
    <QueryClientProvider client={queryClient}>
      <WorkspaceContext value={store}>
        <TooltipProvider>
          <PhoneDetails task={task} open={open} panel={null} onChange={() => {}} head={document.body} foldFlow={foldFlow} />
        </TooltipProvider>
      </WorkspaceContext>
    </QueryClientProvider>
  );

  const { container, rerender } = render(ui(true));
  const head = () => container.querySelector<HTMLButtonElement>('[data-inbox-widget="family"] [data-widget-fold-head]')!;

  // Folded, the section is its heading and gist: the tree under it is not built yet.
  expect(head().getAttribute("aria-expanded")).toBe("false");
  expect(familyTreeRenders).toBe(0);

  fireEvent.click(head());
  expect(head().getAttribute("aria-expanded")).toBe("true");
  expect(familyTreeRenders).toBe(1);

  // Switching back to History hides the details region without redrawing Widgets or FamilyTree.
  rerender(ui(false));
  expect(familyTreeRenders).toBe(1);

  // Returning to Details still reuses the memoized Widgets tree, unfolded as it was left.
  rerender(ui(true));
  expect(head().getAttribute("aria-expanded")).toBe("true");
  expect(familyTreeRenders).toBe(1);
});

test("phone Overview draws its cards together once every read is here, and what it has while offline", () => {
  const both = tree({ tasks: [dto({ id: "T1", title: "First", body: "Important context" })] });
  const index = indexOf(both);
  seedViews(both);
  seedHistory(both);
  seedAutomations(screenData(both), listOf([]));
  queryClient.removeQueries({ queryKey: ["history-turn-index", index.root, "T1"] });
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
  const store = createWorkspaceStore(toWorkspaceData(index));
  const { container } = render(
    <QueryClientProvider client={queryClient}>
      <WorkspaceContext value={store}>
        <TooltipProvider>
          <PhoneDetails task={store.getState().tasks.find((item) => item.id === "T1")!} open panel={null} onChange={() => {}} head={document.body} foldFlow={createRef<HTMLDivElement>()} />
        </TooltipProvider>
      </WorkspaceContext>
    </QueryClientProvider>,
  );
  const context = () => container.querySelector('[data-inbox-widget="context"]');
  expect(context()).toBeNull();
  const before = useConnection.getState();
  onTestFinished(() => { useConnection.setState(before); });
  // As on a reload: reads are held while the feed opens, but nothing has failed, so what is unread is still awaited.
  act(() => { applyConnection({ state: "connecting", failures: 0, fresh: false }); });
  expect(context()).toBeNull();
  act(() => { applyConnection({ failures: 1 }); });
  expect(context()).toBeTruthy();
  vi.restoreAllMocks();
});
