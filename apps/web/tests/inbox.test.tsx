import { turnResources } from "../src/data/turns";
import { createRef, Profiler, useState } from "react";
import { foldsOpen } from "../src/features/tree/section-fold";
import { InboxDesk, useDeskShape } from "@/features/inbox/CenterWorkspace";
import { moveDeskTab, useDeskPlacement, useDeskTabs } from "@/features/inbox/desk-tabs";
import { useUrlBootstrap } from "@/state/bootstrap";
import { deskLayout } from "@/features/inbox/desk-preferences";
import { InboxWorkbench } from "@/features/inbox/InboxWorkbench";
import { useConversation } from "@/features/coordinator/coordinator";
import { MIN_DOCK_VIEWPORT_WIDTH, readerWidth } from "@/state/screen-settings";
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
import { expect,test,vi } from "vitest";
import { i18n,startI18n } from "@alpacawork/i18n";
import { historyCursor } from "@alpacawork/contract";
import { HISTORY_WINDOW_MAX } from "@alpacawork/contract/control";
import type { CheckStatus,ChecklistSummary,TaskChecklistView,TaskHistoryDTO } from "@alpacawork/contract";
import { ApiError } from "@/data/client";
import { fileShelves } from "@/domain/task-files";
import { indexTasks,type TaskIndex } from "@/domain/tasks";
import { relatedListsOf } from "@/features/reader/related-lists";
import { ChatHeightEdge, restorableHeight, useChatHeightStyle } from "@/features/inbox/chat-height";
import { ColumnEdge } from "@/features/inbox/column-width";
import { useRightPeek } from "@/features/inbox/right-peek";
import { EMPTY_CHECKLIST } from "@/features/reader/turns/turn-checks";
import { filesBeyondRows,showsFilesEntry,stripButtonLabel,widgetsOf,type WidgetFacts } from "@/features/inbox/RightPanel";
import { deliverablesOf } from "@/features/inbox/side-shared";
import { titleTipPlace,TooltipProvider } from "@/features/inbox/ui/tooltip";
import { latestFirst } from "@/features/tree/waiting";
import { HomeTaskList } from "@/features/inbox/HomeTaskList";
import { ListPager } from "@/features/reader/ReaderHeader";
import { ListNavigationProvider } from "@/features/tree/list-navigation";
import { automation, listOf, run as automationRun, seedAutomations, version } from "./automation-fixture";
import { useFocusedRun } from "../src/features/automations/open";
import { Workbench } from "../src/features/shell/Workbench";
import { dto, historyFixture, homeFixture, narrowScreen, run, screenData, taskFixture, TestWorkspace, tree, userBall } from "./fixtures";

function TestInboxDesk({ placement = "strip" }: { placement?: "strip" | "pinned" }) {
  useDeskPlacement(placement === "pinned");
  useUrlBootstrap();
  return <InboxDesk placement={placement} {...useDeskShape("T1")} />;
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
    automationRuns: undefined,
    automationNames: new Map(),
    hasStats: false,
    ...overrides,
  };
}

test("widgetsOf derives checklist strip brief for all OK, some NG, none checked, and caps counts above 99", () => {
  const allOk = widgetsOf(baseFacts({ checklist: checklistView(["ok", "ok", "ok", "excluded"]) }));
  expect(allOk.find((w) => w.key === "checklist")?.brief).toEqual({ value: "3/3", tone: "done" });

  const someNg = widgetsOf(baseFacts({ checklist: checklistView(["ok", "ok", "ng"]) }));
  expect(someNg.find((w) => w.key === "checklist")?.brief).toEqual({ value: "2/3", tone: "ng", ng: 1 });

  const noneChecked = widgetsOf(baseFacts({ checklist: checklistView(["unchecked", "unchecked", "unchecked"]) }));
  expect(noneChecked.find((w) => w.key === "checklist")?.brief).toEqual({ value: "0/3" });

  // A started task with 0 checks still shows its checklist card (without "done" tone); unstarted tasks and projects omit it.
  const zeroWithTurns = widgetsOf(baseFacts({ checklist: EMPTY_CHECKLIST, hasTurns: true }));
  expect(zeroWithTurns.find((w) => w.key === "checklist")?.brief).toEqual({ value: "0/0" });
  expect(zeroWithTurns.find((w) => w.key === "checklist")?.gist?.tally).toEqual({ ok: "0/0", ng: 0 });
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
  expect(over.find((w) => w.key === "artifacts")?.brief).toEqual({ value: "99+" });
  expect(over.find((w) => w.key === "stats")?.brief).toBeUndefined();
});

test("the task tree's children figure is the server's count, and absent for a task without children", () => {
  const tasks = screenData(tree({ tasks: [dto({ id: "T1" }), dto({ id: "T2", parentId: "T1" }), dto({ id: "T3", parentId: "T1" })] })).tasks;
  const facts = (id: string, counts: TaskIndex["childCounts"]) => {
    const index = indexTasks(tasks, counts);
    const task = index.byId.get(id)!;
    return baseFacts({ task, index, lists: relatedListsOf(task, index) });
  };
  const count = (live: number, done: number) => ({ live, finished: done, below: live + done, states: { done } }) as NonNullable<TaskIndex["childCounts"]>[string];
  const t = ((key: string, opts?: Record<string, unknown>) => `${key} ${opts?.done ?? ""}/${opts?.n ?? ""}`.trim()) as Parameters<typeof stripButtonLabel>[1];

  // Two children in the list, but the server says one more is finished: the figure follows the server.
  const parent = widgetsOf(facts("T1", { T1: count(2, 1) })).find((w) => w.key === "family")!;
  expect(parent.progress).toEqual({ done: 1, total: 3 });
  expect(parent.brief).toEqual({ value: "1/3" });
  expect(stripButtonLabel(parent, t)).toContain("1/3");

  const allDone = widgetsOf(facts("T1", { T1: count(0, 2) })).find((w) => w.key === "family")!;
  expect(allDone.brief).toEqual({ value: "2/2", tone: "done" });

  // A child has a tree to show, and no figure of its own.
  const leaf = widgetsOf(facts("T2", { T1: count(2, 0) })).find((w) => w.key === "family")!;
  expect(leaf.progress).toBeUndefined();
  expect(leaf.brief).toBeUndefined();

  // A task alone has no tree card.
  expect(widgetsOf(baseFacts()).some((w) => w.key === "family")).toBe(false);
});

test("a folded card names what needs attention first, two at most, or its newest record quietly when nothing does", () => {
  const gistOf = (facts: Partial<WidgetFacts>, key: string) => widgetsOf(baseFacts(facts)).find((w) => w.key === key)!.gist!;
  const named = (gist: ReturnType<typeof gistOf>) => gist.lines.map((line) => `${line.item.key}${line.quiet ? " quiet" : ""}`);

  // Checks: how they divide, and the failed ones; with none failed the bar says it all.
  const checks = gistOf({ checklist: checklistView(["ok", "ng", "unchecked", "ng", "ng", "excluded"]) }, "checklist");
  expect(checks.tally).toEqual({ ok: "1/5", ng: 3 });
  expect(checks.bar).toEqual([{ tone: "ok", share: 1 }, { tone: "ng", share: 3 }, { tone: "unchecked", share: 1 }]);
  expect(named(checks)).toEqual(["c2", "c4"]);
  expect(gistOf({ checklist: checklistView(["ok", "unchecked"]) }, "checklist").lines).toEqual([]);

  // Deliverables: one with a failed verdict comes before a newer one; a dropped one's verdict asks for nothing.
  const deliverable = (id: string, updated_at: string, extra: Partial<NonNullable<WidgetFacts["deliverableEntities"]>[number]> = {}) => ({
    id, name: id, note: "", updated_at, latest: 1, change: null, thumbnail: null, for_item: null, dropped_at: null, drop_reason: null, labels: [], parts: [], ...extra,
  }) as NonNullable<WidgetFacts["deliverableEntities"]>[number];
  const sentBack = deliverable("D1", "2026-12-01T00:00:00Z", { verdict_summary: { ok: 0, ng: 2 } });
  const newest = deliverable("D2", "2026-12-03T00:00:00Z");
  const dropped = deliverable("D3", "2026-12-02T00:00:00Z", { verdict_summary: { ok: 0, ng: 1 }, dropped_at: "2026-12-02T01:00:00Z" });
  expect(named(gistOf({ deliverableEntities: [newest, sentBack, dropped] }, "artifacts"))).toEqual(["D1"]);
  expect(named(gistOf({ deliverableEntities: [newest, dropped] }, "artifacts"))).toEqual(["D2 quiet"]);

  // Automations: a failed run is named before the latest one, and each run is one mark, oldest first.
  const runs = [
    automationRun(1, { at: "2026-12-01T00:00:00Z" }),
    automationRun(2, { at: "2026-12-02T00:00:00Z", state: "failed" }),
    automationRun(3, { at: "2026-12-03T00:00:00Z" }),
  ];
  const failedOnce = gistOf({ automationRuns: runs }, "automations");
  expect(named(failedOnce)).toEqual(["A2:2"]);
  expect(failedOnce.marks?.map((mark) => mark.failed)).toEqual([false, true, false]);
  const calm = gistOf({ automationRuns: [runs[0]!] }, "automations");
  expect(named(calm)).toEqual(["A2:1 quiet"]);
  expect(calm.marks).toBeUndefined();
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

test("stripButtonLabel reads figures from brief and words from i18n", () => {
  const dict: Record<string, string> = {
    "inbox.widgets.card.checklist": "Checks",
    "inbox.widgets.card.artifacts": "Deliverables",
    "inbox.widgets.card.stats": "Stats",
    "inbox.right.ok": "PASS {{n}}",
    "inbox.right.ng": "FAIL {{n}}",
  };
  const t = ((key: string, opts?: Record<string, unknown>) =>
    (dict[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, k) => String(opts?.[k] ?? ""))) as Parameters<
    typeof stripButtonLabel
  >[1];

  const withNg = widgetsOf(baseFacts({ checklist: checklistView(["ok", "ok", "ng"]) }));
  expect(stripButtonLabel(withNg.find((w) => w.key === "checklist")!, t)).toBe("Checks PASS 2/3 · FAIL 1");

  const allOk = widgetsOf(baseFacts({ checklist: checklistView(["ok", "ok", "ok"]) }));
  expect(stripButtonLabel(allOk.find((w) => w.key === "checklist")!, t)).toBe("Checks PASS 3/3");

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
  expect(stripButtonLabel(over.find((w) => w.key === "artifacts")!, t)).toBe("Deliverables 99+");
  expect(stripButtonLabel(over.find((w) => w.key === "stats")!, t)).toBe("Stats");
});

test("a column border that cannot move keeps no width; one that moves keeps the width that was drawn", async () => {
  startI18n();
  await i18n.changeLanguage("ja");
  localStorage.clear();
  const { container } = render(<main><div data-list><ColumnEdge column="left" /></div></main>);
  const main = container.querySelector("main")!;
  const edge = container.querySelector('[data-inbox-col-edge="left"]')!;
  // The grid's part (jsdom lays nothing out): the list is drawn at the width asked for, up to what the middle leaves.
  let most = 276;
  container.querySelector<HTMLElement>("[data-list]")!.getBoundingClientRect = () => {
    const asked = parseFloat(main.style.getPropertyValue("--inbox-left-w"));
    return new DOMRect(0, 0, Math.min(most, Number.isNaN(asked) ? 276 : asked), 0);
  };
  const kept = () => JSON.parse(localStorage.getItem("alpacawork.inbox.leftWidth") ?? "null");

  fireEvent.keyDown(edge, { key: "ArrowRight" });
  expect(kept()).toBeNull();
  expect(main.style.getPropertyValue("--inbox-left-w")).toBe("");

  most = 285;
  fireEvent.keyDown(edge, { key: "ArrowRight" });
  expect(kept()).toBe(285);
  expect(main.style.getPropertyValue("--inbox-left-w")).toBe("285px");
});

test("restoring a maximized conversation skips heights that would still fill the shorter window", () => {
  const room = { least: 120, tallest: 600 };
  expect(restorableHeight(500, room)).toBe(500);
  expect(restorableHeight(500, { ...room, tallest: 520 })).toBeNull();
  expect(restorableHeight(100, { least: 120, tallest: 125 })).toBeNull();
  expect(restorableHeight(null, room)).toBeNull();
});

test("double-clicking the conversation height edge returns it to the first height", () => {
  startI18n();
  const column = createRef<HTMLDivElement>(), stage = createRef<HTMLDivElement>();
  const key = "alpacawork.inbox.chatHeight";
  const variable = "--inbox-chat-h";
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

test("what waits for the person is one list, latest first, whichever kind each row is", () => {
  const stopped = [{ id: "T4", at: 40 }, { id: "T1", at: 10 }];
  const toJudge = [{ id: "T3", at: 30 }, { id: "T2", at: 10 }];
  expect(latestFirst([stopped, toJudge], (row) => row.at).map((row) => row.id)).toEqual(["T4", "T3", "T1", "T2"]);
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

test("the next title's tip shows at once after the pointer moved on, and waits after a press closed the last one", () => {
  vi.useFakeTimers();
  const view = render(
    <TooltipProvider>
      <button type="button" title="First">a</button>
      <button type="button" title="Second">b</button>
    </TooltipProvider>,
  );
  try {
    const [first, second] = view.getAllByRole("button");
    const shown = () => document.querySelector("[data-inbox-title-tip]")?.textContent ?? null;

    fireEvent.pointerOver(first!, { pointerType: "mouse" });
    act(() => { vi.advanceTimersByTime(600); });
    fireEvent.pointerDown(first!);
    expect(shown()).toBeNull();
    // The page can move under a still pointer after the press: what comes under it waits like any other.
    fireEvent.pointerOver(second!, { pointerType: "mouse" });
    expect(shown()).toBeNull();
    act(() => { vi.advanceTimersByTime(600); });
    expect(shown()).toBe("Second");

    fireEvent.pointerOver(first!, { pointerType: "mouse" });
    expect(shown()).toBe("First");
  } finally {
    view.unmount();
    vi.useRealTimers();
  }
});

test("a title's tip stays inside the window: over the thing when there is no room under it", () => {
  const corner = { left: 1400, top: 870, bottom: 890, width: 30 };
  expect(titleTipPlace(corner, 100, 26, { width: 1440, height: 900 })).toEqual({ left: 1334, top: 838 });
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
  const previous = view.getByRole("button", { name: "Previous" }) as HTMLButtonElement;
  const heading = view.getByText(i18n.t("tree:home.running"));
  expect(previous.disabled).toBe(true);
  fireEvent.click(heading);
  expect(previous.disabled).toBe(false);
  fireEvent.click(heading);
  expect(previous.disabled).toBe(true);
  view.unmount();
});

test("opening a patch or a gallery in History leaves the reader in control", () => {
  startI18n();
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  seedAutomations(data, listOf([]));
  useViewStore.getState().openTask("T1", { reader: true });
  function HistoryDesk() {
    return <InboxDesk placement="strip" {...useDeskShape("T1")} />;
  }
  const view = render(<TestWorkspace data={data}><TooltipProvider><HistoryDesk /></TooltipProvider></TestWorkspace>);
  try {
    act(() => useViewStore.getState().setView("T1/change.patch"));
    expect.soft(view.container.querySelector("[data-diff-viewer]")).toBeTruthy();
    act(() => useViewStore.getState().setView(null));
    act(() => useViewStore.getState().setImage("T1/picture.png"));
    expect(useViewStore.getState().image).toBe("T1/picture.png");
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
    act(() => moveDeskTab("T1", "file:notes.md", { column: "right", split: "bottom" }));
    const overview = view.container.querySelector('[data-desk-tab="overview"] [role="tab"]')!;
    fireEvent.click(overview);
    expect(useViewStore.getState().view).toBe("T1/notes.md");
    const jump = view.container.querySelector<HTMLButtonElement>("[data-widget-right] button[data-turn-index-row]");
    expect(jump).not.toBeNull();
    expect(jump?.textContent).toContain("The notes are ready");
    expect(jump?.querySelector('[data-turn-tag="1"]')).not.toBeNull();
    fireEvent.click(jump!);
    expect(jump?.hasAttribute("data-turn-focused")).toBe(true);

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
    fireEvent.click(overview);
    expect(overview.getAttribute("aria-selected")).toBe("true");
    expect(useViewStore.getState().view).toBe("T1/notes.md");
    fireEvent.pointerDown(noteRow);
    fireEvent.click(noteRow);
    const noteTab = view.container.querySelector('[data-desk-tab="file:notes.md"] [role="tab"]');
    expect(noteTab?.getAttribute("aria-selected")).toBe("true");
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
          <InboxWorkbench ready regionReady progress={null} dialogs={null} guide={null} />
        </TooltipProvider>
      </ListNavigationProvider>
    </TestWorkspace>,
  );
}

test("automations face overlays the window when stage width is below MIN_DOCK_VIEWPORT_WIDTH and splits when wide enough", async () => {
  startI18n();
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  seedAutomations(data, listOf([automation({ id: "A2", name: "Morning" })]));
  useViewStore.setState({ navigationReady: true });
  pickInboxTarget("automations");
  const view = renderDesktop(data);
  try {
    expect(view.container.querySelector("[data-inbox-left] [data-inbox-task-list]")).toBeTruthy();
    await waitFor(() => expect(view.container.querySelector("[data-inbox-face-pane] [data-automations]")).toBeTruthy());
    expect(view.container.querySelector("[data-inbox-face-window]")).toBeNull();

    act(() => useViewStore.getState().openAutomation("A2"));
    expect(view.container.querySelector('[data-inbox-face-stage="overlay"]')).toBeTruthy();
    await waitFor(() => expect(view.container.querySelector('[data-inbox-face-window] [data-automation-window="A2"]')).toBeTruthy());
    expect(view.container.querySelector("[data-inbox-face-pane]")?.hasAttribute("inert")).toBe(true);
  } finally {
    view.unmount();
    useViewStore.setState(useViewStore.getInitialState());
    useInboxStore.setState(useInboxStore.getInitialState());
    useConversation.setState(useConversation.getInitialState());
    queryClient.clear();
  }

  const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const width = this.hasAttribute("data-inbox-face-stage") ? 1200 : 0;
    return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: 600, width, height: 600, toJSON: () => ({}) } as DOMRect;
  });
  readerWidth.set(600);
  useViewStore.setState({ navigationReady: true });
  pickInboxTarget("automations");
  const wide = renderDesktop(data);
  try {
    act(() => useViewStore.getState().openAutomation("A2"));
    const stage = wide.container.querySelector<HTMLElement>('[data-inbox-face-stage="split"]');
    expect(stage).toBeTruthy();
    expect(stage?.style.getPropertyValue("--face-window-w")).toBe("600px");
    await waitFor(() => expect(wide.container.querySelector('[data-inbox-face-window] [data-automation-window="A2"]')).toBeTruthy());
    expect(wide.container.querySelector("[data-inbox-face-pane]")?.hasAttribute("inert")).toBe(false);

    const edge = wide.container.querySelector<HTMLElement>("[data-face-window-edge]");
    expect(edge).toBeTruthy();
    fireEvent.doubleClick(edge!);
    expect(readerWidth.get()).toBeNull();
    expect(stage?.style.getPropertyValue("--face-window-w")).toBe("");
  } finally {
    rectSpy.mockRestore();
    readerWidth.remove();
    wide.unmount();
    useViewStore.setState(useViewStore.getInitialState());
    useInboxStore.setState(useInboxStore.getInitialState());
    useConversation.setState(useConversation.getInitialState());
    queryClient.clear();
  }
});

test("analysis windows follow the face stage canFitDock rule without covering the left column", async () => {
  startI18n();
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  useViewStore.setState({ navigationReady: true });
  pickInboxTarget("analysis");
  const view = renderDesktop(data);
  try {
    expect(view.container.querySelector("[data-inbox-face-window]")).toBeNull();
    const base = useViewStore.getState().analysis!;
    act(() => useViewStore.getState().showAnalysis({ ...base, list: { set: "passed", value: null, group: null, member: null } }));
    expect(view.container.querySelector('[data-inbox-face-stage="overlay"]')).toBeTruthy();
    await waitFor(() => expect(view.container.querySelector('[data-inbox-face-window] [data-analysis-panel="embedded"]')).toBeTruthy());
    expect(view.container.querySelector("[data-inbox-left]")).toBeTruthy();
    expect(view.container.querySelector("[data-inbox-face-pane]")?.hasAttribute("inert")).toBe(true);

    // Opening a task from the list shares the same face window while hiding the layer underneath.
    act(() => useViewStore.getState().openTask("T1", { reader: true }));
    expect(view.container.querySelector('[data-inbox-face-window] [data-reader-mode="embedded"]')).toBeTruthy();
    expect(view.container.querySelector('[data-inbox-face-window] [data-analysis-panel="embedded"]')?.parentElement?.className).toContain("hidden");

    // Closing the task restores the analysis list in the same window slot.
    act(() => useViewStore.getState().closeReader());
    expect(view.container.querySelector('[data-inbox-face-window] [data-analysis-panel="embedded"]')?.parentElement?.className).toContain("contents");

    // Share card uses the same face window rule.
    act(() => useViewStore.getState().showAnalysis({ ...base, list: null, card: { length: "7d", end: null } }));
    expect(view.container.querySelector('[data-inbox-face-stage="overlay"]')).toBeTruthy();
    await waitFor(() => expect(view.container.querySelector('[data-inbox-face-window] [data-analysis-panel="embedded"]')).toBeTruthy());
  } finally {
    view.unmount();
    useViewStore.setState(useViewStore.getInitialState());
    useInboxStore.setState(useInboxStore.getInitialState());
    useConversation.setState(useConversation.getInitialState());
    queryClient.clear();
  }

  const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const width = this.hasAttribute("data-inbox-face-stage") ? MIN_DOCK_VIEWPORT_WIDTH : 0;
    return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: 600, width, height: 600, toJSON: () => ({}) } as DOMRect;
  });
  useViewStore.setState({ navigationReady: true });
  pickInboxTarget("analysis");
  const wide = renderDesktop(data);
  try {
    const base = useViewStore.getState().analysis!;
    act(() => useViewStore.getState().showAnalysis({ ...base, list: { set: "passed", value: null, group: null, member: null } }));
    expect(wide.container.querySelector('[data-inbox-face-stage="split"]')).toBeTruthy();
    await waitFor(() => expect(wide.container.querySelector('[data-inbox-face-window] [data-analysis-panel="embedded"]')).toBeTruthy());
    expect(wide.container.querySelector("[data-inbox-face-pane]")?.hasAttribute("inert")).toBe(false);
  } finally {
    rectSpy.mockRestore();
    wide.unmount();
    useViewStore.setState(useViewStore.getInitialState());
    useInboxStore.setState(useInboxStore.getInitialState());
    useConversation.setState(useConversation.getInitialState());
    queryClient.clear();
  }
});

test("a task opened over another face reaches its automation runs from Overview and shows no strip above History", async () => {
  startI18n();
  await i18n.changeLanguage("en");
  const base = version();
  const taskEvent = { ...base, facts: { ...base.facts, when: { event: "task.message" as const, where: {}, textKey: "trigger.message", filter: null } } };
  const data = screenData(tree({ tasks: [dto({ id: "T1", title: "Task with automation runs" })] }));
  seedAutomations(data, listOf([automation({ id: "A1", name: "Rule checker", latest: taskEvent, live: taskEvent })]));
  queryClient.setQueryData(["automation-task-runs", data.info.root, "T1", data.info.automationsVersion],
    [automationRun(7, { automationId: "A1", state: "failed", summary: null, reasonKind: "program_failed", reasonText: "Synthetic failure" })]);
  useViewStore.setState({ navigationReady: true });
  pickInboxTarget("automations");
  const view = renderDesktop(data);
  try {
    act(() => useViewStore.getState().openTask("T1", { reader: true }));
    await waitFor(() => expect(view.container.querySelector("[data-inbox-face-window] [data-report-feed]")).toBeTruthy());
    expect(view.container.querySelector("[data-task-automation-runs]")).toBeNull();
    expect(view.container.querySelector("[data-task-automation-run]")).toBeNull();

    fireEvent.click(view.container.querySelector("[data-inbox-face-window] [data-reader-entry='overview']")!);
    const widget = await waitFor(() => {
      const found = view.container.querySelector("[data-reader-overview] [data-inbox-widget='automations']");
      expect(found?.textContent).toContain("Rule checker");
      expect(found?.textContent).toContain("Failed");
      return found!;
    });
    expect(useViewStore.getState().reader.pane).toBe("task");
    expect(useViewStore.getState().reader.summary).toBe(true);
    fireEvent.click(widget.querySelector("[data-inbox-scan-row]")!);
    expect(useViewStore.getState().automation).toEqual({ id: "A1", pane: "log" });
    expect(useFocusedRun.getState()).toEqual({ id: "A1", number: 7 });
  } finally {
    view.unmount();
    useFocusedRun.setState(null);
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
      const found = pc.container.querySelector<HTMLElement>("[data-inbox-face-window] [data-reader-entry='overview']");
      expect(found).toBeTruthy();
      return found!;
    });
    fireEvent.click(overview);
    await waitFor(() => expect(pc.container.querySelector("[data-reader-overview] [data-inbox-widget='context']")).toBeTruthy());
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
        expect(details.querySelector("[data-phone-switch]")?.getAttribute("aria-current")).toBe("page");
        await waitFor(() => expect(details.querySelector("[data-widget-right] [data-inbox-widget='context']")).toBeTruthy());
      } finally { mobile.unmount(); }
    } finally { phone.restore(); }
  } finally {
    desktop.restore();
    useViewStore.setState(useViewStore.getInitialState());
    useInboxStore.setState(useInboxStore.getInitialState());
    useConversation.setState(useConversation.getInitialState());
    queryClient.clear();
  }
});

test("the Overview tab offers no History-only latest or window-refusal actions, and History restores both", async () => {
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
  history.replaceState(null, "", "/?face=automations&task=T1&summary=1&agent=1");
  const moveHistoryTo = vi.spyOn(useInboxStore.getState(), "moveHistoryTo").mockImplementation(() => {});
  const view = render(<TestWorkspace data={data}><Workbench /></TestWorkspace>);
  try {
    await waitFor(() => expect(view.container.querySelector("[data-reader-overview]")).toBeTruthy());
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
    expect(jumpButtons()).toHaveLength(0);
    expect(view.container.querySelector("[data-read-failure]")).toBeNull();

    fireEvent.click(view.container.querySelector("[data-reader-entry='task']")!);
    await waitFor(() => expect(view.container.querySelector("[data-reader-overview]")).toBeNull());
    await waitFor(() => expect(jumpButtons()).toHaveLength(1));
    fireEvent.click(jumpButtons()[0]!);
    expect(moveHistoryTo).toHaveBeenLastCalledWith("T1", { kind: "latest" });

    fireEvent.click(view.container.querySelector("[data-reader-entry='overview']")!);
    await waitFor(() => expect(view.container.querySelector("[data-reader-overview]")).toBeTruthy());
    expect(jumpButtons()).toHaveLength(0);
    const refusal = new ApiError("History window is too large", "conflict", "reread", undefined, [], { kind: "history_window_too_large", limit: HISTORY_WINDOW_MAX });
    act(() => { queryClient.getQueryCache().find({ queryKey: key })?.setState({ status: "error", error: refusal, fetchStatus: "idle" }); });
    expect(view.container.querySelector("[data-read-failure]")).toBeNull();

    fireEvent.click(view.container.querySelector("[data-reader-entry='task']")!);
    await waitFor(() => expect(view.container.querySelector("[data-read-failure]")).toBeTruthy());
    expect(jumpButtons()).toHaveLength(1);
    fireEvent.click(jumpButtons()[0]!);
    expect(moveHistoryTo).toHaveBeenLastCalledWith("T1", { kind: "latest" });

    fireEvent.click(view.container.querySelector("[data-reader-entry='overview']")!);
    await waitFor(() => expect(view.container.querySelector("[data-reader-overview]")).toBeTruthy());
    expect(view.container.querySelector("[data-read-failure]")).toBeNull();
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
  seedAutomations(data, listOf([automation({ id: "A2", name: "Morning" })]));
  useViewStore.setState({ navigationReady: true });
  pickInboxTarget("automations");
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

test("clicking a left task from automations with a filter word clears the query instead of filtering tasks", () => {
  startI18n();
  const data = screenData(tree({
    tasks: [taskFixture({ id: "T1", title: "Review work", ball: userBall("review", "turn", new Date().toISOString()) })],
    home: homeFixture([{ taskId: "T1", section: "review" }]),
  }));
  seedAutomations(data, listOf([automation({ id: "A2", name: "Morning" })]));
  useViewStore.setState({ navigationReady: true });
  pickInboxTarget("automations");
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
  pickInboxTarget("automations");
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
    act(() => { vi.advanceTimersByTime(200); });
    expect(useViewStore.getState().automations).not.toBeNull();
    expect(useViewStore.getState().query).toBe("Morning");
    expect(view.container.querySelector("[data-inbox-search]")).toBeNull();

    const openTaskSearch = view.container.querySelector<HTMLButtonElement>('[data-inbox-left-head] [data-inbox-icon-button]');
    expect(openTaskSearch).toBeTruthy();
    fireEvent.click(openTaskSearch!);
    const taskSearch = view.container.querySelector<HTMLInputElement>('[data-inbox-search] [data-search-input][data-search-scope="tasks"]');
    expect(taskSearch).toBeTruthy();
    expect(taskSearch!.value).toBe("");
    expect(view.container.querySelector("[data-inbox-search]")?.textContent).not.toContain("⌘ K");

    fireEvent.change(taskSearch!, { target: { value: "Alpha" } });
    act(() => { vi.advanceTimersByTime(200); });
    expect(useViewStore.getState().automations).toBeNull();
    expect(useViewStore.getState().query).toBe("Alpha");
    expect(view.container.querySelector("[data-inbox-search]")?.textContent).toContain("⌘ K");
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

test("fitting the pinned column ends a temporary opening before the window narrows again", () => {
  function Panel({ pinned }: { pinned: boolean }) {
    const panel = useRightPeek(pinned);
    return <div ref={panel.rootRef}>
      <button onClick={event => panel.openSection("stats", event)} aria-expanded={panel.mode !== "closed"} />
    </div>;
  }
  const view = render(<Panel pinned={false} />);
  const button = view.getByRole("button");
  fireEvent.click(button, { detail: 0 });
  expect(button.getAttribute("aria-expanded")).toBe("true");
  view.rerender(<Panel pinned />);
  view.rerender(<Panel pinned={false} />);
  expect(button.getAttribute("aria-expanded")).toBe("false");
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
  useTaskActionSlot.setState({ element: slot, page: document });
  startDeskAtTask();
  const view = render(
    <TestWorkspace data={makeData("step-initial")}>
      <TooltipProvider><TestInboxDesk /></TooltipProvider>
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
          <TooltipProvider><TestInboxDesk /></TooltipProvider>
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
