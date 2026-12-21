import { recordReadProof,captureReadProof } from '../src/data/read-model';
import { resources } from '../src/data/resources';
import { taskReadState } from '../src/data/read-model';
import { afterEach,beforeAll,beforeEach,expect,test,vi } from "vitest";
import { waitFor,act,cleanup,fireEvent,render } from "@testing-library/react";
import { i18n,startI18n } from "@alpacawork/i18n";
import type { Ball } from "@alpacawork/contract";
import { queryClient } from "../src/data/query-client";
import { HomeTaskList } from "../src/features/inbox/HomeTaskList";
import { Reader } from "../src/features/reader/Reader";
import { indexKey,applyReadEvidence } from "../src/data/resources";
import { serverReadFacts } from '../src/data/read-model';
import { mapWorkspace } from "../src/data/map";
import { indexPeople } from "../src/domain/people";
import { BriefLine } from "../src/features/reader/BriefLine";
import { TaskLabel } from "../src/components/ui/state-label";
import { useViewStore } from "../src/state/view-store";
import { taskDetail } from "../src/data/queries";
import { useDialogStore } from "../src/state/dialog-store";
import { leadOf } from "../src/domain/lead";
import {
TestWorkspace,at,baselines,dto,homeFixture,indexOf,logEntry,narrowScreen,decideItem,questionFixture,run,screenData,
taskFixture,tree,userBall,viewsOf
} from "./fixtures";

/** Rest longer than the former card delay to detect delayed hover work. */
function restOnTitle(label: Element) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  fireEvent.pointerEnter(label, { pointerType: "mouse" });
  act(() => vi.advanceTimersByTime(600));
  vi.useRealTimers();
}

const review = (key = "L2", when = at) => userBall("review", key, when, { aboutRunId: "R1" });
const asking = (key = "L2", when = at) => userBall("question", key, when, { questionId: key });
/** The question `id` asked of T1 (or `taskId`), listed on its row by `title`. */
const listed = (title: string, taskId = "T1", id = "L2") => questionFixture({ id, taskId, title, decide: [decideItem(title, [["Yes", "Answer"]])] });
const reported = logEntry({ id: "L2", kind: "reported", fromState: "doing", toState: "waiting" });

/**
 * A row of the home list (HomeTaskList), and the state words it shares with the rest of the screen. The list is the
 * server's: T11, a request of the user's under T1, waits on the user's review in Your turn; T1 is not started, with one
 * child of which none finished.
 */
const child = taskFixture({ id: "T11", parentId: "T1", path: "tasks/T11", title: "Child that waits", userRequested: true, state: "waiting",
  log: [logEntry({ userRequested: true }), reported], ball: review() });
const data = () => screenData(tree({ tasks: [dto({ state: "todo", userRequested: true }), child],
  home: homeFixture([{ taskId: "T11", section: "review" }, { taskId: "T1", section: "todo", summary: { done: 0, total: 1 } }]) }));
/** The list, whose sections other than Done are never folded. */
const list = (screenful = data()) => render(<TestWorkspace data={screenful}><HomeTaskList mode="inbox" widthTier="wide" /></TestWorkspace>);
const head = (container: HTMLElement, id: string) => container.querySelector<HTMLElement>(`[data-row="${id}"] > [data-row-label]`)!;

test("a list row leaves right-click to the browser on a computer and a phone", () => {
  const rightClick = (target: HTMLElement) => {
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 120, clientY: 80 });
    act(() => { target.dispatchEvent(event); });
    return event;
  };
  const view = list();
  expect(rightClick(head(view.container, "T11")).defaultPrevented).toBe(false);
  expect(useDialogStore.getState().dialog).toBeNull();
  view.unmount();
  const narrow = narrowScreen(true);
  try {
    const phone = list();
    expect(phone.container.querySelector("[data-row-controls]")).toBeNull();
  } finally { narrow.restore(); }
});

test("a closed scope update removes old rows from current projection; the shown list keeps them as dated rows, and the reader data stays for UI binding", async () => {
  const value = tree({ tasks: [dto({ state: "done" })], home: homeFixture([{ taskId: "T1", section: "done" }]) });
  const first = screenData(value);
  const seed = first.seed;
  first.seed = () => {
    seed();
    // The opened view stays a current read while the closed page loses authority.
    const key = resources.taskView(value.root, 'T1').queryKey;
    const query = queryClient.getQueryCache().find({ queryKey: key, exact: true })!;
    recordReadProof(query, captureReadProof(indexOf(value), key));
  };
  const before = { ...indexOf(value), tasks: [] };
  queryClient.setQueryData(indexKey, before);
  const view = render(<TestWorkspace data={first}><HomeTaskList mode="other" widthTier="wide" /><Reader mode="embedded" /></TestWorkspace>);
  fireEvent.click(view.container.querySelector<HTMLElement>('[data-section="done"] button')!);
  act(() => useViewStore.getState().openReader("T1"));
  await waitFor(() => expect(view.container.querySelector('[data-reader-task-id]')?.textContent).toBe("T1"));
  const row = view.container.querySelector('[data-row="T1"]');
  const aside = view.container.querySelector('aside[aria-label]');
  expect(row).toBeTruthy();
  expect(aside).toBeTruthy();

  // T1 leaves the closed page: the server raises the page and T1's own view.
  const after = { ...before, rev: before.rev + 1, requiredPv: { ...before.requiredPv, page: { "finished:root": 1 as never }, view: { T1: 1 as never } } };
  act(() => {
    applyReadEvidence(queryClient, after);
  });
  const projected = { ...after, ...serverReadFacts(queryClient)! };
  const mapped = mapWorkspace(projected, baselines(value.tasks));
  const taskView = viewsOf(value)[0]!;
  const next = { ...first, ...mapped,
    tasks: mapped.tasks.map(task => taskDetail(task, taskView, [])!),
    shelved: mapped.shelved.map(item => ({ ...item, task: taskDetail(item.task, taskView, [])! })),
    people: indexPeople(projected), info: { ...first.info, rev: after.rev, counts: after.counts }, seed: () => {} };
  view.rerender(<TestWorkspace data={next}><HomeTaskList mode="other" widthTier="wide" /><Reader mode="embedded" /></TestWorkspace>);
  // Not a current fact any more; the open Done list draws it from its own Query, as of its time.
  expect(projected.tasks.some(task => task.id === "T1")).toBe(false);
  expect(view.container.querySelector<HTMLElement>('[data-row="T1"]')!.dataset.dated).toBe("true");
  expect(view.container.querySelector('[data-row="T1"]')).toBe(row);
  expect(view.container.querySelector('aside[aria-label]')).toBe(aside);
  expect(taskReadState(queryClient, after.root, 'T1').assessment.display).toBe(true);
  expect(queryClient.getQueryData(resources.taskView(after.root, 'T1').queryKey)).toBeDefined();
});

beforeAll(() => startI18n());
beforeEach(() => { useViewStore.setState(useViewStore.getInitialState()); useDialogStore.setState(useDialogStore.getInitialState()); });
afterEach(() => { cleanup(); queryClient.clear(); vi.restoreAllMocks(); });

test("wait reasons use the same words and emphasis on labels", () => {
  for (const [state, ball, key, emphasized] of [
    ["waiting", review(), "state.waitingReview", true],
    ["doing", asking(), "turn.question", true],
    ["waiting", null, "state.waitingReview", false],
  ] as const) {
    const label = render(<TaskLabel task={{ state, ball, rowFacts: null }} />);
    expect(label.container.textContent).toContain(i18n.t(`ui:${key}`));
    expect(label.container.firstElementChild?.className.includes("text-turn")).toBe(emphasized);
    label.unmount();
  }
});

test("a review and a question are both your turn's colour, told apart by their icon and word", () => {
  const look = (reason: "review" | "question") => {
    const view = render(reason === "review" ? <TaskLabel task={{ state: "waiting", ball: review(), rowFacts: null }} />
      : <TaskLabel task={{ state: "doing", ball: asking(), rowFacts: null }} />);
    const svg = view.container.querySelector("svg")!;
    const seen = { colour: svg.getAttribute("class")!.split(" ").find((name) => name.startsWith("text-") && name !== "text-xs"),
      icon: svg.getAttribute("data-icon"), word: view.container.textContent };
    view.unmount();
    return seen;
  };
  expect(look("review")).toEqual({ colour: "text-turn", icon: "review", word: i18n.t("ui:state.waitingReview") });
  expect(look("question")).toEqual({ colour: "text-turn", icon: "question", word: i18n.t("ui:turn.question") });
});

test("a parent's row says the server's summary of its children; the wait below it is its own row in Waiting for you, once (J2)", () => {
  const { container } = list();
  expect(head(container, "T11").querySelector("[data-inbox-row-id]")?.textContent).toContain("T11");
  expect(container.querySelectorAll('[data-row="T11"]')).toHaveLength(1);
  expect(container.querySelector('[data-row="T11"][data-row-section="review"]')).toBeTruthy();
  cleanup();
  render(<TestWorkspace data={data()}><HomeTaskList mode="other" widthTier="wide" /></TestWorkspace>);
  expect(document.querySelector('[data-row="T1"] [data-row-progress]')?.textContent).toBe(i18n.t("people:line.children", { done: 0, total: 1 }));
});

test("a Working row whose own Run does not run stands for the work below: running while a child runs, else queued", () => {
  const states = { todo: 0, doing: 1, error: 0, waiting: 0, held: 0, done: 0, stopped: 0 };
  const screenful = (runningBelow: number) => screenData(tree({ tasks: [dto({ state: "doing", userRequested: true }),
    dto({ id: "T11", parentId: "T1", path: "tasks/T11", state: "doing" })],
  home: homeFixture([{ taskId: "T1", section: "doing", summary: { done: 0, total: 1 } }]),
  children: { T1: { live: 1, finished: 0, states, runningBelow, below: 1 } } }));
  const status = (container: HTMLElement) => head(container, "T1").querySelector<HTMLElement>("[data-row-status]");
  const running = list(screenful(2));
  expect(status(running.container)?.dataset.rowStatus).toBe("running");
  expect(status(running.container)?.textContent).toBe(i18n.t("tree:status.running"));
  running.unmount();
  expect(status(list(screenful(0)).container)?.dataset.rowStatus).toBe("queued");
});

test("the one-line row leaves its artifacts out of the title", () => {
  const screenful = screenData(tree({ tasks: [dto({ body: "- 成果物: Report — location /tmp/report.md" })],
    home: homeFixture([{ taskId: "T1", section: "doing" }]) }));
  const { container } = list(screenful);
  expect(container.textContent).not.toContain("Report");
  expect(container.querySelector("[data-row='T1'] [data-card-lead]")).toBeNull();
  expect(container.querySelector("[data-row='T1'] [data-read]")?.textContent).toContain("Task one");
});

test("a newer human comment cannot replace the owner's report in a working task's summary", () => {
  const reportAt = "2026-09-24T10:00:00Z", report = "Owner checked 12 sample cards";
  const data = screenData(tree({ tasks: [dto({ state: "doing", log: [
    logEntry({ id: "Lowner", kind: "reported", at: reportAt, title: report,
      actor: { kind: "placement", placementId: "P1" }, runId: "R1", toState: "doing" }),
    logEntry({ id: "Lhuman", kind: "reported", at: "2026-09-24T11:00:00Z", title: "Human scheduling comment",
      actor: { kind: "human" }, toState: null }),
  ] })], placements: [{ id: "P1", taskId: "T1", agentId: "A1", profileKey: "codex", responsible: true,
    active: true, revision: 1, startedAt: at, endedAt: null, headRunId: "R1",
    runtime: { displayState: "idle", reason: null, sourceRunIds: [], runningCount: 0, queuedCount: 0,
      since: null } }],
    runs: [run("R1", { placementId: "P1", startedAt: "2026-09-24T09:00:00Z", endedAt: "2026-09-24T10:30:00Z" })] }));
  const task = data.tasks.find(task => task.id === "T1")!;
  expect(task.state).toBe("doing");
  expect(task.stateLog.map(entry => entry.id)).toContain("Lhuman");
  expect(leadOf(task, data.people)).toMatchObject({ kind: "doing", line: report, at: reportAt });
});

test("a running owner's image report is absent from the row and its hover", () => {
  const report = "Checked 12 sample cards";
  const value = tree({ tasks: [dto({ log: [logEntry(), logEntry({ id: "L2", kind: "reported", at: "2026-09-24T10:00:00Z",
    actor: { kind: "placement", placementId: "P1" }, runId: "R1", toState: "doing", title: report,
    description: "[Breakdown](plan.md)\n![Two items in red](report.png)\nCheck the two remaining sample cards." })] })],
    placements: [{ id: "P1", taskId: "T1", agentId: "A1", profileKey: "codex", responsible: true, active: true,
      revision: 1, startedAt: "2026-09-24T09:00:00Z", endedAt: null, headRunId: "R1",
      runtime: { displayState: "running", reason: null, sourceRunIds: ["R1"], runningCount: 1, queuedCount: 0,
        since: "2026-09-24T09:00:00Z" } }],
    runs: [run("R1", { state: "running", endedAt: null })], home: homeFixture([{ taskId: "T1", section: "doing" }]) });
  const data = screenData(value);
  expect(leadOf(data.tasks[0]!, data.people).line).toBe(report);
  const { container } = render(<TestWorkspace data={data}><HomeTaskList mode="inbox" widthTier="wide" /></TestWorkspace>);
  const row = container.querySelector('[data-row="T1"]');
  expect(row?.textContent).not.toContain(report);
  expect(row?.textContent).not.toContain("![");
  expect(row?.textContent).not.toContain("Two items in red");
  restOnTitle(row!.querySelector("[data-row-label]")!);
  expect(document.querySelector("[data-reading-note]")).toBeNull();
});

test("a home child owns a row of its own; the title opens the detail", () => {
  const { container } = list(screenData(tree({ tasks: [dto({ state: "todo" }),
    dto({ id: "T11", parentId: "T1", path: "tasks/T11", title: "Child at work", state: "doing" })],
    home: homeFixture([{ taskId: "T11", section: "doing" }, { taskId: "T1", section: "todo" }]) })));

  expect(head(container, "T11").querySelector("[data-inbox-row-id]")?.textContent).toContain("T11");
  fireEvent.click(container.querySelector('[data-read="T11"]')!);
  expect(useViewStore.getState()).toMatchObject({ selected: "T11", reader: { open: true } });
});

test("a press on the row's words outside the title and its controls opens the detail too", () => {
  const { container } = list();
  fireEvent.click(head(container, "T11").querySelector("[data-inbox-row-meta]")!);
  expect(useViewStore.getState()).toMatchObject({ selected: "T11", reader: { open: true } });
});

test("Not started stays open and lists only the rows the server lists, a parent with the count of its children", async () => {
  await act(async () => { await i18n.changeLanguage("en"); });
  const { container } = render(<TestWorkspace data={screenData(tree({ tasks: [dto({ state: "todo" }),
    dto({ id: "T11", parentId: "T1", path: "tasks/T11", state: "todo" }),
    dto({ id: "T12", parentId: "T1", path: "tasks/T12", state: "todo" })],
    home: homeFixture([{ taskId: "T1", section: "todo", summary: { done: 0, total: 2 } }]) }))}><HomeTaskList mode="other" widthTier="wide" /></TestWorkspace>);
  expect(container.querySelector('[data-section="todo"]')?.textContent).toContain("Not started1");
  expect(container.querySelector('[data-row="T1"] [data-row-progress]')?.textContent).toBe(i18n.t("people:line.children", { done: 0, total: 2 }));
  expect(container.querySelector('[data-row="T11"], [data-row="T12"]')).toBeNull();
  await act(async () => { await i18n.changeLanguage("en"); });
});

test("R on a row's title opens the report input; Shift+Enter opens the full text", () => {
  const { container } = list();
  const title = container.querySelector<HTMLElement>('[data-read="T11"]')!;
  fireEvent.keyDown(title, { key: "r" });
  expect(useDialogStore.getState().dialog).toMatchObject({ kind: "input", form: "report", taskId: "T11" });
  act(() => { useDialogStore.setState({ dialog: null }); useViewStore.setState(useViewStore.getInitialState()); });
  fireEvent.keyDown(container.querySelector<HTMLElement>('[data-read="T11"]')!, { key: "Enter", shiftKey: true });
  expect(useViewStore.getState()).toMatchObject({ selected: "T11", reader: { open: true } });
});

/** A task waiting on the user's review since `when`. */
const waiting = (id: string, when = at) => taskFixture({ id, state: "waiting", ball: review("L2", when),
  log: [logEntry({ toState: "waiting" }), reported] });
test("an unread row has a dot at its start, in the one colour for not yet read; a read row has none", () => {
  const screenful = screenData(tree({ tasks: [waiting("T1"), dto({ id: "T2", state: "doing" }), dto({ id: "T3", state: "todo" })],
    home: homeFixture([{ taskId: "T2", section: "doing" }, { taskId: "T1", section: "review" }, { taskId: "T3", section: "todo" }]) }));
  screenful.readIds = new Set(["T3"]);
  const { container } = list(screenful);
  const dot = (id: string) => head(container, id).querySelector("[data-unread]");
  expect(dot("T1")).toBeTruthy();
  expect(dot("T2")).toBeTruthy();
  cleanup();
  render(<TestWorkspace data={screenful}><HomeTaskList mode="other" widthTier="wide" /></TestWorkspace>);
  expect(document.querySelector('[data-row="T3"] [data-unread]')).toBeNull();
});

test("a stopped run of what you asked for shows the error status word without a leading icon, and its brief says why your turn came", () => {
  const stopped = taskFixture({ id: "T2", path: "tasks/T2", title: "Stopped", userRequested: true, state: "error",
    ball: userBall("failed", "F1", at), log: [logEntry({ id: "L1", userRequested: true })] });
  const placement = { id: "P2", taskId: "T2", agentId: "A-P2", profileKey: "codex", responsible: true, active: true, revision: 1,
    startedAt: "2026-09-24T09:00:00Z", endedAt: null, headRunId: null,
    runtime: { displayState: "attention" as const, reason: "exit" as const, sourceRunIds: [], runningCount: 0, queuedCount: 0, since: null } };
  const data = screenData(tree({ tasks: [stopped], placements: [placement], home: homeFixture([{ taskId: "T2", section: "error" }]) }));
  const { container } = render(<TestWorkspace data={data}><HomeTaskList mode="inbox" widthTier="wide" /></TestWorkspace>);
  const row = container.querySelector<HTMLElement>('[data-inbox-section="review"] [data-row="T2"]')!;
  expect(row).not.toBeNull();
  expect(row.querySelector('[data-row-label] [data-icon="error"]')).toBeNull();
  expect(row.querySelector('[data-inbox-status-word="error"]')?.getAttribute("class")).toContain("text-error");
  expect(row.querySelector("[data-asks-too]")).toBeNull();
  expect(row.querySelector("[data-card-lead]")).toBeNull();
  const task = data.tasks.find((each) => each.id === "T2")!;
  const brief = render(<TestWorkspace data={data}><BriefLine task={task} people={data.people} /></TestWorkspace>);
  expect(brief.container.querySelector('[data-turn-reason="failed"]')?.textContent).toBe(i18n.t("ui:turn.reason.failed"));
  expect(brief.container.querySelector("[data-asks]")).toBeNull();
});

test("a working row does not present a question it lists as yours, while the ball does not ask it of you", () => {
  const working = taskFixture({ id: "T8", title: "Working, its question with the parent", state: "doing",
    ball: { holder: "parent", reason: "question" } });
  const data = screenData(tree({ tasks: [working], questions: [listed("Old question", "T8")], home: homeFixture([{ taskId: "T8", section: "doing" }]) }));
  const { container } = render(<TestWorkspace data={data}><HomeTaskList mode="inbox" widthTier="wide" /></TestWorkspace>);
  const row = container.querySelector<HTMLElement>('[data-row="T8"]')!;
  expect(row.querySelector("[data-asks-too]")).toBeNull();
  const brief = render(<TestWorkspace data={data}><BriefLine task={data.tasks[0]!} people={data.people} /></TestWorkspace>);
  expect(brief.container.querySelector("[data-asks]")).toBeNull();
  expect(brief.container.textContent).not.toContain("Old question");
});

test("at the limit the brief says only why your turn came; a question is its line only while the ball asks it of you", () => {
  const question = "Check the current question.".repeat(30);
  const brief = (ball: Ball) => {
    const data = screenData(tree({ tasks: [taskFixture({ state: "doing", ball })], questions: [listed(question)] }));
    return render(<TestWorkspace data={data}><BriefLine task={data.tasks[0]!} people={data.people} className="line-clamp-1" /></TestWorkspace>).container;
  };
  const limited = brief(userBall("limit", "K1", at, { count: 1 }));
  const reason = limited.querySelector<HTMLElement>('[data-turn-reason="limit"]')!;
  expect(reason.textContent).toBe(i18n.t("ui:turn.reason.limit", { count: 1 }));
  expect(reason.className).toContain("line-clamp-1");
  expect(limited.querySelector("[data-asks]")).toBeNull();
  expect(limited.textContent).not.toContain(question);
  cleanup();
  const asked = brief(asking());
  const asks = asked.querySelector<HTMLElement>("[data-asks]")!;
  expect(asks.className).toContain("line-clamp-1");
  expect(asks.textContent).toBe(`${i18n.t("ui:turn.question")}${question}`);
  expect(asked.querySelector("[data-turn-reason]")).toBeNull();
});

test("automation-created rows show a play-marked badge in the row's trailing metadata on wide and stacked widths, and clicking it opens the task", () => {
  const createdBy = (automationId: string, name: string, trial?: true) => logEntry({
    kind: "created",
    actor: { kind: "automation", automationId, revision: 1, runNumber: 1 },
    origin: { automationId, revision: 1, runNumber: 1, name, ...(trial ? { trial } : {}) },
  });
  const auto = taskFixture({ id: "T2", title: "Automated check", state: "waiting", ball: review("L2", at),
    log: [createdBy("A12", "Daily check"), reported] });
  const trial = taskFixture({ id: "T3", title: "Trial run", state: "waiting", ball: review("L3", at),
    log: [createdBy("A18", "Draft notes", true), reported] });
  const manual = taskFixture({ id: "T4", title: "Manual task", state: "waiting", ball: review("L4", at),
    log: [logEntry({ kind: "created" }), reported] });
  const screenful = screenData(tree({
    tasks: [auto, trial, manual],
    home: homeFixture([{ taskId: "T2", section: "review" }, { taskId: "T3", section: "review" }, { taskId: "T4", section: "review" }]),
  }));

  const wide = render(<TestWorkspace data={screenful}><HomeTaskList mode="inbox" widthTier="wide" /></TestWorkspace>);
  const wideAuto = wide.container.querySelector('[data-row="T2"] [data-inbox-row-meta] [data-made-by="A12"]')!;
  const wideTrial = wide.container.querySelector('[data-row="T3"] [data-inbox-row-meta] [data-made-by="A18"][data-made-by-trial]')!;
  expect(wideAuto).toBeTruthy();
  expect(wideAuto.querySelector('[data-icon="play"]')).toBeTruthy();
  expect(wideTrial).toBeTruthy();
  expect(wide.container.querySelector('[data-row="T4"] [data-made-by]')).toBeNull();
  fireEvent.click(wideAuto);
  expect(useViewStore.getState()).toMatchObject({ selected: "T2", reader: { open: true } });
  wide.unmount();

  const stacked = render(<TestWorkspace data={screenful}><HomeTaskList mode="inbox" widthTier="stacked" /></TestWorkspace>);
  expect(stacked.container.querySelector('[data-row="T2"] [data-inbox-row-meta] [data-made-by="A12"]')).toBeTruthy();
  expect(stacked.container.querySelector('[data-row="T3"] [data-inbox-row-meta] [data-made-by="A18"][data-made-by-trial]')).toBeTruthy();
  expect(stacked.container.querySelector('[data-row="T4"] [data-made-by]')).toBeNull();
});
