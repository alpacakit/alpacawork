import { served,snapshotJson,SERVED } from './conversation-fixture';
import { setConversationState } from './conversation-fixture';
import { readQuery,readIndex,refuseRead } from '../src/data/read-model';
import { resources } from '../src/data/resources';
import { submittedReaderTurn } from '../src/features/reader/submitted-turns';
import { intentKey,useWriteIntentStore } from '../src/data/write-intent';
import { useDirectWriteRecovery } from '../src/features/reader/recovery';
import { textDocument } from '../src/features/coordinator/editor/document';
import { readerTurn } from '../src/features/reader/submission';
import { useDraftStore } from '../src/features/forms/draft-store';
import { freeze } from '../src/features/coordinator/editor/outbox';
import { compositionClock } from "./timing";
import { test,expect,vi,onTestFinished } from "vitest";
import type { ReactNode } from "react";
import { cleanup,render,screen,fireEvent,waitFor,act } from "@testing-library/react";
import { i18n } from "@alpacawork/i18n";
import type { CoordinatorMessageInput,CoordinatorResult } from "@alpacawork/contract/coordinator";
import type { CoordinatorConversation } from "../src/data/coordinator";
import { StateControl } from "../src/features/forms/ReportInputs";
import { useTitleKeys } from "../src/features/forms/title-keys";
import type { Task } from "../src/data/types";
import { Reader } from "../src/features/reader/Reader";
import { TaskActions } from "../src/features/reader/TaskActions";
import { TaskActionSlot,useTaskActionSlot } from "../src/features/coordinator/task-action-slot";
import { HoldKey } from "../src/features/reader/HoldKey";
import { TurnReason } from "../src/features/reader/TurnReason";
import { CoordinatorInput } from "../src/features/coordinator/CoordinatorInput";
import { useConversation } from "../src/features/coordinator/coordinator";
import { useReaderSend } from "../src/features/coordinator/reader-send";
import { Toaster } from "../src/components/ui/toaster";
import type { PlacementDTO } from "@alpacawork/contract/control";
import { reasonedTurn } from "../src/domain/lead";
import { useDialogStore } from "../src/state/dialog-store";
import { closeInput,openInput } from "../src/state/open-input";
import { useViewStore } from "../src/state/view-store";
import { useConnection } from "../src/data/connection";
import { queryClient } from "../src/data/query-client";
import { upNext,useSitting } from "../src/features/reader/next-question";
import { controlTreeSchema,type ControlTreeDTO } from "@alpacawork/contract/control";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { headOf,TestWorkspace,at,homeFixture,screenData,taskFixture,tree,dto,logEntry,run,userBall } from "./fixtures";
import { setupForms,submit,reportData,reportPopup,reportMemoField } from "./forms-fixture";
import { problemResponse } from "./problem";


setupForms();

// Awaiting review and Send back need people: a control tree (the control contract fixture) with a responsible person.
const fixture = (name: string): unknown => JSON.parse(readFileSync(join(import.meta.dirname, "../../../tests/fixtures/contract-examples", name), "utf8"));

/** The canonical tree: T12 waits for review, Opus (P2, revision 3) is responsible and R2 is its latest run. */
const canonical = tree(controlTreeSchema.parse(fixture("tree.json")));

const CHILD = "T12";

/** The canonical tree on screen, T12's review of R2 waiting on the user. */
const sendbackData = (value: ControlTreeDTO = canonical) =>
  screenData(tree({ ...value, balls: { ...value.balls, [CHILD]: userBall("review", "RET1", "2026-09-24T09:00:00Z", { aboutRunId: "R2" }) } }));

const child = (data: ReturnType<typeof sendbackData>) => data.tasks.find((task) => task.id === CHILD)!;

const review = userBall("review", "L2", at);
const question = userBall("question", "Q1", at, { questionId: "Q1" });
const reported = logEntry({ id: "L2", kind: "reported", fromState: "doing", toState: "waiting" });
/** T1 (or `id`), the user's request, waiting on their review of R1. */
const awaiting = (id = "T1") => taskFixture({ id, title: `Review ${id}`, userRequested: true, state: "waiting", ball: review,
  log: [logEntry({ userRequested: true }), reported] });

/**
 * The input the reader's presses go through (CoordinatorInput) on its conversation, beside `children`, and serve as it
 * answers: a message is held in the conversation under its ID (`asked`), at work until `finish`; the live index is
 * `live`. Every other read is refused.
 */
function DirectRecovery() { useDirectWriteRecovery(); return null; }
function withInput(data: ReturnType<typeof screenData>, children: ReactNode, holdReports = false) {
  const asked: CoordinatorMessageInput[] = [];
  const reports: any[] = [], pending: ((result: CoordinatorResult) => void)[] = [];
  let status: CoordinatorConversation["turns"][number]["status"] = "running", result: CoordinatorResult | null = null;
  const conversation = (): CoordinatorConversation => served({ id: "c1", nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false, admitted: {}, cancelled: [],
    turns: asked.map((input) => ({ id: input.id, at, ask: input.text, attachments: input.attachments,
      ...(input.intent ? { intent: input.intent } : {}), status, waiting: status === "queued" || status === "sending", answer: null, seen: false, answeredAt: null, error: null, result })) });
  const json = (value: unknown) => new Response(snapshotJson(value), { status: 200 });
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const path = String(url);
    if ((path === '/api/commands/task/report' || path === '/api/commands/task/decide') && init?.method === 'POST') {
      const input = JSON.parse(String(init.body)); reports.push(input);
      const done = () => json({ task: headOf(dto({ id: input.task, state: input.state })), outcome: { kind: 'recorded' } });
      return holdReports ? new Promise<Response>(resolve => pending.push(result => resolve(result.refused.length
        ? problemResponse('conflict', result.refused[0]!.message) : done()))) : done();
    }
    if (path === "/api/coordinator/messages" && init?.method === "POST") { asked.push(JSON.parse(String(init.body))); return json(conversation()); }
    if (path === "/api/coordinator") return json(conversation());
    return problemResponse("not_found");
  });
  setConversationState({ conversation: conversation(), open: true, expanded: false, engaged: false, read: true, error: null });
  const view = render(<TestWorkspace data={data}><DirectRecovery />{children}<TaskActionSlot /><CoordinatorInput launch={{ next: { agent: 'claude', values: {} }, ready: false }} /><Toaster /></TestWorkspace>);
  // The coordinator's Run ends, and the server says what its messages did (`outcome`).
  return { view, asked, reports, fetcher, finish: async (outcome: CoordinatorResult) => { status = "succeeded"; result = outcome; await act(async () => { pending.splice(0).forEach(resolve => resolve(outcome)); }); await act(async () => { await useConversation.getState().refresh(); }); } };
}
/** The state form's own Send: the input beside it has a Send of its own. */
const sendReport = () => document.querySelector<HTMLButtonElement>("[data-inline-form] button[type=submit]")!;

test("popup composition-end Escape is ignored, while plain Escape later closes it and nothing is kept", async () => {
  const elapse = compositionClock();
  const data = reportData();
  render(<TestWorkspace data={data}><StateControl task={data.tasks[0]!} /></TestWorkspace>);
  fireEvent.click(screen.getByRole("button", { name: "Change state" }));
  const field = reportMemoField();
  fireEvent.change(field, { target: { value: "Typed report" } });
  fireEvent.compositionStart(field); fireEvent.compositionEnd(field);
  fireEvent.keyDown(field, { key: "Escape" });
  expect(useDialogStore.getState().dialog).toMatchObject({ form: "report" });
  elapse(50);
  fireEvent.keyDown(field, { key: "Escape" });
  await waitFor(() => expect(useDialogStore.getState().dialog).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Change state" }));
  expect(reportMemoField().value).toBe("");
});

test("on a phone the task's Done at the foot is labelled, while it awaits your review, and ready without a conversation input", () => {
  const data = sendbackData();
  const first = render(<TestWorkspace data={data}><TaskActionSlot /><TaskActions task={child(data)} phone /></TestWorkspace>);
  // Auto-swipe, then Change state to the left of Done, in the same row and the same round shape, each its mark alone;
  // on hover each says what it does, Change state and Done naming the task shown.
  const id = child(data).id;
  const row = [...document.querySelectorAll("[data-task-action-slot] button")].map(button => [button.textContent, button.getAttribute("aria-label"), button.getAttribute("title")]);
  expect(row).toEqual([["", "Auto-swipe", i18n.t("reader:nextQuestion.autoSwipe.hint")], ["", "Change state", `Change the state of ${id}`], ["", "Complete task", `Mark ${id} as done`]]);
  expect(document.querySelector("[data-task-action-slot] textarea, [data-task-action-slot] [contenteditable]")).toBeNull();
  expect(document.querySelector("[data-approve]")).toBeNull();
  // No input to send with: the press would go nowhere.
  expect((screen.getByRole("button", { name: "Complete task" }) as HTMLButtonElement).disabled).toBe(false);
  first.unmount();
  withInput(data, <TaskActions task={child(data)} phone />);
  expect((screen.getByRole("button", { name: "Complete task" }) as HTMLButtonElement).disabled).toBe(false);
  cleanup();
  // A question asked of you, or a task at work, has no ✔ even with a visible slot; its state can still be changed.
  for (const ball of [question, null]) {
    const other = screenData(tree({ tasks: [taskFixture({ state: "doing", ball })] }));
    render(<TestWorkspace data={other}><TaskActionSlot /><TaskActions task={other.tasks[0]!} phone /></TestWorkspace>);
    expect(document.querySelector("[data-task-done]")).toBeNull();
    expect(document.querySelector("[data-task-action-slot] [data-task-state]")).not.toBeNull();
    cleanup();
  }
});

test("on a computer the actions stand in the conversation's row with their words, as on a phone", () => {
  // Words stand only where the row has room for them (useRowWords measures it; jsdom has no widths): give it room.
  useTaskActionSlot.setState({ words: "all" });
  onTestFinished(() => useTaskActionSlot.setState({ words: "kept" }));
  const data = sendbackData();
  const view = render(<TestWorkspace data={data}><TaskActionSlot /><TaskActions task={child(data)} phone={false} /></TestWorkspace>);
  // The words a button shows: the pin keeps its other word laid out but hidden, so its width never changes.
  const shown = (button: Element) => { const copy = button.cloneNode(true) as Element;
    copy.querySelectorAll("[aria-hidden=true]").forEach(part => part.remove()); return copy.textContent; };
  const row = () => [...document.querySelectorAll("[data-task-action-slot] button")].map(shown);
  // Auto-swipe stands first while the task waits on you.
  expect(row()).toEqual(["Auto-swipe", "Change state", "Complete task"]);
  // At work: Change state alone. Finished: Continue alone; R still opens the state form, which stands unseen at the reader's foot.
  const working = screenData(tree({ tasks: [taskFixture({ state: "doing", ball: null })] }));
  view.rerender(<TestWorkspace data={working}><TaskActionSlot /><TaskActions task={working.tasks[0]!} phone={false} /></TestWorkspace>);
  expect(row()).toEqual(["Change state"]);
  view.rerender(<TestWorkspace data={data}><TaskActionSlot /><TaskActions task={{ ...child(data), state: "done" }} phone={false} /></TestWorkspace>);
  expect(row()).toEqual(["Continue"]);
  onTestFinished(() => { closeInput(); });
  act(() => openInput({ form: "report", taskId: child(data).id, answerCard: null }));
  expect(document.querySelector("[data-state-host] [data-state-anchor]")).not.toBeNull();
});

test("Done reads as accepted only for its own approval of the version shown, not for another report on the task", () => {
  const data = sendbackData(), task = child(data), key = intentKey(data.info.root, "task/report", task.id);
  const sent = (choice: string, hash: string) => act(() => useWriteIntentStore.setState({ unavailable: false, entries: { [key]: {
    status: "confirmed", operationId: `op-${choice}-${hash}`, transport: "receipt", payload: { task: task.id, expectedTaskHash: hash },
    draft: { choice, title: "", description: "" }, attempt: "a", at: new Date(0).toISOString() } } }));
  try {
    render(<TestWorkspace data={data}><TaskActionSlot /><TaskActions task={task} phone={false} /></TestWorkspace>);
    const done = () => screen.getByRole("button", { name: "Complete task" }) as HTMLButtonElement;
    // A hold accepted for this task (then taken back to review) leaves Done to press.
    sent("hold", task.hash);
    expect(done().disabled).toBe(false); expect(done().dataset.accepted).toBeUndefined();
    // Its own approval of this version reads as accepted; one of an earlier version does not.
    sent("approve", task.hash);
    expect(done().disabled).toBe(true); expect(done().dataset.accepted).toBe("true");
    sent("approve", "c".repeat(64));
    expect(done().disabled).toBe(false); expect(done().dataset.accepted).toBeUndefined();
  } finally { act(() => useWriteIntentStore.setState({ entries: {} })); }
});

test("✔ sends Review OK of the reviewed Run directly with the versions shown", async () => {
  const data = sendbackData();
  const { reports, fetcher } = withInput(data, <TaskActions task={child(data)} phone />);
  fireEvent.click(screen.getByRole("button", { name: "Complete task" }));
  // Done sends at once: no state form opens.
  expect(useDialogStore.getState().dialog).toBeNull();
  await waitFor(() => expect(reports).toHaveLength(1));
  // Its one line is the screen's; the intent carries the Run the review is about and the Task's and its responsible's
  // versions, as the screen showed them.
  expect(reports[0]).toMatchObject({ task: "T12", decision: "adopted", result: "RET1", expectedTaskHash: "b".repeat(64), expectedPlacementRevision: 3 });
  // The Task changes only when the coordinator writes it, quoting the user: the screen sends no Task write.
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === "POST").map(([url]) => String(url))).toEqual(["/api/commands/task/decide"]);
});

test("a ✔ the coordinator did not carry out (refused for an older version) brings its card back, with a notice to open it", async () => {
  const value = tree({ tasks: [awaiting("T1"), awaiting("T2")],
    home: homeFixture([{ taskId: "T1", section: "review" }, { taskId: "T2", section: "review" }]) });
  const data = screenData(value);
  act(() => useViewStore.getState().openTask("T1", { reader: true }));
  const { reports, finish } = withInput(data, <Reader mode="embedded" />, true);
  fireEvent.click(screen.getByRole("button", { name: "Complete task" }));
  // Serve holds it: its card leaves, and the reader is on the next question.
  await waitFor(() => expect(useViewStore.getState().selected).toBe("T2"));
  expect(reports.map(({ decision }) => decision)).toEqual(["adopted"]);
  // Nothing waits behind T2 while T1's ✔ is held (the questions the reader goes on to, as it reads them ahead).
  const ahead = () => upNext(useSitting.getState().order, ["T1", "T2"].filter(id => !data.tasks.some(task => task.id === id && submittedReaderTurn(useDraftStore.getState().entries, useWriteIntentStore.getState().entries, data.info.root, readerTurn(task)))), "T2");
  expect(ahead()).toEqual([]);
  // The server refused the approval: it carried an older version of T1.
  await finish({ writes: [], refused: [{ task: "T1", code: 'conflict', message: 'Task changed', retry: 'reread' }], automations: [] });
  await screen.findByRole("button", { name: "Open" });
  expect(useSitting.getState().departures["T1"]?.status()).toBe("conflict");
  // T1 waits again behind the question on screen.
  await waitFor(() => expect(ahead()).toEqual(["T1"]));
});

test("the state form offers only stateChoices, and saving writes that state directly with separate title and body", async () => {
  const held = [logEntry(), reported, logEntry({ id: "L3", kind: "reported", fromState: "waiting", toState: "held" })];
  for (const [task, names] of [
    [taskFixture({ state: "waiting", ball: review, log: [logEntry(), reported] }), ["Done", "On hold", "Stopped"]],
    // Held from its review: Restore leads back to the review.
    [taskFixture({ state: "held", baseState: "waiting", ball: review, log: held }), ["Done", "Remove hold (state: Awaiting review)", "Stopped"]],
    [taskFixture({ state: "doing", ball: question }), ["On hold", "Stopped"]],
    [taskFixture({ state: "doing" }), ["On hold", "Stopped"]],
    [taskFixture({ state: "done" }), ["On hold"]],
  ] as const) {
    const data = screenData(tree({ tasks: [task] }));
    withInput(data, reportPopup(data.tasks[0]!));
    expect(screen.queryAllByRole("radio").map((radio) => radio.textContent)).toEqual(names);
    expect(sendReport().disabled).toBe(false);
    cleanup(); closeInput();
  }
  const data = screenData(tree({ tasks: [taskFixture({ state: "waiting", ball: review, log: [logEntry(), reported] })] }));
  const { reports } = withInput(data, reportPopup(data.tasks[0]!));
  // A review's decision carries its explanation as the user's words.
  fireEvent.click(screen.getByRole("radio", { name: "On hold" }));
  fireEvent.change(reportMemoField(), { target: { value: "The acceptance cases all passed." } });
  fireEvent.click(screen.getByRole("radio", { name: "Done" }));
  fireEvent.click(sendReport());
  await waitFor(() => expect(reports).toHaveLength(1));
  expect(reports[0]).toMatchObject({ task: "T1", decision: "adopted", expectedTaskHash: "a".repeat(64),
    description: "The acceptance cases all passed." });
  expect(reports[0]).not.toHaveProperty("title");
  expect(useDialogStore.getState().dialog).toBeNull();
});

test.each(["", "  "])("the state form sends no report words for a blank memo (%j)", async memo => {
  const data = reportData();
  const { reports } = withInput(data, reportPopup(data.tasks[0]!));
  expect(reportMemoField().value).toBe("");
  if (memo) fireEvent.change(reportMemoField(), { target: { value: memo } });
  fireEvent.click(sendReport());
  await waitFor(() => expect(reports).toHaveLength(1));
  expect(reports[0]).toMatchObject({ task: "T1", state: "held" });
  expect(reports[0]).not.toHaveProperty("title");
  expect(reports[0]).not.toHaveProperty("description");
});

test("H holds the open task regardless of its ball; an already held task sends nothing", async () => {
  const asking = screenData(tree({ tasks: [taskFixture({ state: "doing", ball: question })] }));
  const { view, reports } = withInput(asking, <HoldKey task={asking.tasks[0]!} />);
  fireEvent.keyDown(document.body, { key: "h" });
  await waitFor(() => expect(reports).toHaveLength(1));
  expect(reports[0]).toMatchObject({ task: "T1", state: "held" });
  view.unmount();
  // Work with no question is held by the same user intent.
  const working = screenData(tree({ tasks: [taskFixture({ state: "doing", ball: { holder: "owner" } })] }));
  const other = withInput(working, <HoldKey task={working.tasks[0]!} />);
  fireEvent.keyDown(document.body, { key: "h" });
  await act(async () => {});
  expect(other.reports).toHaveLength(1);
  expect(other.reports[0]).toMatchObject({ task: "T1", state: "held" });
  other.view.unmount();
  const heldData = screenData(tree({ tasks: [taskFixture({ state: "held", log: [logEntry({ id: "Lheld", kind: "reported", fromState: "doing", toState: "held" })] })] }));
  const heldInput = withInput(heldData, <HoldKey task={heldData.tasks[0]!} />);
  fireEvent.keyDown(document.body, { key: "h" });
  await act(async () => {});
  expect(heldInput.reports).toEqual([]);
});

test("why the user's turn came is said by the ball: at the limit Continue, on a failure continue with the same AI or another, or Stop", async () => {
  const limit = userBall("limit", "K1", at, { count: 3 });
  const failed = userBall("failed", "F1", at);
  const blocked = userBall("blocked", "B1", at, { code: "too_deep" });
  for (const [ball, words, actions] of [
    [limit, i18n.t("ui:turn.reason.limit", { count: 3 }), ["continue"]],
    [failed, i18n.t("ui:turn.reason.failed"), ["retry", "switch", "stop"]],
    [blocked, i18n.t("ui:turn.reason.depth"), []],
  ] as const) {
    const data = screenData(tree({ tasks: [taskFixture({ state: "doing", ball })] }));
    const task = data.tasks[0]!;
    const { asked } = withInput(data, <TurnReason turn={reasonedTurn(task.ball)!} task={task} />);
    const reason = document.querySelector<HTMLElement>(`[data-turn-reason="${ball.holder === "user" ? ball.reason : ""}"]`)!;
    const buttons = [...reason.querySelectorAll<HTMLElement>("[data-turn-action]")];
    expect(buttons.map((button) => button.dataset.turnAction)).toEqual(actions);
    expect(reason.textContent).toBe([words, ...buttons.map((button) => button.textContent)].join(""));
    for (const button of buttons) {
      // A press goes once the input can send: one still on its way to serve holds the next.
      await waitFor(() => expect(useReaderSend.getState().post).not.toBeNull());
      fireEvent.click(button);
      await waitFor(() => expect(asked).toHaveLength(1));
      // The same unchanged Task turn has one fixed submission. Other actions cannot send a second one.
      expect((button as HTMLButtonElement).disabled).toBe(true);
    }
    expect(asked.map(({ intent, text }) => [intent?.action, text]))
      .toEqual(actions.slice(0,1).map((action) => [action, i18n.t(`reader:intent.${action}`, { id: "T1" })]));
    cleanup();
  }
});

test("Continue with another AI only puts its line in the input; Continue with the same AI then sends its own line", async () => {
  const data = screenData(tree({ tasks: [taskFixture({ state: "error", ball: userBall("failed", "F1", at) })] }));
  const task = data.tasks[0]!;
  const { asked } = withInput(data, <TurnReason turn={reasonedTurn(task.ball)!} task={task} />);
  await waitFor(() => expect(useReaderSend.getState().post).not.toBeNull());
  const button = (action: string) => document.querySelector<HTMLButtonElement>(`[data-turn-action="${action}"]`)!;
  fireEvent.click(button("switch"));
  const field = screen.getByRole("textbox", { name: "Message the coordinator" });
  await waitFor(() => expect(field.textContent).toContain(i18n.t("reader:intent.switch")));
  await act(async () => {});
  expect(asked).toEqual([]);
  // The line is already there: a second press would add nothing.
  expect(button("switch").disabled).toBe(true);
  fireEvent.click(button("retry"));
  await waitFor(() => expect(asked).toHaveLength(1));
  expect([asked[0]!.intent?.action, asked[0]!.text]).toEqual(["retry", i18n.t("reader:intent.retry", { id: "T1" })]);
  expect(field.textContent).toContain(i18n.t("reader:intent.switch"));
});

test("TurnReason Stop reports directly with the displayed task version and no coordinator message", async () => {
  const data = screenData(tree({ tasks: [taskFixture({ state: "error", ball: userBall("failed", "F1", at) })] }));
  const task = data.tasks[0]!;
  const { asked, reports } = withInput(data, <TurnReason turn={reasonedTurn(task.ball)!} task={task} />);
  fireEvent.click(document.querySelector<HTMLElement>('[data-turn-action="stop"]')!);
  await waitFor(() => expect(reports).toHaveLength(1));
  expect(reports[0]).toMatchObject({ task: task.id, state: "stopped", expectedTaskHash: task.hash });
  expect(reports[0]).not.toHaveProperty("aboutRun");
  expect(asked).toEqual([]);
});

test.each(["offline", "read-only"])("%s blocks sending and the inline frame refuses programmatic submission", async (reason) => {
  const data = screenData(tree({ tasks: [awaiting()], writable: reason !== "read-only" }));
  useConnection.setState({ offline: reason === "offline" });
  const task = data.tasks[0]!;
  useViewStore.getState().openReader(task.id);
  const { view, fetcher } = withInput(data, <Reader mode="embedded" />);
  // The reader's direct ✔ shares the workspace's write availability.
  const names = ["Complete task"];
  const buttons = screen.getAllByRole("button").filter((button) => names.includes(button.textContent?.trim() ?? "") || names.includes(button.getAttribute("aria-label") ?? ""));
  expect(buttons.length).toBe(names.length);
  buttons.forEach((button) => expect((button as HTMLButtonElement).disabled).toBe(true));
  // The state control is the entry of State and report (the reader's form, opened from R).
  view.unmount();
  render(<TestWorkspace data={data}><StateControl task={task} /></TestWorkspace>);
  expect((screen.getByRole("button", { name: /Change state$/ }) as HTMLButtonElement).disabled).toBe(reason === 'read-only');
  cleanup();
  fetcher.mockClear();
  render(<TestWorkspace data={data}>{reportPopup(task)}</TestWorkspace>);
  fireEvent.change(reportMemoField(), { target: { value: "Cannot send" } });
  await act(async () => fireEvent.submit(reportMemoField().closest("form")!));
  expect(fetcher).not.toHaveBeenCalled(); expect(submit("Update").disabled).toBe(true);
});

/** A list row's title with its keys, as the tree draws it. */
function RowTitle({ task }: { task: Task }) {
  const keys = useTitleKeys(task);
  return <button type="button" onKeyDown={keys}>{task.title}</button>;
}

test("title keys respect active responsible runs and offline sends; C makes no Task anywhere", async () => {
  vi.spyOn(globalThis, "fetch");
  const runtime: PlacementDTO["runtime"] = { displayState: "idle", reason: null, sourceRunIds: [], runningCount: 0,
    queuedCount: 0, since: null };
  const placement = (id: string, taskId: string, headRunId: string | null, running: boolean): PlacementDTO => ({ id, taskId, agentId: `A-${id}`,
    profileKey: "codex", responsible: true, active: true, revision: 1, startedAt: at, endedAt: null, headRunId,
    runtime: running ? { ...runtime, displayState: "running", sourceRunIds: [headRunId!], runningCount: 1, since: at } : runtime });
  const data = screenData(tree({ tasks: [dto(), dto({ id: "T7", state: "done" }), dto({ id: "T8" }), dto({ id: "T9" })],
    placements: [placement("P1", "T1", null, false), placement("P8", "T8", "R8", true)],
    runs: [run("R8", { taskId: "T8", placementId: "P8", state: "running", endedAt: null })] }));
  const task = (id: string) => data.tasks.find((each) => each.id === id)!;
  const press = (id: string, key: string) => {
    cleanup(); act(() => useDialogStore.setState({ dialog: null }));
    render(<TestWorkspace data={data}><RowTitle task={task(id)} /></TestWorkspace>);
    fireEvent.keyDown(screen.getByRole("button", { name: task(id).title }), { key });
    return useDialogStore.getState().dialog;
  };
  expect(press("T8", "a")).toBeNull();
  expect(press("T1", "a")).toMatchObject({ form: "responsible", taskId: "T1" });
  // The screen makes no Task: a Task is asked of the coordinator, under a project or a task alike.
  expect(press("P100", "c")).toBeNull();
  expect(press("T1", "c")).toBeNull();

  useConnection.setState({ offline: true });
  for (const key of ["a", "e", "m"]) expect(press("T1", key)).toBeNull();
  expect(press('T1', 'r')).toMatchObject({ form: 'report', taskId: 'T1' });
  expect(fetch).not.toHaveBeenCalled();
});

test('report openers stay available while reconnecting, but sending and unavailable targets stay protected', async () => {
  const data = reportData(), task = data.tasks[0]!;
  const { reports } = withInput(data, <TaskActions task={task} phone={false} />);
  const opener = screen.getByRole('button', { name: 'Change state' }) as HTMLButtonElement;
  expect(opener.disabled).toBe(false);
  await act(async () => { useConnection.setState({ state: 'connecting', offline: true }); });
  expect(screen.getByRole('button', { name: 'Change state' })).toBe(opener);
  expect(opener.disabled).toBe(false);
  fireEvent.click(opener);
  // The state form stands at the reader's foot once opened; its own opener stays available too.
  const anchor = document.querySelector<HTMLButtonElement>('[data-state-anchor]')!;
  expect(anchor.disabled).toBe(false);
  fireEvent.change(reportMemoField(), { target: { value: 'Prepared while reconnecting' } });
  await waitFor(() => expect(submit('Update').disabled).toBe(true), { timeout: 2000 });
  await act(async () => { fireEvent.submit(reportMemoField().closest('form')!); });
  expect(reports).toEqual([]);
  await act(async () => { useConnection.setState({ state: 'live', offline: false }); });
  await waitFor(() => expect(submit('Update').disabled).toBe(false));
  fireEvent.click(submit('Update'));
  await waitFor(() => expect(reports).toHaveLength(1));
  expect(reports[0]).toMatchObject({ task: task.id, expectedTaskHash: task.hash, description: 'Prepared while reconnecting' });
  await act(async () => {
    const query = readQuery(queryClient, resources.taskView(data.info.root, task.id).queryKey)!;
    refuseRead(query, readIndex(queryClient)); query.setState({});
  });
  await waitFor(() => expect(opener.disabled).toBe(true));
  expect(anchor.disabled).toBe(true);
});

test('a second press on Change state closes its form', async () => {
  const data = reportData(), task = data.tasks[0]!;
  withInput(data, <TaskActions task={task} phone={false} />);
  const opener = screen.getByRole('button', { name: 'Change state' });
  fireEvent.click(opener);
  expect(opener.getAttribute('aria-expanded')).toBe('true');
  await act(async () => { fireEvent.click(opener); });
  expect(useDialogStore.getState().dialog).toBeNull();
  expect(opener.getAttribute('aria-expanded')).toBe('false');
});

test("the reader state control opens the report and keeps the state visible", () => {
  vi.spyOn(globalThis, "fetch");
  const data = screenData(tree({ tasks: [dto({ state: "waiting", log: [logEntry({ toState: "waiting" })] })] }));
  const task = data.tasks[0]!;
  render(<TestWorkspace data={data}><StateControl task={task} /></TestWorkspace>);
  const button = screen.getByRole("button", { name: "Change state" });
  expect(button.textContent).toBe("Change state");
  fireEvent.click(button);
  expect(useDialogStore.getState().dialog).toEqual({ kind: "input", form: "report", taskId: "T1", answerCard: null });
  expect(screen.getByRole("radiogroup", { name: "Change state" })).toBeTruthy();
});

test('Done needs a displayed row and is absent for ended tasks even with a stale review ball', () => {
  const data = sendbackData();
  const task = child(data);
  const view = render(<TestWorkspace data={data}><TaskActions task={task} phone /></TestWorkspace>);
  expect(document.querySelector('[data-task-done]')).toBeNull();
  for (const state of ['done', 'stopped'] as const) {
    view.rerender(<TestWorkspace data={data}><TaskActionSlot /><TaskActions task={{ ...task, state }} phone /></TestWorkspace>);
    expect(document.querySelector('[data-task-done]')).toBeNull();
  }
});

test('a submitted reader turn disables its state form while another Task remains actionable', async()=>{
 const data=screenData(tree({tasks:[awaiting('T1'),awaiting('T2')],home:homeFixture([{taskId:'T1',section:'review'},{taskId:'T2',section:'review'}])}));
 act(()=>useViewStore.getState().openTask('T1',{reader:true}));
 const {reports}=withInput(data,<Reader mode="embedded"/>);
 fireEvent.click(screen.getByRole('button',{name:'Complete task'}));
 await waitFor(()=>expect(useViewStore.getState().selected).toBe('T2'));
 await waitFor(()=>expect(reports).toHaveLength(1));
 act(()=>useViewStore.getState().openTask('T1',{reader:true}));
 act(()=>openInput({form:'report',taskId:'T1',answerCard:useSitting.getState().card}));
 expect(sendReport().disabled).toBe(true);
 for(const radio of screen.getAllByRole('radio'))expect((radio as HTMLInputElement).disabled).toBe(true);
 act(()=>{closeInput();useViewStore.getState().openTask('T2',{reader:true});});
 await waitFor(()=>expect((screen.getByRole('button',{name:'Complete task'}) as HTMLButtonElement).disabled).toBe(false));
 expect(reports).toHaveLength(1);
});

test('a persisted submission disables the original failure actions but not another Task', async()=>{
 const data=screenData(tree({tasks:[taskFixture({id:'T1',state:'waiting',ball:userBall('failed','L1',at)}),taskFixture({id:'T2',state:'waiting',ball:userBall('failed','L2',at)})]}));
 const task=data.tasks[0]!,other=data.tasks[1]!,id=crypto.randomUUID();
 freeze(data.info.root,{conversationId:'c1',text:'Retry T1',attachments:[],intent:{task:'T1',action:'retry'}},{requestId:id,doc:JSON.stringify(textDocument('Retry T1'))},undefined,[{...readerTurn(task),kind:'intent',title:task.title,answer:'send',expectedWrites:[]}]);
 withInput(data,<><TurnReason turn={reasonedTurn(task.ball)!} task={task}/><TurnReason turn={reasonedTurn(other.ball)!} task={other}/></>);
 const retry=screen.getAllByRole('button',{name:'Continue with the same AI'}),another=screen.getAllByRole('button',{name:'Continue with another AI'}),stop=screen.getAllByRole('button',{name:'Stop'});
 expect((retry[0] as HTMLButtonElement).disabled).toBe(true);expect((another[0] as HTMLButtonElement).disabled).toBe(true);expect((stop[0] as HTMLButtonElement).disabled).toBe(true);
 await waitFor(()=>expect((retry[1] as HTMLButtonElement).disabled).toBe(false));expect((stop[1] as HTMLButtonElement).disabled).toBe(false);
});
