import { Profiler } from "react";
import { afterEach,beforeAll,beforeEach,expect,onTestFinished,test,vi } from "vitest";
import { act,cleanup,fireEvent,render,within } from "@testing-library/react";
import { i18n,startI18n } from "@alpacawork/i18n";
import { resolveAgentSetting } from "@alpacawork/contract/agent-settings";
import { queryClient } from "../src/data/query-client";
import { resources } from "../src/data/resources";
import { messageTasks, withHandedOver } from "../src/domain/handed-over";
import { intentKey, useWriteIntentStore } from "../src/data/write-intent";
import { rememberSent, useSentHere } from "../src/features/coordinator/sent-here";
import { LastWordsPill } from "../src/features/coordinator/LastWords";
import { readWords } from "./read-words";
import { stillScreen } from "./still-screen";
import { ShownConversationProvider } from "../src/features/coordinator/shown";
import { HomeTaskList } from "../src/features/inbox/HomeTaskList";
import { LeftColumn } from "../src/features/inbox/LeftColumn";
import { Reader } from "../src/features/reader/Reader";
import { announceArrival, clearArrival } from "../src/state/chat-arrival";
import { useDialogStore } from "../src/state/dialog-store";
import { useViewStore } from "../src/state/view-store";
import { TestWorkspace,at,dto,homeFixture,logEntry,narrowScreen,project,run,screenData,taskFixture,tree,userBall } from "./fixtures";
import { problemResponse } from "./problem";
import { SERVED, setConversationState } from "./conversation-fixture";

/**
 * The home list is the server's (index-feed's homeRows): its sections, its rows in their order, each row's summary, the
 * counts, and which project a row is in. The screen draws them as sent and derives none of them.
 */
beforeAll(() => startI18n());
beforeEach(() => useViewStore.setState(useViewStore.getInitialState()));
afterEach(() => { cleanup(); queryClient.clear(); localStorage.clear(); vi.restoreAllMocks(); });

const rowsIn = (container: HTMLElement, section: string) =>
  [...container.querySelectorAll<HTMLElement>(`[data-row-section="${section}"]`)].map((row) => row.dataset.row);
const heading = (container: HTMLElement, section: string) => container.querySelector(`[data-section="${section}"]`)?.textContent?.trim();
/** The conversation with at most one message, sent at `at` and at work or ended. */
const converse = (at?: string, status: "running" | "succeeded" = "running", ask = "Please") => setConversationState({ root: "/fixture", conversation: { ...SERVED, id: "chat", busy: false, nextLaunch: { agent: "claude", values: {} },
  turns: at ? [{ id: "m1", at, ask, attachments: [], status, waiting: false, seen: true, answer: null, answeredAt: null, error: null,
    result: null }] : [] } });
/** jsdom draws nothing, so nothing is in sight: a sent message's dot waits and gives up. */
const nothingInSight = () => {
  document.elementFromPoint = () => null;
  onTestFinished(() => { delete (document as Partial<Document>).elementFromPoint; setConversationState({ conversation: null }); });
};

test("Archived lists an archived project, which is no project of the workspace any more, and it can be restored", () => {
  const data = screenData(tree({ tasks: [dto({ id: "T1" }), dto({ id: "T2", title: "Old task", lifecycle: "archived" }),
    dto({ id: "P2", kind: "project", title: "Old project", lifecycle: "archived" })] }));
  const { container } = render(<TestWorkspace data={data}><HomeTaskList mode="other" widthTier="wide" /></TestWorkspace>);
  const section = container.querySelector<HTMLElement>("[data-shelved]")!;
  fireEvent.click(within(section).getByRole("button", { name: /^Archived/ }));
  const [task, project] = [...section.querySelectorAll("li")];
  expect(task!.textContent).toContain("Old task");
  expect(project!.textContent).toContain("Old project");
  // A project is told from a task by its mark.
  expect(within(task!).queryByRole("img", { name: "Project" })).toBeNull();
  expect(within(project!).getByRole("img", { name: "Project" })).toBeTruthy();
  expect(within(project!).getByRole<HTMLButtonElement>("button", { name: "Restore" }).disabled).toBe(false);
});

test("each row is in the section the server lists it in, in its order, with the server's counts; a Task it does not list has no row", () => {
  // T1 works but waits on the user (its automatic requests stopped at their limit); T2 waits for a review that is not
  // the user's; T3 is in the index and listed nowhere; Not started is listed T5 before T4.
  const data = screenData(tree({ tasks: [
    taskFixture({ id: "T1", state: "doing", userRequested: true, ball: userBall("limit", "K1", at, { count: 2 }) }),
    taskFixture({ id: "T2", state: "waiting", userRequested: true, ball: { holder: "parent", reason: "question" } }),
    dto({ id: "T3", state: "doing" }), dto({ id: "T4", state: "todo", userRequested: true }), dto({ id: "T5", state: "todo", userRequested: true }),
  ], home: homeFixture([{ taskId: "T1", section: "review" }, { taskId: "T2", section: "doing" },
    { taskId: "T5", section: "todo" }, { taskId: "T4", section: "todo" }]) }));
  // The counts are the server's as well: the heading says them, whatever rows are drawn.
  data.info = { ...data.info, counts: { ...data.info.counts, home: { ...data.info.counts.home, root: { doing: 1, error: 0, review: 4, awaited: 0, held: 0, todo: 2 } } } };
  const { container } = render(<TestWorkspace data={data}><HomeTaskList mode="inbox" widthTier="wide" /></TestWorkspace>);
  expect(rowsIn(container, "review")).toEqual(["T1"]);
  expect(rowsIn(container, "doing")).toEqual(["T2"]);

  expect(container.querySelector('[data-row="T3"]')).toBeNull();
  expect(container.querySelector('[data-inbox-mode-bar] [data-seg="inbox"]')?.textContent).toBe("Awaiting review4");
  cleanup();
  const other = render(<TestWorkspace data={data}><HomeTaskList mode="other" widthTier="wide" /></TestWorkspace>).container;
  expect(rowsIn(other, "todo")).toEqual(["T5", "T4"]);
  expect(heading(other, "todo")).toBe("Not started2");
});

test("a row's summary is the server's: its children finished of all", () => {
  const data = screenData(tree({ tasks: [dto({ id: "T1", state: "doing", userRequested: true })],
    home: homeFixture([{ taskId: "T1", section: "doing", summary: { done: 1, total: 3 } }]) }));
  const { container } = render(<TestWorkspace data={data}><HomeTaskList mode="inbox" widthTier="wide" /></TestWorkspace>);
  expect(container.querySelector('[data-row="T1"] [data-row-progress]')?.textContent).toBe(i18n.t("people:line.children", { done: 1, total: 3 }));
});

test("the folded heading announces only a new screen coordinator task and follows it into work", () => {
  stillScreen();
  vi.useFakeTimers();
  const style = document.documentElement.style;
  style.setProperty("--motion-notice", "5000ms");
  style.setProperty("--motion-base", "200ms");
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, this.matches("[data-coordinator-pill] *") ? 500 : 100, 300, 20);
  });
  onTestFinished(() => {
    vi.useRealTimers();
    for (const key of ["notice", "base"]) style.removeProperty(`--motion-${key}`);
  });
  const at = new Date().toISOString();
  const chat = logEntry({ at, actor: { kind: "main", provider: "screen", conversationId: "chat", message: "m1" } });
  nothingInSight();
  converse();
  const tasks = [dto({ id: "T1", title: "Existing" })];
  const list = (running = false) => {
    const data = screenData(tree({ tasks: [...tasks], home: homeFixture(tasks.map(task => ({ taskId: task.id, section: "doing" }))),
      ...(running && { runs: [run("R1", { taskId: "T3", state: "running", endedAt: null })], runningRuns: { T3: 1 } }) }));
    return <TestWorkspace data={data}><HomeTaskList mode="inbox" widthTier="wide" />
      <ShownConversationProvider><LastWordsPill style={{}} /></ShownConversationProvider>
    </TestWorkspace>;
  };
  const { container, rerender } = render(list());
  fireEvent.click(container.querySelector("[data-inbox-doing-toggle]")!);
  expect(heading(container, "doing")).not.toContain("Existing");
  tasks.push(dto({ id: "T2", title: "Manual", log: [logEntry({ at })] }));
  rerender(list());
  expect(heading(container, "doing")).not.toContain("Manual");
  const title = "Fix overlapping tax and invoice details";
  act(() => converse(at));
  tasks.push(dto({ id: "T3", title, log: [chat] }));
  rerender(list());
  const pill = () => container.querySelector("[data-coordinator-pill]")!;
  const subject = pill().querySelector("bdi")!;
  expect(subject.textContent).toBe(title);
  expect(subject.classList.contains("truncate")).toBe(true);
  expect(readWords(pill())).toContain(i18n.t("tree:home.created", { title }));
  expect(readWords(pill())).toContain("T3");
  expect(heading(container, "doing")).toContain(i18n.t("tree:status.requesting"));
  // The conversation's notice passes; the heading keeps the title until the work has started.
  act(() => vi.advanceTimersByTime(5300));
  expect(readWords(pill())).not.toContain(title);
  expect(heading(container, "doing")).toContain(title);
  rerender(list(true));
  expect(heading(container, "doing")).toContain(title);
  expect(readWords(pill())).toContain(i18n.t("tree:home.started", { title }));
  act(() => vi.advanceTimersByTime(5300));
  expect(heading(container, "doing")).not.toContain(title);
  expect(readWords(pill())).not.toContain(title);
});

test("a start is told once the task stands in progress, not while its row is still where it is leaving from", () => {
  stillScreen();
  nothingInSight();
  converse();
  const list = (section: "todo" | "doing", running = false) => <TestWorkspace data={screenData(tree({ tasks: [dto({ id: "T1", title: "Margins" })],
    home: homeFixture([{ taskId: "T1", section }]), ...(running && { runs: [run("R1", { taskId: "T1", state: "running", endedAt: null })], runningRuns: { T1: 1 } }) }))}>
    <HomeTaskList mode="inbox" widthTier="wide" />
    <ShownConversationProvider><LastWordsPill style={{}} /></ShownConversationProvider>
  </TestWorkspace>;
  const { container, rerender } = render(list("todo"));
  const pill = () => container.querySelector("[data-coordinator-pill]")?.textContent;
  act(() => converse(new Date().toISOString(), "running", "Start T1"));
  rerender(list("todo", true));
  expect(pill()).not.toContain(i18n.t("tree:home.started", { title: "Margins" }));
  rerender(list("doing", true));
  expect(pill()).toContain(i18n.t("tree:home.started", { title: "Margins" }));
});

test("a task whose agent was at work is lit once as it comes to wait; one already waiting, or back without starting, is not", () => {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  nothingInSight();
  // Each task's row has a height of its own, in either section, so its words arrive with no way to run.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return new DOMRect(0, 100 * Number(this.getAttribute("data-row")?.slice(1) ?? 0), 300, 20);
  });
  const animate = Element.prototype.animate;
  onTestFinished(() => { Element.prototype.animate = animate; });
  Element.prototype.animate = vi.fn(() => ({ cancel() {}, finished: new Promise(() => {}) })) as unknown as Element["animate"];
  const tasks = [dto({ id: "T1" }), dto({ id: "T2" }), dto({ id: "T3" })];
  const list = (sections: ("doing" | "review")[], running: boolean) => <TestWorkspace data={screenData(tree({ tasks: [...tasks],
    home: homeFixture(tasks.map((task, i) => ({ taskId: task.id, section: sections[i]! }))),
    ...(running && { runs: [run("R2", { taskId: "T2", state: "running", endedAt: null })], runningRuns: { T2: 1 } }) }))}>
    <HomeTaskList mode="inbox" widthTier="wide" />
  </TestWorkspace>;
  const { container, rerender } = render(list(["review", "doing", "doing"], true));
  document.elementFromPoint = (_, y) => container.querySelector(`[data-inbox-view] [data-row="T${Math.floor(y / 100)}"]`);
  /** The rows lit since the last look. */
  const lit = () => [...container.querySelectorAll("[data-signal-ring]")].map(ring => {
    const row = ring.parentElement?.dataset.row;
    ring.remove();
    return row;
  });
  const arrive = () => act(() => { vi.advanceTimersByTime(100); });
  rerender(list(["review", "review", "review"], false));
  arrive();
  expect(lit()).toEqual(["T2"]);
  rerender(list(["review", "review", "review"], false));
  arrive();
  expect(lit()).toEqual([]);
});

test("a row goes lit when the completion sent here took it, not when it goes after that was taken back", () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const animate = Element.prototype.animate;
  onTestFinished(() => { Element.prototype.animate = animate; useWriteIntentStore.setState({ entries: {} }); useSentHere.setState({ sends: [] }); });
  Element.prototype.animate = vi.fn(() => ({ cancel() {}, finished: new Promise(() => {}) })) as unknown as Element["animate"];
  const list = (...ids: string[]) => <TestWorkspace data={screenData(tree({ tasks: ids.map(id => dto({ id })),
    home: homeFixture(ids.map(id => ({ taskId: id, section: "review" }))) }))}><HomeTaskList mode="inbox" widthTier="wide" /></TestWorkspace>;
  const { container, rerender } = render(list("T1", "T2", "T3"));
  const completion = (id: string, status: "cancelled" | "confirmed") => act(() => {
    const key = intentKey("/fixture", "task/report", id);
    rememberSent(`op-${id}`, [id], key);
    useWriteIntentStore.setState(state => ({ entries: { ...state.entries, [key]: { status, operationId: `op-${id}`, transport: "receipt", payload: {},
      reader: { taskId: id, title: id, turn: "", phase: "", answer: "done", recovery: "done" }, attempt: "a", at: "" } } }));
  });
  const lit = () => [...container.querySelectorAll("[data-signal-ring]")].map(ring => ring.parentElement?.dataset.row);
  completion("T1", "cancelled");
  now = 2000;
  rerender(list("T2", "T3"));
  expect(lit()).toEqual([]);
  completion("T2", "confirmed");
  now = 4000;
  rerender(list("T3"));
  expect(lit()).toEqual(["T2"]);
});

test("a new chat task is asked for while its message is at work, then says the same queue or warning in the heading and its row", () => {
  const sent = new Date().toISOString();
  const chat = logEntry({ at: sent, actor: { kind: "main", provider: "screen", conversationId: "chat", message: "m1" } });
  nothingInSight();
  converse();
  const list = (status?: "queued" | "unclear" | null) => {
    const tasks = [dto({ id: "T1", state: "doing" })];
    if (status !== undefined) tasks.push(dto({ id: "T2", state: "doing", log: [chat] }));
    const data = screenData(tree({ tasks, home: homeFixture(tasks.map(task => ({ taskId: task.id, section: "doing" }))) }));
    if (status !== undefined) data.tasks.find(task => task.id === "T2")!.rowFacts.status = status && { kind: status };
    return <TestWorkspace data={data}><HomeTaskList mode="inbox" widthTier="wide" /></TestWorkspace>;
  };
  const { container, rerender } = render(list());
  const said = () => container.querySelector('[data-row="T2"] [data-row-status]')?.textContent;
  act(() => converse(sent));
  rerender(list("queued"));
  expect(said()).toBe(i18n.t("tree:status.requesting"));
  act(() => converse(sent, "succeeded"));
  for (const status of ["queued", null, "unclear"] as const) {
    rerender(list(status));
    const word = said();
    expect(word).toBe(i18n.t(status === "unclear" ? "tree:status.unclear" : "tree:status.queued"));
    const toggle = container.querySelector("[data-inbox-doing-toggle]")!;
    expect(heading(container, "doing")).not.toContain(word);
    fireEvent.click(toggle);
    expect(heading(container, "doing")).toContain(word);
    fireEvent.click(toggle);
  }
});

test("what a message hands over stands first in progress until the coordinator ends, and leaves again if it has moved on", () => {
  const later = new Date(Date.parse(at) + 1).toISOString();
  const chat = logEntry({ at: later, actor: { kind: "main", provider: "screen", conversationId: "chat", message: "m1" } });
  const asked = (id: string, since: string) => dto({ id, state: "waiting", log: [logEntry({ at: since, fromState: "doing", toState: "waiting" })] });
  const tasks = [dto({ id: "T1", state: "doing" }), asked("T2", at), asked("T3", later), asked("T4", at), dto({ id: "T5" }), dto({ id: "T6", log: [chat] })];
  const sections = ["doing", "review", "review", "review", "todo", "todo"] as const;
  const data = screenData(tree({ tasks, home: homeFixture(tasks.map((task, i) => ({ taskId: task.id, section: sections[i]! }))) }));
  const home = { rows: data.info.home, counts: data.info.counts.home.root! };
  const byId = new Map(data.tasks.map(task => [task.id, task]));
  // The message answers T2 and T3, and T3 has asked something new since; T6 was created for it.
  const message = { id: "m1", at, ...messageTasks({ ask: "", answers: [{ task: "T2" }, { task: "T3" }] }) };
  const handed = withHandedOver(home, byId, [message]);
  expect(handed.rows.map(row => [row.taskId, row.section])).toEqual(
    [["T2", "doing"], ["T6", "doing"], ["T1", "doing"], ["T3", "review"], ["T4", "review"], ["T5", "todo"]]);
  expect(handed.counts).toMatchObject({ doing: 3, review: 2, todo: 1 });
  expect(withHandedOver(home, byId, [])).toBe(home);
});

test("the In progress heading counts agents by logo both when open and when folded", () => {
  const profiles = ["claude", "claude-chrome", "claude", "codex", "codex"];
  const ids = profiles.map((_, i) => `T${i + 1}`);
  const data = screenData(tree({
    tasks: ids.map(id => dto({ id, state: "doing" })),
    home: homeFixture(ids.map(taskId => ({ taskId, section: "doing" }))),
    runningRuns: Object.fromEntries(ids.map(id => [id, 1])),
    runs: ids.map((taskId, i) => run(`R${i + 1}`, { taskId, agent: profiles[i], state: "running", endedAt: null })),
  }));
  const settings = resources.serverSettings(data.info.root).queryKey;
  queryClient.setQueryData(settings, before => before && { ...before,
    agents: { ...before.agents, "claude-chrome": resolveAgentSetting("claude", { adapter: "claude" }) } });
  const { container } = render(<TestWorkspace data={data}><HomeTaskList mode="inbox" widthTier="wide" /></TestWorkspace>);
  const counts = () => [...container.querySelectorAll('[data-section="doing"] [data-agent]:not([data-passing-light] *)')].map(mark =>
    [mark.querySelector("[data-agent-mark]")?.getAttribute("data-agent-mark"), mark.textContent]);
  const expected = [["claude", "3"], ["codex", "2"]];

  expect(rowsIn(container, "doing")).toHaveLength(5);
  expect.soft(counts()).toEqual(expected);
  fireEvent.click(container.querySelector('[data-section="doing"] button')!);
  expect(rowsIn(container, "doing")).toEqual([]);
  expect(counts()).toEqual(expected);
  expect(container.querySelector('[data-section="doing"] [data-folded-speed]')).toBeTruthy();
});

test("the light goes over the folded In progress heading once as output comes in, six seconds apart at least", () => {
  vi.useFakeTimers();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  try {
    const start = Math.floor(Date.now() / 1000), tasks = tree({ tasks: [dto({ id: "T1", state: "doing" })], home: homeFixture([{ taskId: "T1", section: "doing" }]), runningRuns: { T1: 1 } });
    const put = (after: number) => screenData({ ...tasks, runs: [run("R1", { taskId: "T1", state: "running", endedAt: null, activity: {
      at: new Date((start + after) * 1000).toISOString(), kind: "output", toolName: null, doing: null, note: null, context: null, steps: [],
      output: { buckets: [[start + after, 40]], lastActivityAt: start + after } } })] });
    const view = (after: number) => <TestWorkspace data={put(after)}><HomeTaskList mode="inbox" widthTier="wide" /></TestWorkspace>;
    const { container, rerender } = render(view(0));
    const heading = container.querySelector("[data-inbox-doing-toggle]")!, light = () => heading.querySelector("[data-passing-light]");
    const second = (after: number) => { rerender(view(after)); act(() => { vi.advanceTimersByTime(1000); }); };
    if (heading.getAttribute("aria-expanded") === "true") fireEvent.click(heading);
    act(() => { vi.advanceTimersByTime(3000); });
    expect(light()).toBeNull();
    second(3);
    const first = light();
    expect(first).toBeTruthy();
    second(4);
    expect(light()).toBe(first);
    fireEvent(first!.firstElementChild!, new Event("webkitAnimationEnd", { bubbles: true }));
    expect(light()).toBeNull();
    act(() => { vi.advanceTimersByTime(8000); });
    expect(light()).toBeNull();
    second(13);
    expect(light()).toBeTruthy();
    fireEvent.click(heading);
    expect(light()).toBeNull();
    fireEvent.click(heading);
    expect(light()).toBeNull();
    act(() => announceArrival("T1", "running"));
    second(23);
    expect(heading.querySelector("[data-heading-arrival]")).toBeTruthy();
    expect(light()).toBeNull();
  } finally { act(clearArrival); focus.mockRestore(); vi.useRealTimers(); }
});

test("the folded In progress heading counts only the agents working on the shown project's rows", () => {
  const data = screenData(tree({ tasks: [project({ id: "P300", title: "Other" }),
    dto({ id: "T1", state: "doing", userRequested: true }),
    taskFixture({ id: "T7", parentId: "P300", projectId: "P300", state: "doing", userRequested: true }),
    taskFixture({ id: "T8", parentId: "T7", projectId: "P300", state: "doing" })],
  home: homeFixture(["T1", "T7"].map((taskId) => ({ taskId, section: "doing" as const }))),
  runningRuns: { T7: 2 },
  runs: [run("R1", { taskId: "T7", state: "running", endedAt: null }), run("R2", { taskId: "T8", state: "running", endedAt: null })] }));
  useViewStore.setState({ project: "P300" });
  const { container } = render(<TestWorkspace data={data}><HomeTaskList mode="inbox" widthTier="wide" /></TestWorkspace>);
  fireEvent.click(container.querySelector('[data-section="doing"] button')!);
  const totalAgents = () => [...container.querySelectorAll('[data-section="doing"] [data-agent]:not([data-passing-light] *)')].reduce(
    (sum, mark) => sum + Number(mark.textContent || "1"), 0,
  );
  expect(totalAgents()).toBe(2);
  act(() => useViewStore.setState({ project: "P100" }));
  expect(totalAgents()).toBe(0);
});

test("home rows omit the request caption on phone and computer", () => {
  const data = screenData(tree({ tasks: [dto({ id: "T1", title: "Parent request", state: "doing", userRequested: true }),
    taskFixture({ id: "T11", parentId: "T1", title: "Failed step", state: "error", ball: userBall("failed", "F1", at) })],
    home: homeFixture([{ taskId: "T11", section: "error" }]) }));
  const wide = render(<TestWorkspace data={data}><HomeTaskList mode="inbox" widthTier="wide" /></TestWorkspace>).container;
  expect(wide.querySelector('[data-row-request]')).toBeNull();
  expect(wide.querySelector('[data-row="T11"] [data-read]')?.textContent).toContain("Failed step");
  cleanup();
  const phone = narrowScreen(true);
  try {
    const narrow = render(<TestWorkspace data={data}><HomeTaskList mode="inbox" widthTier="stacked" /></TestWorkspace>).container;
    expect(narrow.querySelector('[data-row-request]')).toBeNull();
    expect(narrow.querySelector('[data-row="T11"] [data-read]')?.textContent).toContain("Failed step");
  } finally { phone.restore(); }
});

test("a project's list is the rows of Tasks in it, nested projects included, with that project's counts", () => {
  const data = screenData(tree({ tasks: [project({ id: "P200", parentId: "P100", title: "Nested" }), project({ id: "P300", title: "Other" }),
    dto({ id: "T1", state: "doing", userRequested: true }),
    taskFixture({ id: "T5", parentId: "P200", projectId: "P200", state: "doing", userRequested: true }),
    taskFixture({ id: "T7", parentId: "P300", projectId: "P300", state: "doing", userRequested: true })],
  home: homeFixture(["T1", "T5", "T7"].map((taskId) => ({ taskId, section: "doing" as const }))) }));
  useViewStore.setState({ project: "P100" });
  const { container, unmount } = render(<TestWorkspace data={data}><HomeTaskList mode="inbox" widthTier="wide" /></TestWorkspace>);
  expect(rowsIn(container, "doing")).toEqual(["T1", "T5"]);
  expect(heading(container, "doing")).toBe("In progress2");
  unmount();
  useViewStore.setState({ project: "P200" });
  const nested = render(<TestWorkspace data={data}><HomeTaskList mode="inbox" widthTier="wide" /></TestWorkspace>).container;
  expect(rowsIn(nested, "doing")).toEqual(["T5"]);
  expect(heading(nested, "doing")).toBe("In progress1");
});

test("the reader shows the ball's reason and the actions available for that turn", () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => problemResponse("not_found"));
  for (const [ball, words, moves] of [
    [userBall("limit", "K1", at, { count: 3 }), i18n.t("ui:turn.reason.limit", { count: 3 }), [i18n.t("ui:turn.continue")]],
    [userBall("failed", "F1", at), i18n.t("ui:turn.reason.failed"), [i18n.t("ui:turn.retry"), i18n.t("ui:turn.switch"), i18n.t("ui:turn.stop")]],
    [userBall("unconfirmed", "U1", at), i18n.t("ui:turn.reason.unconfirmed"), []],
  ] as const) {
    const data = screenData(tree({ tasks: [taskFixture({ state: "doing", userRequested: true, ball })],
      home: homeFixture([{ taskId: "T1", section: "review" }]) }));
    useViewStore.getState().openTask("T1", { reader: true });
    render(<TestWorkspace data={data}><Reader mode="embedded" /></TestWorkspace>);
    const reason = document.querySelector<HTMLElement>("[data-head-title] [data-turn-reason]")!;
    const buttons = [...reason.querySelectorAll("[data-turn-action]")].map((button) => button.textContent);
    expect(buttons).toEqual(moves);
    expect(reason.textContent).toBe([words, ...moves].join(""));
    cleanup(); queryClient.clear(); useViewStore.getState().closeReader();
  }
  // A review or a question says itself: no reason is written for it.
  const data = screenData(tree({ tasks: [taskFixture({ state: "waiting", userRequested: true, ball: userBall("review", "L2", at, { aboutRunId: "R1" }) })],
    home: homeFixture([{ taskId: "T1", section: "review" }]) }));
  useViewStore.getState().openTask("T1", { reader: true });
  render(<TestWorkspace data={data}><Reader mode="embedded" /></TestWorkspace>);
  expect(document.querySelector("[data-turn-reason]")).toBeNull();
});

test("the reader explains missing task AI and opens the task AI settings", () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => problemResponse("not_found"));
  onTestFinished(() => useDialogStore.setState(useDialogStore.getInitialState()));
  const ball = userBall("blocked", "B1", at, { code: "no_profile" });
  const data = screenData(tree({ tasks: [taskFixture({ state: "doing", userRequested: true, ball })],
    home: homeFixture([{ taskId: "T1", section: "review" }]) }));
  useViewStore.getState().openTask("T1", { reader: true });
  const { container } = render(<TestWorkspace data={data}><Reader mode="embedded" /></TestWorkspace>);
  const title = within(container.querySelector<HTMLElement>("[data-head-title]")!);
  expect(title.getByText(i18n.t("ui:turn.reason.noProfile"))).toBeTruthy();
  fireEvent.click(title.getByRole("button", { name: i18n.t("ui:turn.taskSettings") }));
  expect(useDialogStore.getState().dialog).toMatchObject({ kind: "settings", tab: "models", focus: "tasksAi" });
});

test.each([false, true])("a Waiting row sits under Waiting without a leading icon and says no reason when nothing under it waits on you (phone=%s)", narrow => {
  const phone = narrowScreen(narrow);
  try {
    const data = screenData(tree({ tasks: [dto({ id: "T1", state: "doing", userRequested: true }), dto({ id: "T2", parentId: "T1", state: "todo" })],
      home: homeFixture([{ taskId: "T1", section: "awaited", summary: { done: 0, total: 1 } }]) }));
    const { container } = render(<TestWorkspace data={data}><HomeTaskList mode="other" widthTier={narrow ? "stacked" : "wide"} /></TestWorkspace>);
    const row = container.querySelector('[data-inbox-section="awaited"] [data-row="T1"]')!;
    expect(row).toBeTruthy();
    expect(row.querySelector('[data-icon="pause"]')).toBeNull();
    // It says its children's count as any row does; with nothing under it you act on, it says no reason.
    expect(row.querySelector("[data-row-progress]")).not.toBeNull();
    expect(row.querySelector("[data-row-awaited]")).toBeNull();
  } finally { phone.restore(); }
});

test.each([false, true])("a Waiting row says what under it waits on you, the first reason with its count, and lists them all (phone=%s)", narrow => {
  const phone = narrowScreen(narrow);
  try {
    const asked = (id: string, parentId: string) => taskFixture({ id, parentId, title: `Asks ${id}`, state: "waiting",
      ball: userBall("question", `Q${id}`, at, { questionId: `L${id}` }) });
    // T1: a child held, two below asking you (one a grandchild under a child at rest); T2: only a child held.
    const data = screenData(tree({ tasks: [dto({ id: "T1", state: "doing", userRequested: true }),
      dto({ id: "T11", parentId: "T1", title: "Held T11", state: "held" }), asked("T12", "T1"),
      dto({ id: "T13", parentId: "T1", state: "doing" }), asked("T131", "T13"),
      dto({ id: "T2", state: "doing", userRequested: true }), dto({ id: "T21", parentId: "T2", state: "held" })],
    home: homeFixture([{ taskId: "T1", section: "awaited" }, { taskId: "T2", section: "awaited" }]) }));
    const { container } = render(<TestWorkspace data={data}><HomeTaskList mode="other" widthTier={narrow ? "stacked" : "wide"} /></TestWorkspace>);
    const badge = (id: string) => container.querySelector<HTMLElement>(`[data-row="${id}"] [data-row-awaited]`)!;
    expect(badge("T1").dataset.rowAwaited).toBe("question");
    // Each is said in the words its task is said in everywhere: a question asked, a hold.
    expect(badge("T1").textContent).toBe(i18n.t("tree:awaitedCount", { word: i18n.t("ui:turn.question"), count: 2 }));
    expect(badge("T2").textContent).toBe(i18n.t("ui:state.held"));
    fireEvent.click(badge("T1"));
    expect([...document.querySelectorAll<HTMLElement>("[data-time-tip] [data-order-task]")].map(each => each.dataset.orderTask))
      .toEqual(["T12", "T131", "T11"]);
  } finally { phone.restore(); }
});

test("a Waiting row says a review of yours before one not yours, and counts only those said alike", () => {
  // T3: first in tree order a review not yours (no ball on it), then one that waits on you.
  const data = screenData(tree({ tasks: [dto({ id: "T3", state: "doing", userRequested: true }),
    dto({ id: "T31", parentId: "T3", state: "waiting" }),
    taskFixture({ id: "T32", parentId: "T3", state: "waiting", ball: userBall("review", "L32", at, { aboutRunId: "R32" }) })],
  home: homeFixture([{ taskId: "T3", section: "awaited" }]) }));
  const { container } = render(<TestWorkspace data={data}><HomeTaskList mode="other" widthTier="wide" /></TestWorkspace>);
  const badge = container.querySelector<HTMLElement>('[data-row="T3"] [data-row-awaited]')!;
  expect(badge.dataset.rowAwaited).toBe("review");
  expect(badge.textContent).toBe(i18n.t("ui:state.waitingReview"));
  expect(badge.querySelector("svg")).toBeNull();
  fireEvent.click(badge);
  expect([...document.querySelectorAll<HTMLElement>("[data-time-tip] [data-order-task]")].map(each => each.dataset.orderTask))
    .toEqual(["T32", "T31"]);
});

test("a Waiting row whose first reason is an error highlights the reason word in error red without an icon", () => {
  const data = screenData(tree({ tasks: [dto({ id: "T4", state: "doing", userRequested: true }),
    taskFixture({ id: "T41", parentId: "T4", state: "doing", ball: userBall("limit", "K41", at, { count: 2 }) })],
  home: homeFixture([{ taskId: "T4", section: "awaited" }]) }));
  const { container } = render(<TestWorkspace data={data}><HomeTaskList mode="other" widthTier="wide" /></TestWorkspace>);
  const badge = container.querySelector<HTMLElement>('[data-row="T4"] [data-row-awaited]')!;
  expect(badge.dataset.rowAwaited).toBe("error");
  expect(badge.textContent).toBe(i18n.t("ui:state.error"));
  expect(badge.getAttribute("class")!.split(" ")).toContain("text-error");
  expect(badge.querySelector("svg")).toBeNull();
});

test.each([false, true])("a row in Error takes the error word styling in the waiting canvas even while its Task's state is Working (phone=%s)", narrow => {
  const phone = narrowScreen(narrow);
  try {
    const data = screenData(tree({ tasks: [dto({ id: "T1", state: "doing", userRequested: true }),
      taskFixture({ id: "T11", parentId: "T1", state: "doing", ball: userBall("limit", "K1", at, { count: 2 }) })],
    home: homeFixture([{ taskId: "T11", section: "error" }]) }));
    const { container } = render(<TestWorkspace data={data}><HomeTaskList mode="inbox" overlaid={narrow} widthTier={narrow ? "stacked" : "wide"} /></TestWorkspace>);
    expect(container.querySelector('[data-section="error"]')).toBeNull();
    const row = container.querySelector('[data-inbox-section="review"] [data-row="T11"]')!;
    expect(row).toBeTruthy();
    expect(row.querySelector('[data-icon="error"]')).toBeNull();
    const statusWord = row.querySelector('[data-inbox-status-word="error"]');
    expect(statusWord?.getAttribute("class")).toContain("text-error");
    expect(statusWord?.textContent).toBe(i18n.t("tree:status.turn.limit"));
  } finally { phone.restore(); }
});

test("a saved narrow desktop list column derives its width tier on the first pass without a wide-to-stacked redraw", () => {
  const data = screenData(tree({ tasks: [taskFixture({ id: "T1", state: "doing", userRequested: true })],
    home: homeFixture([{ taskId: "T1", section: "doing" }]) }));
  const Resize = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  try {
    for (const [saved, paneWidth, tier] of [[360, 344, "stacked"], [500, 484, "wide"]] as const) {
      localStorage.setItem("alpacawork.inbox.leftWidth", String(saved));
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
        { width: paneWidth, height: 600, top: 0, left: 0, right: paneWidth, bottom: 600, x: 0, y: 0, toJSON() {} } as DOMRect,
      );
      const seen: string[] = [];
      const { unmount } = render(
        <TestWorkspace data={data}>
          <Profiler id="column" onRender={() => {
            const list = document.querySelector<HTMLElement>("[data-inbox-task-list]");
            if (list?.dataset.widthTier) seen.push(list.dataset.widthTier);
          }}><LeftColumn ready coordinatorReady={false} /></Profiler>
        </TestWorkspace>,
      );
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every((each) => each === tier)).toBe(true);
      unmount();
    }
  } finally {
    globalThis.ResizeObserver = Resize;
  }
});

test("news that arrives while the phone's list is pulled down moves no row: the pull moves the list as a whole", () => {
  const data = (title: string) => screenData(tree({ tasks: [taskFixture({ id: "T1", state: "doing", userRequested: true, title }),
    taskFixture({ id: "T2", state: "doing", userRequested: true })],
  home: homeFixture([{ taskId: "T1", section: "doing" }, { taskId: "T2", section: "doing" }]) }));
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({ matches: false, media: query, onchange: null,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false }));
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  // The list laid out as on a phone: each item 30px under the one before, all of them drawn as far down as the pull
  // has drawn the sheet that holds them.
  const sheetOf = () => document.querySelector("[data-pull-mark]")!.parentElement!.parentElement!;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const sheet = sheetOf(), pulled = sheet.contains(this) ? Number(/translateY\((.+)px\)/.exec(sheet.style.transform)?.[1] ?? 0) : 0;
    const top = pulled + Math.max(0, [...document.querySelectorAll("[data-motion-key]")].indexOf(this)) * 30;
    return { top, bottom: top + 30, height: 30, left: 0, right: 360, width: 360, x: 0, y: top, toJSON() {} } as DOMRect;
  });
  const moved: string[] = [], animate = Element.prototype.animate;
  onTestFinished(() => { Element.prototype.animate = animate; });
  Element.prototype.animate = vi.fn(function (this: Element, frames: Keyframe[]) {
    if (this.hasAttribute("data-motion-key") && frames[0]?.transform) moved.push(this.getAttribute("data-motion-key")!);
    return { cancel() {}, finished: new Promise(() => {}), playState: "running", effect: null } as unknown as Animation;
  }) as unknown as Element["animate"];
  const { rerender } = render(<TestWorkspace data={data("Before")}><HomeTaskList mode="inbox" overlaid widthTier="stacked" /></TestWorkspace>);
  now = 5000;
  sheetOf().style.transform = "translateY(52px)";
  rerender(<TestWorkspace data={data("After")}><HomeTaskList mode="inbox" overlaid widthTier="stacked" /></TestWorkspace>);
  expect(document.querySelector('[data-row="T1"]')?.textContent).toContain("After");
  expect(moved).toEqual([]);
});

test("a row crossing to another section of Others moves there, and the headings between move with it", () => {
  const data = (first: "todo" | "held") => screenData(tree({ tasks: ["T1", "T2", "T3"].map(id => taskFixture({ id })),
    home: homeFixture([...first === "todo" ? [{ taskId: "T1", section: "todo" as const }] : [], { taskId: "T2", section: "todo" },
      ...first === "held" ? [{ taskId: "T1", section: "held" as const }] : [], { taskId: "T3", section: "held" }]) }));
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  // Each item 30px under the one before; a section's disclosure spans the rows it holds.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const held = this.hasAttribute("data-disclosure-body") ? [...this.querySelectorAll("li[data-motion-key]")] : [this];
    const top = Math.max(0, [...document.querySelectorAll("[data-motion-key]")].indexOf(held[0]!)) * 30, height = held.length * 30;
    return { top, bottom: top + height, height, left: 0, right: 360, width: 360, x: 0, y: top, toJSON() {} } as DOMRect;
  });
  const moved: string[] = [], animate = Element.prototype.animate;
  onTestFinished(() => { Element.prototype.animate = animate; });
  Element.prototype.animate = vi.fn(function (this: Element, frames: Keyframe[]) {
    if (this.hasAttribute("data-motion-key") && frames[0]?.transform) moved.push(this.getAttribute("data-motion-key")!);
    return { cancel() {}, finished: new Promise(() => {}), playState: "running", effect: null } as unknown as Animation;
  }) as unknown as Element["animate"];
  const { rerender } = render(<TestWorkspace data={data("todo")}><HomeTaskList mode="other" widthTier="wide" /></TestWorkspace>);
  now = 5000;
  rerender(<TestWorkspace data={data("held")}><HomeTaskList mode="other" widthTier="wide" /></TestWorkspace>);
  expect(moved).toContain("section:held");
  // The row would be cut away on its way into the other section: it fades where it stood (a picture of it) instead.
  expect(document.querySelector('[data-inbox-other-sections] > li[data-row="T1"]')).not.toBeNull();
});

test("In progress shows its first five rows and folds the rest behind their count and how many are overdue; a task selected there opens them, a reorder does not", () => {
  const ids = Array.from({ length: 7 }, (_, i) => `T${i + 1}`);
  const late = new Date(Date.now() - 3 * 3_600_000).toISOString();
  const draw = (order: string[]) => screenData(tree({
    tasks: ids.map(id => dto({ id, state: "doing", ...id === "T7" && { log: [logEntry({ kind: "reported", at: late, toState: "doing", estimateMinutes: 10 })] } })),
    home: homeFixture(order.map(taskId => ({ taskId, section: "doing" }))),
    runningRuns: { T7: 1 }, runs: [run("R1", { taskId: "T7", state: "running", endedAt: null })],
  }));
  const list = (data: ReturnType<typeof draw>) => <TestWorkspace data={data}><HomeTaskList mode="inbox" widthTier="wide" /></TestWorkspace>;
  useViewStore.getState().openTask("T5", { reader: true, pane: "task" });
  const { container, rerender } = render(list(draw(ids)));
  const rest = () => container.querySelector<HTMLButtonElement>("[data-inbox-doing-rest]");
  expect(rowsIn(container, "doing")).toEqual(ids.slice(0, 5));
  expect(rest()!.textContent).toBe("2 more1 overdue");
  const moved = ["T6", ...ids.filter(id => id !== "T6")];
  rerender(list(draw(moved)));
  expect(rowsIn(container, "doing")).toEqual(moved.slice(0, 5));

  act(() => useViewStore.getState().openTask("T7", { reader: true, pane: "task" }));
  expect(rowsIn(container, "doing")).toEqual(moved);
  act(() => useViewStore.getState().openTask("T1", { reader: true, pane: "task" }));
  expect(rowsIn(container, "doing")).toEqual(moved);
  expect(rest()!.textContent).toBe("Show only 5");
  fireEvent.click(rest()!);
  expect(rowsIn(container, "doing")).toEqual(moved.slice(0, 5));

  rerender(list(draw(ids.slice(0, 5))));
  expect(rest()).toBeNull();
});
