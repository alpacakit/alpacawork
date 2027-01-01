import { showAutomationsFace, showAutomationsTab } from "../src/features/automations/open";
import { turnResources } from "../src/data/turns";
import { createRef, Profiler, useState } from "react";
import { foldsOpen } from "../src/features/tree/section-fold";
import { InboxDesk } from "@/features/inbox/CenterWorkspace";
import { useDesk, useDeskShape } from "@/features/inbox/DeskWorkspace";
import { deskModel, useDeskPlacement, useDeskTabs } from "@/features/inbox/desk-tabs";
import { useUrlBootstrap } from "@/state/bootstrap";
import { deskLayout } from "@/features/inbox/desk-preferences";
import { InboxWorkbench } from "@/features/inbox/InboxWorkbench";
import { useConversation } from "@/features/coordinator/coordinator";
import { useViewStore } from "@/state/view-store";
import {
  openInboxCheck,
  openInboxFile,
  openInboxFiles,
  openInboxPage,
  pickInboxTarget,
  useInboxStore,
} from "@/features/inbox/state";
import { useTaskActionSlot } from "@/features/coordinator/task-action-slot";
import { queryClient } from "@/data/query-client";
import { resources } from "@/data/resources";
import { act, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach,expect,test,vi } from "vitest";
import { i18n,startI18n } from "@alpacawork/i18n";
import { historyCursor } from "@alpacawork/contract";
import { HISTORY_WINDOW_MAX } from "@alpacawork/contract/control";
import type { CheckStatus,ChecklistSummary,TaskChecklistView,TaskHistoryDTO } from "@alpacawork/contract";
import { ApiError } from "@/data/client";
import { markdownMediumId } from "@alpacawork/contract/markdown";
import { fileShelves } from "@/domain/task-files";
import { indexTasks,type TaskIndex } from "@/domain/tasks";
import { relatedListsOf } from "@/features/reader/related-lists";
import { ChatHeightEdge, useChatHeightStyle } from "@/features/inbox/chat-height";
import { EMPTY_CHECKLIST } from "@/features/reader/turns/turn-checks";
import { countedLabel,filesBeyondRows,showsFilesEntry,widgetsOf,type WidgetFacts } from "@/features/inbox/RightPanel";
import { deliverablesOf } from "@/features/inbox/side-shared";
import { TooltipProvider } from "@/features/inbox/ui/tooltip";
import { HomeTaskList } from "@/features/inbox/HomeTaskList";
import { ListPager } from "@/features/reader/ReaderHeader";
import { ListNavigationProvider } from "@/features/tree/list-navigation";
import { automation, listOf, result, run as automationRun, seedAutomations, seedLatest, seedOne, seedResults, version } from "./automation-fixture";
import { Workbench } from "../src/features/shell/Workbench";
import { chooseBesideScope } from "../src/features/inbox/beside-scope";
import { dto, historyFixture, homeFixture, narrowScreen, run, screenData, taskFixture, TestWorkspace, tree, userBall } from "./fixtures";

afterEach(() => {
  for (const face of ["automations", "changes"]) deskModel(face).store.setState(deskModel(face).store.getInitialState(), true);
});

function TestInboxDesk({ placement = "strip", oneColumn = false }: { placement?: "strip" | "pinned"; oneColumn?: boolean }) {
  useDeskPlacement("T1", oneColumn);
  useUrlBootstrap();
  return <InboxDesk placement={placement} {...useDeskShape(useDesk("T1"), oneColumn)} />;
}

function startDeskAtTask() {
  useViewStore.setState(useViewStore.getInitialState());
  useDeskTabs.setState(useDeskTabs.getInitialState());
  history.replaceState(null, "", "/?task=T1&agent=1");
}

type CheckItem = TaskChecklistView["groups"][number]["items"][number];

function checkItem(id: string, status: CheckStatus): CheckItem {
  return {
    id,
    text: id,
    pass: id,
    how: "self",
    path: null,
    source: { kind: "none" },
    version: 1,
    generation: 1,
    status,
    ngs: status === "ng" ? 1 : 0,
    events: [],
  } as unknown as CheckItem;
}

function checklistView(statuses: CheckStatus[]): TaskChecklistView {
  const summary: ChecklistSummary = { ok: 0, ng: 0, unchecked: 0, excluded: 0 };
  for (const status of statuses) summary[status] += 1;
  return {
    summary,
    senders: {},
    groups: [{ path: null, summary, items: statuses.map((status, i) => checkItem(`c${i + 1}`, status)) }],
  };
}

function baseFacts(overrides: Partial<WidgetFacts> = {}): WidgetFacts {
  const tasks = screenData(tree({ tasks: [dto({ id: "T1" })] })).tasks;
  return {
    task: tasks[0]!,
    detail: undefined,
    index: indexTasks(tasks),
    lists: null,
    checklist: undefined,
    deliverables: [],
    hasStats: false,
    ...overrides,
  };
}

test("widgetsOf counts a card once for the strip, its name and its heading, and caps counts above 99", () => {
  const allOk = widgetsOf(baseFacts({ checklist: checklistView(["ok", "ok", "ok", "excluded"]) }));
  expect(allOk.find((w) => w.key === "checklist")?.figure).toEqual({ value: "3/3", tone: "done", says: [{ of: "ok", n: "3/3" }] });

  const someNg = widgetsOf(baseFacts({ checklist: checklistView(["ok", "ok", "ng"]) }));
  expect(someNg.find((w) => w.key === "checklist")?.figure).toEqual({ value: "1", tone: "ng", says: [{ of: "ok", n: "2/3" }, { of: "ng", n: "1" }] });

  const noneChecked = widgetsOf(baseFacts({ checklist: checklistView(["unchecked", "unchecked", "unchecked"]) }));
  expect(noneChecked.find((w) => w.key === "checklist")?.figure).toEqual({ value: "0/3", says: [{ of: "ok", n: "0/3" }] });

  // A started task with 0 checks still shows its checklist card, which counts nothing; unstarted tasks and projects omit it.
  const zeroWithTurns = widgetsOf(baseFacts({ checklist: EMPTY_CHECKLIST, hasTurns: true }));
  const none = zeroWithTurns.find((w) => w.key === "checklist");
  expect(none).toBeDefined();
  expect(none?.figure).toBeUndefined();
  expect(widgetsOf(baseFacts({ checklist: EMPTY_CHECKLIST, hasTurns: false })).some((w) => w.key === "checklist")).toBe(false);
  const projectTask = screenData(tree({ tasks: [dto({ id: "P1", kind: "project" })] })).tasks[0]!;
  expect(widgetsOf(baseFacts({ task: projectTask, checklist: EMPTY_CHECKLIST, hasTurns: true })).some((w) => w.key === "checklist")).toBe(false);

  const manyDeliverables = Array.from({ length: 100 }, (_, i) => ({
    file: { name: `f${i}.txt`, size: 10, revision: "1", at: "2026-12-12T00:00:00Z" },
    label: `f${i}.txt`,
  }));
  const over = widgetsOf(
    baseFacts({
      deliverables: manyDeliverables,
      hasStats: true,
    }),
  );
  expect(over.find((w) => w.key === "artifacts")?.figure?.value).toBe("99+");
  expect(over.find((w) => w.key === "stats")?.figure).toBeUndefined();
});

test("the task tree's children figure is the server's count, and absent for a task without children", () => {
  const tasks = screenData(tree({ tasks: [dto({ id: "T1" }), dto({ id: "T2", parentId: "T1" }), dto({ id: "T3", parentId: "T1" })] })).tasks;
  const facts = (id: string, counts: TaskIndex["childCounts"]) => {
    const index = indexTasks(tasks, counts);
    const task = index.byId.get(id)!;
    return baseFacts({ task, index, lists: relatedListsOf(task, index) });
  };
  const count = (live: number, done: number) => ({ live, finished: done, below: live + done, states: { done } }) as NonNullable<TaskIndex["childCounts"]>[string];
  const t = ((key: string, opts?: Record<string, unknown>) => `${key} ${opts?.done ?? ""}/${opts?.n ?? ""}`.trim()) as Parameters<typeof countedLabel>[2];

  // Two children in the list, but the server says one more is finished: the figure follows the server.
  const parent = widgetsOf(facts("T1", { T1: count(2, 1) })).find((w) => w.key === "family")!;
  expect(parent.figure).toMatchObject({ value: "1/3" });
  expect(countedLabel(parent, parent.figure, t)).toContain("1/3");

  const allDone = widgetsOf(facts("T1", { T1: count(0, 2) })).find((w) => w.key === "family")!;
  expect(allDone.figure).toMatchObject({ value: "2/2", tone: "done" });

  // A child has a tree to show, and no figure of its own.
  const leaf = widgetsOf(facts("T2", { T1: count(2, 0) })).find((w) => w.key === "family")!;
  expect(leaf.figure).toBeUndefined();

  // A task alone has no tree card.
  expect(widgetsOf(baseFacts()).some((w) => w.key === "family")).toBe(false);
});

test("a folded card names what needs attention first, two at most, or its newest record quietly when nothing does", () => {
  const gistOf = (facts: Partial<WidgetFacts>, key: string) => widgetsOf(baseFacts(facts)).find((w) => w.key === key)!.gist!;
  const named = (gist: ReturnType<typeof gistOf>) => gist.lines.map((line) => `${line.item.key}${line.quiet ? " quiet" : ""}`);

  // Checks: how they divide, and the failed ones; with none failed the bar says it all.
  const checks = gistOf({ checklist: checklistView(["ok", "ng", "unchecked", "ng", "ng", "excluded"]) }, "checklist");
  expect(checks.bar).toEqual([{ tone: "ok", share: 1 }, { tone: "ng", share: 3 }, { tone: "checking", share: 0 }, { tone: "unchecked", share: 1 }]);
  expect(named(checks)).toEqual(["c2", "c4"]);
  expect(gistOf({ checklist: checklistView(["ok", "unchecked"]) }, "checklist").lines).toEqual([]);

  // One failed is checked again: the bar and the figure say it as its mark does, and it keeps its place and its name here.
  const again = checklistView(["ok", "ng", "unchecked", "ng"]);
  Object.assign(again.groups.flatMap(({ items }) => items)[1]!, { checking: "R7" });
  const rechecked = widgetsOf(baseFacts({ checklist: again })).find((w) => w.key === "checklist")!;
  expect(rechecked.gist!.bar!.map(({ tone, share }) => `${tone} ${share}`)).toEqual(["ok 1", "ng 1", "checking 1", "unchecked 1"]);
  expect(rechecked.figure).toMatchObject({ value: "1", tone: "ng", says: [{ of: "ok", n: "1/4" }, { of: "ng", n: "1" }, { of: "checking", n: "1" }] });
  expect(named(rechecked.gist!)).toEqual(["c2", "c4"]);

  // Deliverables: one with a failed verdict comes before a newer one; a dropped one's verdict asks for nothing.
  const deliverable = (id: string, updated_at: string, extra: Partial<NonNullable<WidgetFacts["deliverableEntities"]>[number]> = {}) => ({
    id, name: id, note: "", updated_at, latest: 1, change: null, thumbnail: null, for_item: null, dropped_at: null, drop_reason: null, labels: [], parts: [], ...extra,
  }) as NonNullable<WidgetFacts["deliverableEntities"]>[number];
  const sentBack = deliverable("D1", "2026-12-01T00:00:00Z", { verdict_summary: { ok: 0, ng: 2 } });
  const newest = deliverable("D2", "2026-12-03T00:00:00Z");
  const dropped = deliverable("D3", "2026-12-02T00:00:00Z", { verdict_summary: { ok: 0, ng: 1 }, dropped_at: "2026-12-02T01:00:00Z" });
  expect(named(gistOf({ deliverableEntities: [newest, sentBack, dropped] }, "artifacts"))).toEqual(["D1"]);
  expect(named(gistOf({ deliverableEntities: [newest, dropped] }, "artifacts"))).toEqual(["D2 quiet"]);
});

test("a computer's card names three records at most, the ones that need attention first, the others behind them", () => {
  const summaryOf = (facts: Partial<WidgetFacts>, key: string) => {
    const { lines, rest } = widgetsOf(baseFacts(facts)).find((w) => w.key === key)!.summary;
    return [lines, rest].map((part) => part.map(({ item }) => item.key));
  };
  const checklist = checklistView(["ok", "unchecked", "ng", "unchecked", "ng"]);
  expect(summaryOf({ checklist, hasTurns: true }, "checklist")).toEqual([["c3", "c5", "c2"], ["c4", "c1"]]);
});

test("the folded task tree draws its children as one bar and names the ones that need attention, failed first", () => {
  const at = "2026-12-01T00:00:00.000Z";
  const count = (live: number, done: number) => ({ live, finished: done, below: live + done, states: { done } }) as NonNullable<TaskIndex["childCounts"]>[string];
  const gistOf = (given: Parameters<typeof tree>[0], id: string, counts: TaskIndex["childCounts"]) => {
    const index = indexTasks(screenData(tree(given)).tasks, counts);
    const task = index.byId.get(id)!;
    return widgetsOf(baseFacts({ task, index, lists: relatedListsOf(task, index) })).find((w) => w.key === "family")!.gist!;
  };
  const child = (id: string, state: ReturnType<typeof dto>["state"]) => dto({ id, parentId: "T1", state });

  // Two finished (the server's count), then the ones going by their look (one that waits or has not started stays
  // neutral); a stopped child is neither drawn nor named.
  const mixed = gistOf({
    tasks: [dto({ id: "T1" }), child("T2", "doing"), child("T3", "todo"), child("T4", "doing"), child("T5", "error"), child("T6", "stopped")],
    balls: { T4: userBall("question", "L4", at, { questionId: "11111111-1111-4111-8111-111111111111" }) },
  }, "T1", { T1: count(4, 2) });
  expect(mixed.bar).toEqual([
    { tone: "ok", share: 1 }, { tone: "ok", share: 1 },
    { tone: "turn", share: 1 }, { tone: "error", share: 1 }, { tone: "unchecked", share: 1 }, { tone: "unchecked", share: 1 },
  ]);
  expect(mixed.lines.map((line) => `${line.item.key}${line.quiet ? " quiet" : ""}`)).toEqual(["T5", "T4"]);

  // Past 24 children the bar has one part for each look, so no part gets too thin to see.
  const many = gistOf({ tasks: [dto({ id: "T1" }), child("T2", "doing"), child("T3", "error")] }, "T1", { T1: count(2, 28) });
  expect(many.bar).toEqual([{ tone: "ok", share: 28 }, { tone: "error", share: 1 }, { tone: "unchecked", share: 1 }]);

  // A task without children says where it sits: its parent, quietly.
  const leaf = gistOf({ tasks: [dto({ id: "T1" }), child("T2", "doing")] }, "T2", { T1: count(1, 0) });
  expect(leaf.bar).toBeUndefined();
  expect(leaf.lines.map((line) => `${line.item.key}${line.quiet ? " quiet" : ""}`)).toEqual(["T1 quiet"]);
});

test("double-clicking the conversation height edge returns it to the first height", () => {
  startI18n();
  const column = createRef<HTMLDivElement>(), stage = createRef<HTMLDivElement>();
  const key = "alpacawork.inbox.chatHeight";
  const variable = "--layout-chat-h";
  let panelEl: HTMLDivElement | null = null;
  function ConversationColumn() {
    const style = useChatHeightStyle();
    const [panel, setPanel] = useState<HTMLDivElement | null>(null);
    return <div ref={column} style={style}>
      <div ref={stage} />
      <div ref={(node) => { panelEl = node; setPanel(node); }} />
      <ChatHeightEdge columnRef={column} stageRef={stage} panel={panel} />
    </div>;
  }

  localStorage.setItem(key, "420");
  const view = render(<ConversationColumn />);
  try {
    Object.defineProperty(stage.current!, "offsetHeight", { value: 800, configurable: true });
    Object.defineProperty(panelEl!, "offsetHeight", { value: 420, configurable: true });
    expect(column.current!.style.getPropertyValue(variable)).toBe("420px");

    fireEvent.doubleClick(within(view.container).getByRole("separator"));

    expect(localStorage.getItem(key)).toBeNull();
    expect(column.current!.style.getPropertyValue(variable)).toBe("");
  } finally {
    view.unmount();
    localStorage.removeItem(key);
    localStorage.removeItem("alpacawork.inbox.chatHeightSmaller");
  }
});

test("a native title shows as the inbox's tip while pointed at, and the element gets it back after", () => {
  vi.useFakeTimers();
  // Unmounted at the end: the layer listens on the document, so one left on the page would answer the next test too.
  const view = render(<TooltipProvider><button type="button" title="Model in use">m</button></TooltipProvider>);
  try {
    const button = view.getByRole("button");

    fireEvent.pointerOver(button, { pointerType: "mouse" });
    expect(button.getAttribute("title")).toBe("");
    act(() => { vi.advanceTimersByTime(600); });
    expect(document.querySelector("[data-inbox-title-tip]")?.textContent).toBe("Model in use");

    fireEvent.pointerOver(document.body, { pointerType: "mouse" });
    expect(button.getAttribute("title")).toBe("Model in use");
    expect(document.querySelector("[data-inbox-title-tip]")).toBeNull();
  } finally {
    view.unmount();
    vi.useRealTimers();
  }
});

test("the reader can step into a task group only while it is open", async () => {
  foldsOpen.remove();
  startI18n();
  await i18n.changeLanguage("en");
  const data = screenData(tree({
    tasks: [dto({ id: "T1" }), taskFixture({ id: "T2", ball: userBall("review", "turn", new Date().toISOString()) })],
    home: homeFixture([{ taskId: "T1", section: "doing" }, { taskId: "T2", section: "review" }]),
  }));
  seedAutomations(data, listOf([]));
  const view = render(
    <TestWorkspace data={data}>
      <ListNavigationProvider>
        <TooltipProvider><HomeTaskList mode="inbox" widthTier="wide" /></TooltipProvider>
        <ListPager id="T2" labels={{ previous: "Previous", next: "Next" }} />
      </ListNavigationProvider>
    </TestWorkspace>,
  );
  try {
    const previous = view.getByRole("button", { name: "Previous" }) as HTMLButtonElement;
    const heading = view.getByText(i18n.t("tree:home.running"));
    expect(previous.disabled).toBe(true);
    fireEvent.click(heading);
    expect(previous.disabled).toBe(false);
    fireEvent.click(heading);
    expect(previous.disabled).toBe(true);
  } finally {
    view.unmount();
  }
});

test("opening a patch or a gallery in History leaves the reader in control", async () => {
  startI18n();
  const at = "2026-09-24T13:00:00Z";
  const picture = { name: "picture.png", size: 128, at, revision: "1" };
  const data = screenData(tree({
    tasks: [dto({ id: "T1", files: [picture] })],
    history: { T1: historyFixture([
      { id: "picture", kind: "comment", at, title: "Preview", summary: `![Picture](${picture.name})` },
    ]) },
  }));
  seedAutomations(data, listOf([]));
  useViewStore.getState().openTask("T1", { reader: true });
  function HistoryDesk() {
    return <InboxDesk placement="strip" {...useDeskShape(useDesk("T1"), false)} />;
  }
  const view = render(<TestWorkspace data={data}><TooltipProvider><HistoryDesk /></TooltipProvider></TestWorkspace>);
  try {
    act(() => useViewStore.getState().setView("T1/change.patch"));
    expect.soft(view.container.querySelector("[data-diff-viewer]")).toBeTruthy();
    act(() => useViewStore.getState().setView(null));
    fireEvent.click(view.getByRole("button", { name: "Picture" }));
    expect(useViewStore.getState().image).toBe(markdownMediumId("log:T1:picture", {
      kind: "file", occurrence: 0, path: picture.name, alt: "Picture",
    }));
    expect(await view.findByRole("dialog", { name: "Picture" })).toBeTruthy();
  } finally {
    view.unmount();
    useViewStore.setState(useViewStore.getInitialState());
    useInboxStore.setState(useInboxStore.getInitialState());
    queryClient.clear();
  }
});

test("tabs keep their address in the view store and clear cleanly when closed", () => {
  startI18n();
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  seedAutomations(data, listOf([]));
  startDeskAtTask();
  const view = render(<TestWorkspace data={data}><TooltipProvider><TestInboxDesk /></TooltipProvider></TestWorkspace>);
  try {
    fireEvent.pointerDown(view.container.querySelector('[data-desk-slot="center.top"]')!);
    act(() => openInboxFile("T1", "notes.md"));
    expect(useViewStore.getState().view).toBe("T1/notes.md");
    expect(useViewStore.getState().reader.pane).toBe("task");
    expect(view.container.querySelector('[data-inbox-tab="file"][data-active]')).toBeTruthy();

    fireEvent.pointerDown(view.container.querySelector('[data-desk-slot="center.top"]')!);
    act(() => openInboxPage("T1", "context"));
    expect(useViewStore.getState().reader.pane).toBe("about");
    expect(useViewStore.getState().view).toBeNull();
    expect(view.container.querySelector('[data-widget-page="context"]')).toBeTruthy();

    fireEvent.pointerDown(view.container.querySelector('[data-desk-slot="center.top"]')!);
    act(() => openInboxCheck("T1", "C1"));
    expect(useViewStore.getState().reader.pane).toBe("task");
    expect(useViewStore.getState().view).toBe("checklist:T1/C1");
    expect(view.container.querySelector('[data-inbox-tab="checklist"][data-active]')).toBeTruthy();

    fireEvent.click(view.container.querySelector('[data-inbox-tab="checklist"] [data-inbox-tab-close]')!);
    expect(useViewStore.getState().view).toBeNull();
  } finally {
    view.unmount();
    useViewStore.setState(useViewStore.getInitialState());
    useInboxStore.setState(useInboxStore.getInitialState());
    queryClient.clear();
  }
});

test("Overview offers a jump to History while the URL still names a file on the desk", () => {
  startI18n();
  const patch = { name: "change.patch", size: 10, revision: "r1", at: "2026-09-24T10:00:00Z" };
  const note = { ...patch, name: "notes.md" };
  const data = screenData(tree({ tasks: [dto({ id: "T1", files: [patch, note] })] }));
  seedAutomations(data, listOf([]));
  const layout = deskLayout.get();
  startDeskAtTask();
  const view = render(<TestWorkspace data={data}><TestInboxDesk placement="pinned" /></TestWorkspace>);
  try {
    const page: TaskHistoryDTO = {
      events: historyFixture([{ id: "report", kind: "report", title: "The notes are ready", turn: { key: "first", part: "result" } }]),
      nextBefore: null, live: null,
      turns: { first: { number: 1, from: "2026-09-24T10:00:00Z", to: null, seats: 1, tokens: null, version: "first", live: false, reasons: [],
        result: { key: "log:T1:report", cursor: "result", heading: { text: "The notes are ready" } } } },
    };
    act(() => {
      queryClient.setQueryData(resources.history(data.info.root, "T1").queryKey, { pages: [page], pageParams: [null] });
      queryClient.setQueryData(turnResources.index(data.info.root, "T1", "a:0").queryKey, {
        pages: [{ turns: page.turns ?? {}, of: "a:0", nextBefore: null }], pageParams: [null],
      });
    });
    fireEvent.pointerDown(view.container.querySelector('[data-desk-slot="center.top"]')!);
    act(() => openInboxFile("T1", "notes.md"));
    expect(useViewStore.getState().view).toBe("T1/notes.md");
    const gears = () => [...view.container.querySelectorAll("[data-check-catalog-open]")].filter(gear => !gear.closest(".invisible"));
    expect(gears()).toHaveLength(1);
    fireEvent.click(view.container.querySelector('[data-widget-right] [data-widget-open="checklist"]')!);
    // The card keeps its gear while the tab shows its own, so the card's buttons never move.
    expect(gears().map(gear => !!gear.closest("[data-inbox-widget]")).sort()).toEqual([false, true]);
    const turn = view.container.querySelector('[data-widget-page="turns"] [data-turn-index-row]');
    expect(turn?.textContent).toContain("The notes are ready");
    expect(turn?.querySelector('[data-turn-tag="1"]')).not.toBeNull();
    // The turns' gear stands among the tab row's actions, with no band of its own over the list.
    const pane = turn!.closest("[data-desk-slot]")!;
    const rowGear = () => pane.querySelector<HTMLButtonElement>("[data-desk-tab-actions] [data-check-catalog-open]");
    expect(rowGear()!.closest(".invisible")).toBeNull();
    expect(pane.querySelector("[data-desk-body] :is([data-panel-bar], [data-check-catalog-open])")).toBeNull();
    fireEvent.click(turn!.querySelector("[data-turn-jump]")!);
    expect(useInboxStore.getState().historyMove).toMatchObject({ taskId: "T1", target: { kind: "turn", turnKey: "first" } });

    fireEvent.pointerDown(view.container.querySelector('[data-desk-slot="right.top"]')!);
    act(() => openInboxFiles("T1"));
    const patchRow = view.container.querySelector<HTMLButtonElement>('[data-file-row="change.patch"]')!;
    fireEvent.click(patchRow);
    expect(view.container.querySelector("[data-diff-viewer]")).toBeTruthy();
    expect(patchRow.getAttribute("aria-current")).toBe("true");
    fireEvent.click(patchRow);
    expect(view.container.querySelector("[data-diff-viewer]")).toBeNull();

    const noteRow = view.container.querySelector('[data-file-row="notes.md"]')!;
    fireEvent.pointerDown(noteRow);
    fireEvent.click(noteRow);
    // Nothing is to the right of the list, so the file comes forward over it.
    const noteTab = view.container.querySelector('[data-desk-tab="file:notes.md"] [role="tab"]');
    expect(view.container.querySelector('[data-desk-tab="files"] [role="tab"]')?.getAttribute("aria-selected")).toBe("false");
    expect(noteTab?.getAttribute("aria-selected")).toBe("true");

    // A pane with no turns tab has no gear in its row; on another tab of the turns' pane the gear only keeps its room.
    expect(view.container.querySelector('[data-desk-slot="center.top"] [data-desk-tab-actions] [data-check-catalog-open]')).toBeNull();
    expect(rowGear()!.closest(".invisible")).not.toBeNull();
    fireEvent.click(pane.querySelector('[data-desk-tab="turns"] [role="tab"]')!);
    expect(rowGear()!.closest(".invisible")).toBeNull();
    fireEvent.click(rowGear()!);
    expect(useViewStore.getState().view).toBe("check-catalog:T1");
  } finally {
    view.unmount();
    deskLayout.set(layout);
    useDeskTabs.setState(useDeskTabs.getInitialState());
    useViewStore.setState(useViewStore.getInitialState());
    useInboxStore.setState(useInboxStore.getInitialState());
    queryClient.clear();
  }
});

test("opening analysis from the inbox navigation does not open the coordinator chat", () => {
  useConversation.setState(useConversation.getInitialState());
  try {
    pickInboxTarget("analysis");
    expect(useViewStore.getState().analysis).not.toBeNull();
    expect(useConversation.getState().open).toBe(false);
    expect(useConversation.getState().expanded).toBe(false);
  } finally {
    useViewStore.setState(useViewStore.getInitialState());
    useConversation.setState(useConversation.getInitialState());
  }
});

function renderDesktop(data: ReturnType<typeof screenData>) {
  return render(
    <TestWorkspace data={data}>
      <ListNavigationProvider>
        <TooltipProvider>
          <InboxWorkbench ready regionReady progress={null} settings={() => {}} dialogs={null} guide={null} />
        </TooltipProvider>
      </ListNavigationProvider>
    </TestWorkspace>,
  );
}

test("choosing another automation updates the same workspace tab", async () => {
  startI18n();
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  seedAutomations(data, listOf([automation({ id: "A2", name: "Morning" }), automation({ id: "A3", name: "Evening" })]));
  history.replaceState(null, "", "/?face=automations&agent=1");
  const view = render(<TestWorkspace data={data}><Workbench /></TestWorkspace>);
  try {
    const tab = '[data-desk-tab="automation"]';
    const read = () => view.container.querySelector(tab + ' [role="tab"]')?.getAttribute("aria-label");
    const automationRow = (id: string) => view.container.querySelector('[data-automation-open="' + id + '"]');
    await waitFor(() => expect(automationRow("A2")).toBeTruthy());
    fireEvent.click(automationRow("A2")!);
    await waitFor(() => expect(view.container.querySelector(tab)).toBeTruthy());
    expect(new URL(location.href).searchParams.get("automation")).toBe("A2");

    fireEvent.click(automationRow("A3")!);
    await waitFor(() => expect(read()).toBe("Automation · Evening"));
    expect(view.container.querySelectorAll(tab)).toHaveLength(1);
    expect(new URL(location.href).searchParams.get("automation")).toBe("A3");

    // Its tab stays open beside another tab of the face, and so does the mark on its row.
    act(() => deskModel("automations").store.setState({ oneColumn: false }));
    const marked = () => [...view.container.querySelectorAll('[data-automation-row][aria-current="true"]')].map(row => row.getAttribute("data-automation-row"));
    act(() => showAutomationsTab("runs"));
    act(() => showAutomationsTab("list"));
    await waitFor(() => expect(automationRow("A3")).toBeTruthy());
    expect(read()).toBe("Automation · Evening");
    expect(marked()).toEqual(["A3"]);
  } finally {
    view.unmount();
    history.replaceState(null, "", "/");
    useViewStore.setState(useViewStore.getInitialState());
    useConversation.setState(useConversation.getInitialState());
    queryClient.clear();
  }
});

test.each(["automations", "changes"] as const)("a task over %s opens automation runs from Overview and shows no strip above History", async (face) => {
  startI18n();
  await i18n.changeLanguage("en");
  const base = version();
  const taskEvent = { ...base, facts: { ...base.facts, when: { on: [{ event: "request" as const, before: false, where: {} }], filter: null } } };
  const data = screenData(tree({ tasks: [dto({ id: "T1", title: "Task with automation runs" })] }));
  seedAutomations(data, listOf([automation({ id: "A1", name: "Rule checker", latest: taskEvent, live: taskEvent })]));
  const failed = result(automationRun(7, { automationId: "A1", state: "failed", summary: null, reasonKind: "program_failed", reasonText: "Synthetic failure" }));
  seedLatest(data, {}, [failed]);
  seedResults(data, {}, [failed]);
  chooseBesideScope("automations", "all");
  useViewStore.setState({ navigationReady: true });
  history.replaceState(null, "", `/?face=${face}&agent=1`);
  const view = render(<TestWorkspace data={data}><Workbench /></TestWorkspace>);
  try {
    act(() => useViewStore.getState().openTask("T1", { reader: true }));
    await waitFor(() => expect(view.container.querySelector("[data-desk-slot] [data-report-feed]")).toBeTruthy());
    expect(view.container.querySelector("[data-task-automation-runs]")).toBeNull();
    expect(view.container.querySelector("[data-task-automation-run]")).toBeNull();

    fireEvent.click(view.container.querySelector("[data-desk-slot] [data-reader-overview-button]")!);
    const widget = await waitFor(() => {
      expect(view.container.querySelector('[data-desk-slot] [data-desk-tab="task-overview"]')).toBeTruthy();
      const found = view.container.querySelector("[data-desk-slot] [data-widget-right] [data-inbox-widget='automations']");
      expect(found?.textContent).toContain("Rule checker");
      const row = found?.querySelector('[data-automation-row="A1"]');
      expect(row?.querySelector('[aria-label="Failed"]')).toBeTruthy();
      return row!;
    });
    expect(useViewStore.getState().reader.pane).toBe("task");
    expect(useViewStore.getState().reader.summary).toBe(true);
    fireEvent.click(widget.querySelector("button")!);
    expect(useViewStore.getState().automation).toEqual({ id: "A1", pane: "log" });
    const tab = () => view.container.querySelector('[data-desk-tab="automation"] [role="tab"]');
    await waitFor(() => expect(tab()?.getAttribute("aria-label")).toBe("Automation · Rule checker"));
    expect(tab()?.textContent).toBe("Automation");
  } finally {
    view.unmount();
    useViewStore.setState(useViewStore.getInitialState());
    useInboxStore.setState(useInboxStore.getInitialState());
    useConversation.setState(useConversation.getInitialState());
    queryClient.clear();
  }
});

test("the Overview link generated on desktop opens the same task's Overview on a phone", async () => {
  startI18n();
  await i18n.changeLanguage("en");
  const data = screenData(tree({
    tasks: [dto({ id: "T1", title: "Shared overview task", body: "Task context for the shared overview" })],
    home: homeFixture([{ taskId: "T1", section: "doing" }]),
  }));
  seedAutomations(data, listOf([automation({ id: "A1", name: "Rule checker" })]));
  useViewStore.setState(useViewStore.getInitialState());
  useConversation.setState(useConversation.getInitialState());
  history.replaceState(null, "", "/?face=automations&task=T1&agent=1");
  const desktop = narrowScreen(false);
  const pc = render(<TestWorkspace data={data}><Workbench /></TestWorkspace>);
  let shared = "";
  try {
    const overview = await waitFor(() => {
      const found = pc.container.querySelector<HTMLElement>("[data-desk-slot] [data-reader-overview-button]");
      expect(found).toBeTruthy();
      return found!;
    });
    fireEvent.click(overview);
    await waitFor(() => expect(pc.container.querySelector("[data-desk-slot] [data-widget-right] [data-inbox-widget='context']")).toBeTruthy());
    const url = new URL(location.href);
    expect(url.searchParams.get("task")).toBe("T1");
    expect(url.searchParams.get("summary")).toBe("1");
    expect(url.searchParams.get("tab")).toBeNull();
    shared = url.href;
    pc.unmount();

    history.replaceState(null, "", shared);
    useViewStore.setState(useViewStore.getInitialState());
    const phone = narrowScreen(true);
    try {
      const mobile = render(<TestWorkspace data={data}><Workbench /></TestWorkspace>);
      try {
        await waitFor(() => expect(useViewStore.getState()).toMatchObject({
          selected: "T1",
          reader: { open: true, pane: "task", summary: true },
        }));
        const details = mobile.container.querySelector<HTMLElement>("[data-phone-details]")!;
        expect(details).toBeTruthy();
        expect(mobile.container.querySelector("[data-phone-switch]")?.getAttribute("aria-current")).toBe("page");
        await waitFor(() => expect(details.querySelector("[data-widget-right] [data-inbox-widget='context']")).toBeTruthy());
      } finally { mobile.unmount(); }
    } finally { phone.restore(); }
  } finally {
    pc.unmount();
    desktop.restore();
    history.replaceState(null, "", "/");
    useViewStore.setState(useViewStore.getInitialState());
    useInboxStore.setState(useInboxStore.getInitialState());
    useConversation.setState(useConversation.getInitialState());
    queryClient.clear();
  }
});

test("a task over a face desk opens in History, Overview opens in its own tab, and History keeps its latest and refusal actions", async () => {
  startI18n();
  await i18n.changeLanguage("en");
  const data = screenData(tree({
    tasks: [dto({ id: "T1", title: "Task with History", body: "Task context" })],
    home: homeFixture([{ taskId: "T1", section: "doing" }]),
  }));
  seedAutomations(data, listOf([automation({ id: "A1", name: "Rule checker" })]));
  useViewStore.setState(useViewStore.getInitialState());
  useInboxStore.setState(useInboxStore.getInitialState());
  useConversation.setState(useConversation.getInitialState());
  history.replaceState(null, "", "/?face=automations&task=T1&agent=1");
  const moveHistoryTo = vi.spyOn(useInboxStore.getState(), "moveHistoryTo").mockImplementation(() => {});
  const view = render(<TestWorkspace data={data}><Workbench /></TestWorkspace>);
  try {
    await waitFor(() => expect(view.container.querySelector("[data-desk-slot] [data-report-feed]")).toBeTruthy());
    expect(view.container.querySelector("[data-desk-slot] [data-reader-entries]")).toBeNull();
    const key = resources.history(data.info.root, "T1").queryKey;
    const events = historyFixture([{ id: "E1", kind: "report", title: "Earlier report", at: "2026-09-24T09:05:00Z", turn: { key: "first", part: "result" } }]);
    const page = { at: historyCursor(events[0]!), events, nextBefore: null, live: null };
    act(() => {
      queryClient.setQueryData(key, { pages: [page], pageParams: [null] });
      queryClient.setQueryData(turnResources.index(data.info.root, "T1", "a:0").queryKey, {
        pages: [{ turns: {}, of: "a:0", nextBefore: null }], pageParams: [null],
      });
    });
    const jumpButtons = () => within(view.container).queryAllByRole("button", { name: "Jump to latest" });
    await waitFor(() => expect(jumpButtons()).toHaveLength(1));
    fireEvent.click(jumpButtons()[0]!);
    expect(moveHistoryTo).toHaveBeenLastCalledWith("T1", { kind: "latest" });

    fireEvent.click(view.container.querySelector("[data-desk-slot] [data-reader-overview-button]")!);
    await waitFor(() => expect(view.container.querySelector('[data-desk-slot] [data-desk-tab="task-overview"] [role="tab"][aria-selected="true"]')).toBeTruthy());
    expect(view.container.querySelector("[data-desk-slot] [data-widget-right] [data-inbox-widget='context']")).toBeTruthy();
    expect(view.container.querySelector("[data-read-failure]")).toBeNull();
    // History stays on screen until the Overview's cards are whole.
    await waitFor(() => expect(jumpButtons()).toHaveLength(0));

    fireEvent.click(view.container.querySelector('[data-desk-slot] [data-desk-tab="task:T1"] [role="tab"]')!);
    await waitFor(() => expect(jumpButtons()).toHaveLength(1));
    const refusal = new ApiError("History window is too large", "conflict", "reread", undefined, [], { kind: "history_window_too_large", limit: HISTORY_WINDOW_MAX });
    act(() => { queryClient.getQueryCache().find({ queryKey: key })?.setState({ status: "error", error: refusal, fetchStatus: "idle" }); });
    await waitFor(() => expect(view.container.querySelector("[data-desk-slot] [data-read-failure]")).toBeTruthy());
    expect(jumpButtons()).toHaveLength(1);
    fireEvent.click(jumpButtons()[0]!);
    expect(moveHistoryTo).toHaveBeenLastCalledWith("T1", { kind: "latest" });

    fireEvent.click(view.container.querySelector('[data-desk-slot] [data-desk-tab="task-overview"] [role="tab"]')!);
    await waitFor(() => expect(view.container.querySelector("[data-desk-slot] [data-widget-right] [data-inbox-widget='context']")).toBeTruthy());
    await waitFor(() => expect(view.container.querySelector("[data-desk-slot] [data-report-feed]")).toBeNull());
    expect(jumpButtons()).toHaveLength(0);
  } finally {
    moveHistoryTo.mockRestore();
    view.unmount();
    history.replaceState(null, "", "/");
    useViewStore.setState(useViewStore.getInitialState());
    useInboxStore.setState(useInboxStore.getInitialState());
    useConversation.setState(useConversation.getInitialState());
    queryClient.clear();
  }
});

test("clicking a task in the left list while on analysis or automations switches to the task screen", () => {
  startI18n();
  const data = screenData(tree({
    tasks: [taskFixture({ id: "T1", title: "Review work", ball: userBall("review", "turn", new Date().toISOString()) })],
    home: homeFixture([{ taskId: "T1", section: "review" }]),
  }));
  const morning = automation({ id: "A2", name: "Morning" });
  seedAutomations(data, listOf([morning]));
  seedOne(data, morning);
  useViewStore.setState({ navigationReady: true });
  showAutomationsFace();
  const view = renderDesktop(data);
  try {
    const row = view.container.querySelector<HTMLButtonElement>('[data-inbox-left] [data-read="T1"]');
    expect(row).toBeTruthy();
    fireEvent.click(row!);
    expect(useViewStore.getState().automations).toBeNull();
    expect(useViewStore.getState().reader.open).toBe(true);
    expect(useViewStore.getState().selected).toBe("T1");
    expect(view.container.querySelector("[data-inbox-center-pane]")).toBeTruthy();
    expect(view.container.querySelector("[data-inbox-face-stage]")).toBeNull();

    act(() => pickInboxTarget("analysis"));
    expect(useViewStore.getState().analysis).not.toBeNull();
    const rowOnAnalysis = view.container.querySelector<HTMLButtonElement>('[data-inbox-left] [data-read="T1"]');
    expect(rowOnAnalysis).toBeTruthy();
    fireEvent.click(rowOnAnalysis!);
    expect(useViewStore.getState().analysis).toBeNull();
    expect(useViewStore.getState().reader.open).toBe(true);
    expect(useViewStore.getState().selected).toBe("T1");
  } finally {
    view.unmount();
    useViewStore.setState(useViewStore.getInitialState());
    useInboxStore.setState(useInboxStore.getInitialState());
    useConversation.setState(useConversation.getInitialState());
    queryClient.clear();
  }
});

test("an automation pressed in the left list opens as a tab beside the task, which keeps the pane read", async () => {
  startI18n();
  const data = screenData(tree({ tasks: [taskFixture({ id: "T1", title: "Review work" })] }));
  const morning = automation({ id: "A2", name: "Morning" });
  seedAutomations(data, listOf([morning]));
  seedOne(data, morning);
  history.replaceState(null, "", "/?task=T1&reader=1&agent=1");
  const view = render(<TestWorkspace data={data}><Workbench /></TestWorkspace>);
  const row = () => view.container.querySelector<HTMLButtonElement>('[data-row="A2"] [data-inbox-line-open]');
  try {
    await waitFor(() => expect(useViewStore.getState().selected).toBe("T1"));
    act(() => useViewStore.getState().setList("automations"));
    expect(view.container.querySelector('header [data-face="automations"]')).toBeNull();
    await waitFor(() => expect(row()).toBeTruthy());
    fireEvent.click(row()!);
    expect(useViewStore.getState()).toMatchObject({ selected: "T1", automation: null, view: "automation:A2" });
    await waitFor(() => expect(view.container.querySelector("[data-automation-pane]")).toBeTruthy());
    expect(row()!.getAttribute("aria-current")).toBe("true");
  } finally {
    view.unmount();
    useViewStore.setState(useViewStore.getInitialState());
    useInboxStore.setState(useInboxStore.getInitialState());
    useConversation.setState(useConversation.getInitialState());
    queryClient.clear();
  }
});

test("clicking a left task from automations with a filter word clears the query instead of filtering tasks", () => {
  startI18n();
  const data = screenData(tree({
    tasks: [taskFixture({ id: "T1", title: "Review work", ball: userBall("review", "turn", new Date().toISOString()) })],
    home: homeFixture([{ taskId: "T1", section: "review" }]),
  }));
  const morning = automation({ id: "A2", name: "Morning" });
  seedAutomations(data, listOf([morning]));
  seedOne(data, morning);
  useViewStore.setState({ navigationReady: true });
  showAutomationsFace();
  useViewStore.getState().setQuery("Morning");
  const view = renderDesktop(data);
  try {
    expect(useViewStore.getState().query).toBe("Morning");
    const row = view.container.querySelector<HTMLButtonElement>('[data-inbox-left] [data-read="T1"]');
    expect(row).toBeTruthy();
    fireEvent.click(row!);
    expect(useViewStore.getState().automations).toBeNull();
    expect(useViewStore.getState().query).toBe("");
    expect(useViewStore.getState().searchOpen).toBe(false);
    expect(useViewStore.getState().selected).toBe("T1");
    expect(view.container.querySelector('[data-inbox-left] [data-read="T1"]')).toBeTruthy();
  } finally {
    view.unmount();
    useViewStore.setState(useViewStore.getInitialState());
    useInboxStore.setState(useInboxStore.getInitialState());
    useConversation.setState(useConversation.getInitialState());
    queryClient.clear();
  }
});

test("automations face keeps automation search in the filter row while the left search searches tasks", async () => {
  startI18n();
  const data = screenData(tree({ tasks: [dto({ id: "T1", title: "Alpha task" })] }));
  seedAutomations(data, listOf([automation({ id: "A2", name: "Morning" }), automation({ id: "A3", name: "Evening" })]));
  useViewStore.setState({ navigationReady: true });
  showAutomationsFace();
  const view = renderDesktop(data);
  try {
    const autoSearch = await waitFor(() => {
      const input = view.container.querySelector<HTMLInputElement>('[data-automation-filters] [data-search-input][data-search-scope="automations"]');
      expect(input).toBeTruthy();
      return input!;
    });
    vi.useFakeTimers();
    expect(view.container.querySelector("[data-inbox-search]")).toBeNull();

    fireEvent.change(autoSearch!, { target: { value: "Morning" } });
    act(() => { vi.advanceTimersByTime(250); });
    expect(useViewStore.getState().automations).not.toBeNull();
    expect(useViewStore.getState().query).toBe("Morning");
    expect(view.container.querySelector("[data-inbox-search]")).toBeNull();

    fireEvent.click(view.container.querySelector("[data-project-trigger]")!);
    fireEvent.click(document.querySelector("[data-bar-menu-search]")!);
    const taskSearch = view.container.querySelector<HTMLInputElement>('[data-inbox-search] [data-search-input][data-search-scope="tasks"]');
    expect(taskSearch).toBeTruthy();
    expect(taskSearch!.value).toBe("");

    fireEvent.change(taskSearch!, { target: { value: "Alpha" } });
    act(() => { vi.advanceTimersByTime(250); });
    expect(useViewStore.getState().automations).toBeNull();
    expect(useViewStore.getState().query).toBe("Alpha");
  } finally {
    vi.useRealTimers();
    view.unmount();
    useViewStore.setState(useViewStore.getInitialState());
    useInboxStore.setState(useInboxStore.getInitialState());
    useConversation.setState(useConversation.getInitialState());
    queryClient.clear();
  }
});

test("switching tasks does not repaint the list frame but still reveals a folded section", () => {
  startI18n();
  foldsOpen.remove();
  const data = screenData(tree({
    tasks: [dto({ id: "T1" }), dto({ id: "T2" }), dto({ id: "T3" })],
    home: homeFixture([{ taskId: "T1", section: "doing" }]),
  }));
  seedAutomations(data, listOf([]));
  const drawn = vi.fn();
  const view = render(
    <TestWorkspace data={data}>
      <TooltipProvider>
        <Profiler id="list" onRender={drawn}><HomeTaskList mode="inbox" widthTier="wide" /></Profiler>
      </TooltipProvider>
    </TestWorkspace>
  );
  // Neither task has a visible row, so a commit would come from the frame.
  const show = (id: string) => act(() => useViewStore.getState().openTask(id, { reader: true }));
  show("T2");
  drawn.mockClear();
  show("T3");
  expect(drawn).not.toHaveBeenCalled();
  show("T1");
  expect(view.container.querySelector('[data-row="T1"][data-picked]')).toBeTruthy();
  view.unmount();
  useViewStore.setState(useViewStore.getInitialState());
});

test("tasks with no deliverable entities and only root logs/data omit the deliverables card and keep the Files entry", () => {
  const mkFile = (name: string) => ({ name, size: 12, revision: "r1", at: "2026-12-12T00:00:00Z" });
  const logOnly = [mkFile("run.log"), mkFile("result.json"), mkFile("retry.sh")];
  const shelves = fileShelves({ files: logOnly });
  // Only work/ belongs to work; root files stay on the folder shelf.
  expect(shelves.work).toEqual([]);
  expect(shelves.folder.map((f) => f.name)).toEqual(["run.log", "result.json", "retry.sh"]);
  // Fallback deliverables exclude non-reader logs/data so the Files entry stands in for the missing card.
  const fallback = deliverablesOf(shelves);
  expect(fallback).toEqual([]);
  const detail = { id: "T1", files: logOnly, values: {} } as unknown as NonNullable<WidgetFacts["detail"]>;
  const widgets = widgetsOf(baseFacts({ detail, deliverables: fallback }));
  expect(widgets.some((w) => w.key === "artifacts")).toBe(false);
  expect(showsFilesEntry(widgets, detail)).toBe(true);

  // Reader-facing documents and media outside work/ still appear in the fallback deliverables card.
  const withReader = [...logOnly, mkFile("report.md"), mkFile("shot.png")];
  const withReaderFallback = deliverablesOf(fileShelves({ files: withReader }));
  expect(withReaderFallback.map((d) => d.file.name)).toEqual(["report.md", "shot.png"]);
  const withReaderDetail = { id: "T1", files: withReader, values: {} } as unknown as NonNullable<WidgetFacts["detail"]>;
  const withReaderWidgets = widgetsOf(baseFacts({ detail: withReaderDetail, deliverables: withReaderFallback }));
  expect(withReaderWidgets.some((w) => w.key === "artifacts")).toBe(true);
  expect(showsFilesEntry(withReaderWidgets, withReaderDetail)).toBe(false);
  // The logs left off the card stay reachable through the card's "more" line.
  const card = withReaderWidgets.find((w) => w.key === "artifacts")!;
  expect(filesBeyondRows(card, fileShelves({ files: withReader }))).toBe(3);
});

test("leaving History suspends hidden live feed updates while keeping TaskActions, DOM, and scroll position on return", () => {
  startI18n();
  const at = "2026-12-12T00:01:00Z";
  const makeData = (noteText: string) => {
    const data = screenData(tree({
      tasks: [dto({ id: "T1", title: "Task One", state: "doing" })],
      placements: [{
        id: "P1", taskId: "T1", agentId: "codex", profileKey: "codex", responsible: true,
        active: true, revision: 1, startedAt: at, endedAt: null, headRunId: "R1",
        runtime: {
          displayState: "running", reason: null, sourceRunIds: ["R1"], runningCount: 1, queuedCount: 0, since: at,
        },
      }],
      runs: [run("R1", {
        taskId: "T1",
        placementId: "P1",
        state: "running",
        endedAt: null,
        activity: {
          at,
          kind: "tool_start",
          toolName: "Bash",
          doing: { at, toolName: "Bash", command: null },
          note: { at, text: noteText },
          context: null,
          steps: [],
          stepEvents: 1,
          stepsStarted: 1,
        },
      })],
    }));
    seedAutomations(data, listOf([]));
    return data;
  };
  const slot = document.createElement("div");
  document.body.appendChild(slot);
  useTaskActionSlot.setState({ element: slot });
  startDeskAtTask();
  const view = render(
    <TestWorkspace data={makeData("step-initial")}>
      <TooltipProvider><TestInboxDesk oneColumn /></TooltipProvider>
    </TestWorkspace>,
  );
  try {
    const content = view.container.querySelector<HTMLElement>("[data-reader-content]");
    const feed = view.container.querySelector<HTMLElement>("[data-report-feed]");
    expect(content).toBeTruthy();
    expect(feed?.textContent).toContain("step-initial");
    content!.scrollTop = 240;

    // Switch to Context: TaskActions stay in the coordinator slot while History is hidden.
    fireEvent.pointerDown(view.container.querySelector('[data-desk-slot="center.top"]')!);
    act(() => openInboxPage("T1", "context"));
    expect(slot.querySelectorAll("button").length).toBeGreaterThan(0);

    // Live activity and non-History tab switches do not repaint the hidden History feed.
    act(() => {
      view.rerender(
        <TestWorkspace data={makeData("step-while-hidden")}>
          <TooltipProvider><TestInboxDesk oneColumn /></TooltipProvider>
        </TestWorkspace>,
      );
    });
    fireEvent.pointerDown(view.container.querySelector('[data-desk-slot="center.top"]')!);
    act(() => openInboxFile("T1", "notes.md"));
    expect(feed?.textContent).toContain("step-initial");
    expect(feed?.textContent).not.toContain("step-while-hidden");

    // Returning to History keeps the same DOM node and scroll position, and catches up to the latest live note.
    fireEvent.click(view.container.querySelector('[data-inbox-tab="history"] [role="tab"]')!);
    const restoredContent = view.container.querySelector<HTMLElement>("[data-reader-content]");
    expect(restoredContent).toBe(content);
    expect(restoredContent!.scrollTop).toBe(240);
    expect(view.container.querySelector("[data-report-feed]")?.textContent).toContain("step-while-hidden");
  } finally {
    view.unmount();
    slot.remove();
    useTaskActionSlot.setState(useTaskActionSlot.getInitialState());
    useViewStore.setState(useViewStore.getInitialState());
    useInboxStore.setState(useInboxStore.getInitialState());
    queryClient.clear();
  }
});
