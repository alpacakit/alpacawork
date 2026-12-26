import { draftKey, updateDraft, useDraftStore } from '../src/features/forms/draft-store';
import { cancelOutgoing, freeze, returnReaderSubmission, outgoingKey, reconcileOutbox } from '../src/features/coordinator/editor/outbox';
import { readerTurn } from '../src/features/reader/submission';
import { served, snapshotJson, SERVED } from './conversation-fixture';
import { setConversationState } from './conversation-fixture';
import { useDirectWriteRecovery } from '../src/features/reader/recovery';
import * as departureMotion from '../src/features/reader/departure';
import { textDocument } from '../src/features/coordinator/editor/document';
import { openInput } from '../src/state/open-input';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { userTurn } from "@alpacawork/contract";
import { isFinished } from "@alpacawork/contract/branch";
import { Reader } from "../src/features/reader/Reader";
import { TaskActionSlot } from "../src/features/coordinator/task-action-slot";
import { CoordinatorInput } from "../src/features/coordinator/CoordinatorInput";
import { TestCoordinatorCard } from "./coordinator-card-fixture";
import { changeInputDraft, currentInputDraftDocument, useInputDraftKey } from "../src/features/coordinator/editor/draft";
import { inlines } from "../src/features/coordinator/editor/document";
import { useTitleKeys } from "../src/features/forms/title-keys";
import type { Task } from "../src/data/types";
import { Toaster } from "../src/components/ui/toaster";
import { notify, useToasts } from "../src/lib/notify";
import { acceptedInReader, projectDepartures, upNext, useSitting, useReaderShelf, useShowCard, type Answer } from "../src/features/reader/next-question";
import { duration } from "../src/lib/motion";
import type { ReaderCard } from "../src/features/reader/next-question";
import { useViewStore } from "../src/state/view-store";
import { queryClient } from "../src/data/query-client";
import { TestWorkspace, homeFixture, dto, headOf, logEntry, screenData, taskFixture, tree, userBall, type TaskFixture } from "./fixtures";

import { problemResponse } from "./problem";

/**
 * Answering the question the reader shows sends its card off stamped and goes on to the next question
 * waiting on the reader. A press goes to the coordinator; its card leaves once serve holds the message, and what the
 * coordinator then did decides whether it was answered (the Task moved on) or comes back (it did not).
 */
const confirmedAnswers = () => Object.entries(useSitting.getState().departures).filter(([, each]) => each.status() === "confirmed").map(([id]) => id);

beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });

type Animation = { target: Element; keyframes: Keyframe[]; options?: number | KeyframeAnimationOptions };
let animations: Animation[] = [];
const reduce = (on: boolean) => {
  const original = window.matchMedia;
  window.matchMedia = ((query: string) => ({ ...original(query), matches: on && query.includes("reduce") })) as typeof window.matchMedia;
  return () => { window.matchMedia = original; };
};
beforeEach(() => {
  // These deck tests keep mock animations unresolved to inspect them; gesture shielding has dedicated unit/e2e coverage.
  vi.spyOn(departureMotion, 'readerActionsHeld').mockReturnValue(false);
  animations = [];
  outcome = carried;
  useSitting.setState({ order: [], sent: null, emptied: null });
  Element.prototype.animate = function (this: Element, keyframes: Keyframe[] | PropertyIndexedKeyframes | null, options?: number | KeyframeAnimationOptions) {
    animations.push({ target: this, keyframes: keyframes as Keyframe[], options });
    // The flight is held until the test lets it end, so the copy can be looked at while it flies.
    return { finished: new Promise(() => {}), pause() {}, play() {}, cancel() {} } as unknown as Animation & globalThis.Animation;
  } as typeof Element.prototype.animate;
});
afterEach(() => {
  // The notices live in one store for the page: a failure's notice must not stay for the next case.
  for (const toast of useToasts.getState().toasts) notify.dismiss(toast.id);
  cleanup(); queryClient.clear(); vi.restoreAllMocks();
  useViewStore.getState().closeReader();
  // A held flight is over with its page; the next case starts with none.
  window.dispatchEvent(new Event("pagehide"));
  // Held flights never end here, so neither does a closed reader's copy going (lib/motion.ts leave).
  for (const copy of document.querySelectorAll<HTMLElement>("[data-flying-card], [data-still-copy]")) {
    let outer = copy;
    const into = copy.closest("[data-page]") ?? document.body;
    while (outer.parentElement && outer.parentElement !== into) outer = outer.parentElement;
    outer.remove();
  }
});

const time = (ago: number) => `2026-09-24T09:${String(59 - ago).padStart(2, "0")}:00Z`;
/** A Task the user asked for, waiting on their review since that many minutes ago: that turn is told apart by its own key. */
const waits = (id: string, minute: number) => taskFixture({ id, title: `Question ${id}`, userRequested: true, state: "waiting",
  log: [logEntry({ userRequested: true }), logEntry({ id: "L2", kind: "reported", at: time(minute), fromState: "doing", toState: "waiting" })],
  ball: userBall("review", `${id}@${minute}`, time(minute), {}) });
const finished = ({ task }: TaskFixture) => taskFixture({ ...task, state: "done" });
const turnAt = ({ ball }: TaskFixture) => userTurn(ball ?? null)?.at ?? "";
/**
 * The screen as the server sends it: what waits on the user in Your turn, the latest first; the rest at work or
 * finished.
 */
const screenOf = (tasks: TaskFixture[]) => screenData(tree({ tasks, home: homeFixture([
  ...tasks.filter(({ ball }) => !ball).map(({ task }) => ({ taskId: task.id, section: isFinished(task.state) ? "done" as const : "doing" as const })),
  ...tasks.filter(({ ball }) => ball).sort((a, b) => turnAt(b).localeCompare(turnAt(a))).map(({ task }) => ({ taskId: task.id, section: "review" as const })),
]) }));

/**
 * What the server says a message did once the coordinator's work is over: by default, its command wrote its record on
 * the Task it was about (✔ the OK of the Run it was about, Continue/Retry the request taken in, Hold/Stop a report to
 * held or stopped).
 */
const carried = true, refused = false;
let outcome = carried;
type Report = { task: string; state: string; opId: string; title: string; description: string };
let asked: Report[] = [];
let pending: (() => void)[] = [];
function Recovery() { useDirectWriteRecovery(); return null; }
/** Actual direct report responses stay pending until the test releases them. No coordinator message is fabricated. */
function serve() {
  asked = []; pending = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const path = String(url);
    if ((path === '/api/commands/task/report' || path === '/api/commands/task/decide') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Report & { decision?: string };
      // Accepting a result awaiting review goes to task/decide; it ends the task as done.
      const input = body.decision === 'adopted' ? { ...body, state: 'done' } : body;
      asked.push(input);
      return new Promise<Response>(resolve => pending.push(() => resolve(outcome
        ? new Response(snapshotJson({ task: { ...headOf(dto({ id: input.task })), state: input.state }, outcome: { kind: 'recorded' } }))
        : problemResponse('conflict', 'Task changed'))));
    }
    if (String(url) === '/api/coordinator') return new Response(snapshotJson({ id: 'c1', turns: [], admitted: {}, cancelled: [], nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false }));
    return problemResponse('not_found');
  });
  setConversationState({ conversation: { id: 'c1', turns: [], admitted: {}, cancelled: [], nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false }, open: false, expanded: false, error: null });
}
const contents = <><Recovery /><TaskActionSlot /><Reader mode="embedded" /><CoordinatorInput launch={{ next: { agent: 'claude', values: {} }, ready: false }} /><Toaster /></>;
let shownData: ReturnType<typeof screenOf>;
function show(tasks: TaskFixture[], open: string) {
  serve();
  shownData = screenOf(tasks);
  act(() => useViewStore.getState().openTask(open, { reader: true }));
  const view = render(<TestWorkspace data={shownData}>{contents}</TestWorkspace>);
  return { view, data: shownData };
}
/** The server's next snapshot, drawn on the reader shown. */
function publish(view: ReturnType<typeof show>["view"], tasks: TaskFixture[]) {
  shownData = screenOf(tasks);
  view.rerender(<TestWorkspace data={shownData}>{contents}</TestWorkspace>);
}
/** The coordinator's work on every message is over: the conversation says so, with what each did. */
const finish = async () => { const responses = pending.splice(0); await act(async () => { responses.forEach(answer => answer()); }); };
const intents = () => asked.map(input => [input.task, input.state]);
const answeredInReader = (card: ReaderCard | null, id: string, ball: Task["ball"] | undefined, action: "approve" | "stop" | "hold") =>
  acceptedInReader(card, id, ball, { answer: action === "approve" ? "done" : action, id: crypto.randomUUID(), turn: userTurn(ball ?? null)!.key, admitted: () => true, status: () => "confirmed" });
const shown = () => useViewStore.getState().selected;
/** ✔ writes directly with no coordinator message. */
const approve = () => fireEvent.click(document.querySelector<HTMLElement>("[data-task-done]")!);
/** Stop from the reader's state form, which the card's R opens. */
const stop = () => {
  act(() => openInput({ form: "report", taskId: shown()!, answerCard: useSitting.getState().card }));
  fireEvent.click(screen.getByRole("radio", { name: "Stopped" }));
  fireEvent.click(document.querySelector<HTMLElement>("[role=dialog] button[type=submit]")!);
};
const flying = () => document.querySelector<HTMLElement>("[data-flying-card]");
/** How the answered card's copy goes. */
const flightOf = (card: Element) => animations.find(item => item.target === card)!;

test("the reader goes on through one automation's tasks before the rest, as the list groups them", () => {
  const data = screenOf([waits("T1", 1), waits("T2", 2), waits("T3", 3)]);
  for (const task of data.tasks) if (task.id !== "T2") task.madeBy = { automationId: "A4", name: "Updates", revision: 1, runNumber: 1 };
  let order: string[] = [];
  function Probe() { order = useReaderShelf(null, "review").waiting.map(task => task.id); return null; }
  const view = render(<TestWorkspace data={data}><Probe /></TestWorkspace>);
  expect(order).toEqual(["T1", "T3", "T2"]);
  // A failed task waits for the person in the same rows, and its place is its automation's row's.
  const [failed] = data.info.home;
  data.info.home = [...data.info.home.slice(1), { ...failed!, section: "error" }];
  data.tasks.find(task => task.id === "T1")!.movedAt = Date.parse(time(0));
  view.rerender(<TestWorkspace data={{ ...data }}><Probe /></TestWorkspace>);
  expect(order).toEqual(["T1", "T3", "T2"]);
});

// Ordinary typing must not redraw the reader; the shared shelf still follows fixed submissions.
test('reader shelf ignores editable drafts but follows submitted answer entries', async () => {
  const data = screenOf([waits('T1', 1)]), root = data.info.root;
  const key = draftKey(root, 'coordinator', 'c1');
  const values = { doc: JSON.stringify(textDocument('first words')), requestId: crypto.randomUUID() };
  useDraftStore.setState({ entries: { [key]: { status: 'editing', values } }, unavailable: false });
  let renders = 0, waiting: string[] = [];
  function Probe() {
    renders++;
    const shelf = useReaderShelf(null, 'review');
    waiting = shelf.waiting.map(task => task.id);
    useShowCard(null, 'review', false, shelf);
    return null;
  }
  render(<TestWorkspace data={data}><Probe /></TestWorkspace>);
  await act(async () => {});
  const initial = renders;
  act(() => { updateDraft(key, { values: { ...values, doc: JSON.stringify(textDocument('typing more words')) } }); });
  expect(renders).toBe(initial);
  // An outgoing answer in another workspace is also outside the shown reader.
  act(() => { freeze('/other-workspace', { conversationId: 'c1', text: 'other', attachments: [] },
    { ...values, requestId: crypto.randomUUID() }, undefined,
    [{ ...readerTurn(data.tasks[0]!), title: 'Other', kind: 'answer', answer: 'send', expectedWrites: null }]); });
  expect(renders).toBe(initial);
  const requestId = crypto.randomUUID();
  act(() => { freeze(root, { conversationId: 'c1', text: 'answer', attachments: [] },
    { ...values, requestId }, undefined,
    [{ ...readerTurn(data.tasks[0]!), title: 'Question', kind: 'answer', answer: 'send', expectedWrites: null }]); });
  expect(renders).toBeGreaterThan(initial);
  expect(waiting).toEqual([]);
  act(() => { reconcileOutbox(served({ id:'c1',nextLaunch: { agent: 'claude', values: {} },...SERVED,busy:false,cancelled:[],admitted:{},turns:[{
    id:requestId,at:new Date().toISOString(),ask:'answer',attachments:[],status:'succeeded',waiting:false,
    answer:null,seen:false,answeredAt:null,error:null,result:{writes:[],refused:[],automations:[]}
  }] }),root, null,true); });
  expect(useDraftStore.getState().entries[outgoingKey(root,requestId)]?.values.stage).toBe('settled');
  // The coordinator is done and the list still has the row: it waits for the person again.
  expect(waiting).toEqual(['T1']);
  act(() => { returnReaderSubmission(root, requestId, 'refused'); });
  expect(waiting).toEqual(['T1']);
  act(() => { cancelOutgoing(root, requestId, null); });
  expect(useDraftStore.getState().entries[outgoingKey(root, requestId)]).toBeUndefined();
  expect(waiting).toEqual(['T1']);
  cleanup();
  useDraftStore.setState({ entries: {}, unavailable: false });
});

test("the questions up next are those below the answered one, then those from the top; answered and gone ones are skipped", () => {
  expect(upNext(["T1", "T2", "T3"], ["T1", "T2", "T3"], "T2")).toEqual(["T3", "T1"]);
  expect(upNext(["T1", "T2", "T3"], ["T1", "T2", "T3"], "T3")).toEqual(["T1", "T2"]);
  expect(upNext(["T1", "T2", "T3"], ["T1", "T3"], "T1")).toEqual(["T3"]);
  // The answered task has already left the server's list: its place in the sitting still decides.
  expect(upNext(["T1", "T2", "T3"], ["T1", "T3"], "T2")).toEqual(["T3", "T1"]);
  // A question arriving after the operation captured its order follows that snapshot's remaining rows.
  expect(upNext(["T1", "T2"], ["T1", "T2", "T9"], "T2")).toEqual(["T9", "T1"]);
  // A task not in the order at all: from the top.
  expect(upNext(["T1", "T2"], ["T1", "T2"], "T7")).toEqual(["T1", "T2"]);
  expect(upNext(["T1"], ["T1"], "T1")).toEqual([]);
});

test('answering follows the updated home order while the reader stays open, then wraps and finishes', async () => {
  const { view } = show([1, 2, 3].map(at => waits(`T${at}`, at)), 'T2');
  // A live update turns the order around with newer turns of the others; the open card has not changed.
  const tasks = [3, 2, 1].map((ago, at) => waits(`T${at + 1}`, ago));
  const reordered = screenOf(tasks);
  view.rerender(<TestWorkspace data={reordered}>{contents}</TestWorkspace>);
  expect(shown()).toBe('T2');
  approve();
  await waitFor(() => expect(shown()).toBe('T1'));
  await finish();
  // The answered row leaves the list, and a new turn takes its actual place in it.
  const arriving = waits('T4', 4);
  const latest = screenOf([tasks[0]!, finished(tasks[1]!), tasks[2]!, arriving]);
  view.rerender(<TestWorkspace data={latest}>{contents}</TestWorkspace>);
  approve();
  await waitFor(() => expect(shown()).toBe('T4'));
  await finish();
  approve();
  await waitFor(() => expect(shown()).toBe('T3'));
  await finish();
  approve();
  await screen.findByText(i18n.t('reader:nextQuestion.allAnswered'));
  expect(shown()).toBe('T3');
});

for (const [state, expected] of [['settled', 'T2'], ['accepted', 'T3']] as const)
test(`Done goes on to ${expected} when the next row's earlier message is ${state}`, async () => {
  const { data } = show([1, 2, 3].map(at => waits(`T${at}`, at)), 'T1');
  const root = data.info.root, requestId = crypto.randomUUID();
  // Words sent on T2 before: once the coordinator has replied, T2 is still a waiting row of the list.
  act(() => {
    freeze(root, { conversationId: 'c1', text: 'a remark', attachments: [] }, { doc: JSON.stringify(textDocument('a remark')), requestId }, undefined,
      [{ ...readerTurn(data.tasks.find(task => task.id === 'T2')!), title: 'Question T2', kind: 'answer', answer: 'send', expectedWrites: null }]);
    const key = outgoingKey(root, requestId), entry = useDraftStore.getState().entries[key]!;
    updateDraft(key, { values: { ...entry.values, stage: state } });
  });
  approve();
  await waitFor(() => expect(shown()).not.toBe('T1'));
  expect(shown()).toBe(expected);
  cleanup();
  useDraftStore.setState({ entries: {}, unavailable: false });
});

test('a card answered on the way is not brought back while its row still waits, until the person opens a card by hand', async () => {
  const { data } = show([1, 2, 3].map(at => waits(`T${at}`, at)), 'T1');
  const answer = (id: string) => act(() => { answeredInReader(useSitting.getState().card, id, data.tasks.find(task => task.id === id)!.ball, 'approve'); });
  answer('T1');
  await waitFor(() => expect(shown()).toBe('T2'));
  // Opened by hand, the last row is followed by the top of the list again.
  act(() => useViewStore.getState().openTask('T3', { reader: true }));
  answer('T3');
  await waitFor(() => expect(shown()).toBe('T1'));
  answer('T1');
  await waitFor(() => expect(shown()).toBe('T2'));
  answer('T2');
  await waitFor(() => expect(useSitting.getState().emptied?.taskId).toBe('T2'));
});

test('a card whose row has left the list while it stays open goes on to the row that was below it', async () => {
  const tasks = [1, 2, 3, 4].map(at => waits(`T${at}`, at));
  const { view, data } = show(tasks, 'T2');
  // Handed over by a message sent on it: at work in the list, still the person's turn to the server. T3 leaves as well.
  const home = homeFixture([{ taskId: 'T2', section: 'doing' }, { taskId: 'T3', section: 'doing' }, { taskId: 'T1', section: 'review' }, { taskId: 'T4', section: 'review' }]);
  act(() => view.rerender(<TestWorkspace data={screenData(tree({ tasks, home }))}>{contents}</TestWorkspace>));
  expect(useSitting.getState()).toMatchObject({ order: ['T1', 'T2', 'T4'], waiting: ['T1', 'T4'] });
  act(() => { answeredInReader(useSitting.getState().card, 'T2', data.tasks.find(task => task.id === 'T2')!.ball, 'approve'); });
  await waitFor(() => expect(shown()).toBe('T4'));
});

test("✔ sends Review OK to the API; once locally saved the card is stamped and fades, and the reader is on the next question without a toast", async () => {
  show([waits("T1", 1), waits("T2", 2), waits("T3", 3)], "T1");
  approve();
  await waitFor(() => expect(shown()).toBe("T2"));
  expect(intents()).toEqual([["T1", "done"]]);
  // A step through the questions: the browser's history gets a step and no "back to" control is added.
  expect(useViewStore.getState().reader.turnSequence).toBe(true);
  const card = flying()!;
  expect(card.getAttribute("data-flying-card")).toBe("done");
  expect(card.closest('[aria-hidden="true"]')).not.toBeNull();
  expect(document.querySelector("[data-stamp]")!.textContent).toBe("Done");
  // It goes nowhere: it fades where it is, once its stamp is drawn and has rested.
  const flight = flightOf(card);
  expect(flight.keyframes).toEqual([{ opacity: 0 }]);
  expect((flight.options as KeyframeAnimationOptions).delay).toBeGreaterThanOrEqual(duration("stamp") + duration("base"));
  expect(document.querySelector("[data-toast]")).toBeNull();
});

test.each([
  ["the next waiting Task", [waits("T1", 1), waits("T2", 2)], "T2"],
  ["the card saying every turn is answered", [waits("T1", 1)], "T1"],
] as const)("Done moving the reader on to %s takes the finished Task's label off a draft holding only it", async (_, tasks, after) => {
  let key = "";
  function Draft() { key = useInputDraftKey(); return null; }
  serve();
  shownData = screenOf([...tasks]);
  useViewStore.setState({ navigationReady: true });
  act(() => useViewStore.getState().openTask("T1", { reader: true }));
  render(<TestWorkspace data={shownData}><Recovery /><TaskActionSlot /><Reader mode="embedded" /><TestCoordinatorCard /><Draft /><Toaster /></TestWorkspace>);
  const labels = () => inlines(currentInputDraftDocument(key)).flatMap(node => node.type === "taskLabel" ? [node.attrs.id] : []);
  await waitFor(() => expect(labels()).toEqual(["T1"]));
  // Words typed and taken away again: the draft is the person's, holding the label alone.
  act(() => { changeInputDraft(key, doc => ({ ...doc, content: [...doc.content, { type: "paragraph", content: [{ type: "text", text: "x" }] }] })); });
  act(() => { changeInputDraft(key, doc => ({ ...doc, content: doc.content.slice(0, -1) })); });
  approve();
  await waitFor(() => expect(shown()).toBe(after));
  await waitFor(() => expect(labels()).not.toContain("T1"));
});

test("a ✔ the server refused (an older version) keeps the successor and offers the task again", async () => {
  const tasks = [waits("T1", 1), waits("T2", 2)];
  show(tasks, "T1");
  // The coordinator was refused (an older version than the one shown).
  outcome = refused;
  approve();
  await waitFor(() => expect(shown()).toBe("T2"));
  await finish();
  await screen.findByRole("button", { name: "Open" });
  expect(confirmedAnswers()).toEqual([]);
});

const ring = () => document.querySelector<SVGElement>("[data-answered-ring]");
const fills = () => animations.filter(item => item.target.matches("[data-ring-piece]"));

test("the last admitted answer completes immediately while the HTTP result is pending, and its animation never restarts at confirmation", async () => {
  show([waits("T1", 1), taskFixture({ id: "T2", state: "doing" })], "T1");
  approve();
  await waitFor(() => expect(useSitting.getState().emptied?.taskId).toBe("T1"));
  await screen.findByText(i18n.t("reader:nextQuestion.allAnswered"));
  expect(confirmedAnswers()).toEqual([]);
  const before = fills().length;
  await finish();
  expect(fills()).toHaveLength(before);
  expect(confirmedAnswers()).toEqual(["T1"]);
  expect(shown()).toBe("T1");
  expect(flying()).toBeTruthy();
  expect(document.querySelector("[data-answered-count]")!.textContent).toBe("1 done");
  // One answer, one piece: it fills, then the tick draws and the ring settles; all after the stamp has gone.
  expect(ring()!.getAttribute("data-answered-ring")).toBe("1");
  expect(fills()).toHaveLength(1);
  expect(animations.some(item => item.target.matches("[data-answered-ring] path") && item.keyframes.at(-1)!.strokeDashoffset === 0)).toBe(true);
  expect(animations.some(item => item.target === ring() && item.keyframes.some(frame => frame.scale === 1.08))).toBe(true);
  const close = screen.getByRole("button", { name: i18n.t("reader:nextQuestion.close") });
  expect(document.activeElement).toBe(close);
  fireEvent.click(close);
  expect(useViewStore.getState().reader.open).toBe(false);
});

/** The reader on `last`, with the sitting at its end: `answered` were answered here, all with `kind`. */
function ended(answered: string[], kind: Answer = "done") {
  const last = answered.at(-1)!;
  show([waits(last, 1)], last);
  act(() => {
    useSitting.setState({ departures: Object.fromEntries(answered.map(id => [id, { answer: kind, id: null,
      turn: userTurn(waits(id, 1).ball ?? null)!.key, admitted: () => true, status: () => "confirmed" as const }])), emptied: { taskId: last, animate: true } });
    projectDepartures();
  });
}

test('an admitted last press that is refused later takes back completion and offers exactly one existing recovery entrance', async () => {
  show([waits('T1', 1)], 'T1');
  outcome = refused;
  approve();
  await screen.findByText(i18n.t('reader:nextQuestion.allAnswered'));
  expect(fills()).toHaveLength(1);
  await finish();
  await screen.findByRole('button', { name: 'Open' });
  expect(document.querySelectorAll('[data-toast]')).toHaveLength(1);
  expect(document.querySelector('[data-empty-deck]')).toBeNull();
  expect(useSitting.getState().emptied).toBeNull();
});

test("with reduced motion the stamp shows on a card that only fades, and a refusal does not shake", async () => {
  const restore = reduce(true);
  try {
    const tasks = [waits("T1", 1), waits("T2", 2)];
    show(tasks, "T1");
    approve();
    await waitFor(() => expect(shown()).toBe("T2"));
    const flight = flightOf(flying()!);
    expect(flight.keyframes.every(frame => frame.transform === undefined)).toBe(true);
    // The stamp does not grow either: it is there, fading in.
    const stamp = animations.find(item => item.target.matches("[data-stamp]"))!;
    expect(stamp.keyframes).toEqual([{ opacity: 0 }, { opacity: 1 }]);
    expect(flight.keyframes.map(frame => frame.opacity)).toEqual([0]);
  } finally { restore(); }
});

test("a question answered elsewhere leaves the reader where it is", () => {
  const tasks = [waits("T1", 1), waits("T2", 2)];
  const { view } = show(tasks, "T1");
  publish(view, [finished(tasks[0]!), tasks[1]!]);
  expect(shown()).toBe("T1");
  expect(useViewStore.getState().reader.open).toBe(true);
  expect(flying()).toBeNull();
});

test("Stop from the state form is an answer too: once serve holds it, the card is stamped Stop", async () => {
  show([waits("T1", 1), waits("T2", 2)], "T1");
  stop();
  await waitFor(() => expect(shown()).toBe("T2"));
  expect(intents()).toEqual([["T1", "stopped"]]);
  expect(flying()!.getAttribute("data-flying-card")).toBe("stop");
  expect(document.querySelector("[data-stamp]")!.textContent).toBe("Stop");
});

/** A list row's title with its keys (R opens the general state report), as the tree draws it. */
function RowTitle({ task }: { task: Task }) {
  const keys = useTitleKeys(task);
  return <button type="button" data-row-title={task.id} onKeyDown={keys}>{task.title}</button>;
}

/** R on a list row's title, then Done sent from the state form it opens in the reader. */
async function approveFromRow(id: string) {
  fireEvent.keyDown(document.querySelector<HTMLElement>(`[data-row-title="${id}"]`)!, { key: "r" });
  fireEvent.click(screen.getByRole("radio", { name: "Done" }));
  fireEvent.click(document.querySelector<HTMLElement>("[role=dialog] button[type=submit]")!);
  await waitFor(() => expect(asked).toHaveLength(1));
}

test("Review OK from a list row's state report on the task the reader shows answers its card, and the reader goes on", async () => {
  const { data } = show([waits("T1", 1), waits("T2", 2)], "T1");
  render(<TestWorkspace data={data}><RowTitle task={data.tasks.find(task => task.id === "T1")!} /></TestWorkspace>);
  await approveFromRow("T1");
  await waitFor(() => expect(shown()).toBe("T2"));
});

test("Review OK from a list row's state report on another task leaves the reader on the question it turned to", async () => {
  const { data } = show([waits("T1", 1), waits("T2", 2), waits("T3", 3)], "T1");
  render(<TestWorkspace data={data}><RowTitle task={data.tasks.find(task => task.id === "T2")!} /></TestWorkspace>);
  // Pressed while the reader showed T1: the form opens on T2 with no card of the reader's to answer.
  await approveFromRow("T2");
  expect(shown()).toBe("T2");
  expect(flying()).toBeNull();
});

test("serve's receipt that arrives after the reader was closed and opened again on the same task moves nothing", async () => {
  show([waits("T1", 1), waits("T2", 2)], "T1");
  approve();
  await waitFor(() => expect(asked).toHaveLength(1));
  act(() => useViewStore.getState().closeReader());
  act(() => useViewStore.getState().openTask("T1", { reader: true }));
  const copies = document.querySelectorAll("[data-flying-card]").length;
  await finish();
  expect(shown()).toBe("T1");
  expect(document.querySelectorAll("[data-flying-card]")).toHaveLength(copies);
});

test("a reply that arrives just after the reader turned to another task moves nothing", () => {
  const { data } = show([waits("T1", 1), waits("T2", 2), waits("T3", 3)], "T1");
  const card = useSitting.getState().card;
  // The reply lands in the same turn as the reader's move, before the reader has handed out the new task's card.
  act(() => {
    useViewStore.getState().openTask("T3", { reader: true });
    expect(answeredInReader(card, "T1", data.tasks.find(task => task.id === "T1")!.ball, "approve")).toBe(false);
  });
  expect(shown()).toBe("T3");
  expect(flying()).toBeNull();
});

test("closing immediately after admission keeps the reader closed while the decorative departure finishes", () => {
  const { data } = show([waits("T1", 1), waits("T2", 2)], "T1");
  act(() => {
    expect(answeredInReader(useSitting.getState().card, "T1", data.tasks.find(task => task.id === "T1")!.ball, "approve")).toBe(true);
    useViewStore.getState().closeReader();
  });
  expect(useViewStore.getState().reader.open).toBe(false);
  expect(flying()).toBeTruthy();
});

test("a reader taken apart before the answer's first frame is up has gone on all the same, and only once", async () => {
  const { view, data } = show([waits("T1", 1), waits("T2", 2), waits("T3", 3)], "T1");
  act(() => { answeredInReader(useSitting.getState().card, "T1", data.tasks.find(task => task.id === "T1")!.ball, "approve"); });
  expect(shown()).toBe("T1");
  // As turning a phone does: the desktop's layout takes the place of the whole reader.
  view.rerender(<TestWorkspace data={shownData}><Recovery /><TaskActionSlot /><Reader key="wide" mode="embedded" /><Toaster /></TestWorkspace>);
  expect(shown()).toBe("T2");
  await act(() => new Promise<void>(done => requestAnimationFrame(() => setTimeout(done))));
  expect(shown()).toBe("T2");
});

test("a shortcut pressed before the answer's first frame is up finds the next card already there", () => {
  const { data } = show([waits("T1", 1), waits("T2", 2), waits("T3", 3)], "T1");
  act(() => { answeredInReader(useSitting.getState().card, "T1", data.tasks.find(task => task.id === "T1")!.ball, "approve"); });
  act(() => { fireEvent.keyDown(document.body, { key: ",", ctrlKey: true }); });
  expect(shown()).toBe("T2");
});

test('opening a restored middle question by hand refreshes the order, including a task that was missing earlier', async () => {
  const tasks = [1, 2, 3, 4, 5].map(at => waits(`T${at}`, at));
  const { view } = show(tasks.filter(({ task }) => task.id !== 'T3'), 'T1');
  publish(view, tasks);
  act(() => useViewStore.getState().openTask('T3', { reader: true }));
  approve();
  await waitFor(() => expect(shown()).toBe('T4'));
});

test('a new waiting turn on an answered task joins behind the outstanding questions', async () => {
  const tasks = [waits('T1', 1), waits('T2', 2), waits('T3', 3)];
  const { view } = show(tasks, 'T1'); approve();
  await waitFor(() => expect(shown()).toBe('T2'));
  publish(view, [waits('T1', 5), tasks[1]!, tasks[2]!]);
  approve(); await waitFor(() => expect(shown()).toBe('T3'));
  approve(); await waitFor(() => expect(shown()).toBe('T1'));
});

test('a fresh question on the last answered task clears the all-answered result without moving the reader', async () => {
  const { view } = show([waits('T1', 1)], 'T1'); approve();
  await waitFor(() => expect(useSitting.getState().emptied?.taskId).toBe('T1'));
  await finish();
  await screen.findByText(i18n.t('reader:nextQuestion.allAnswered'));
  publish(view, [waits('T1', 5)]);
  await waitFor(() => expect(screen.queryByText(i18n.t('reader:nextQuestion.allAnswered'))).toBeNull());
  expect(shown()).toBe('T1');
});

// A new question arriving on the answered card, or the reader turned to another task first: either way that card goes.
for (const away of ['stays', 'turns'] as const) test(`answers after an all-answered result count afresh, not on top of what that result showed (${away})`, async () => {
  const first = waits('T1', 1), other = finished(waits('T9', 0));
  const { view } = show([first, other], 'T1'); approve();
  await finish();
  await screen.findByText(i18n.t('reader:nextQuestion.allAnswered'));
  if (away === 'turns') act(() => useViewStore.getState().openTask('T9', { reader: true }));
  publish(view, [finished(first), other, waits('T2', 5)]);
  await waitFor(() => expect(useSitting.getState().emptied).toBeNull());
  act(() => useViewStore.getState().openTask('T2', { reader: true }));
  await waitFor(() => expect(document.querySelector('[data-task-done]')).toBeTruthy());
  approve();
  await screen.findByText(i18n.t('reader:nextQuestion.allAnswered'));
  expect(document.querySelector('[data-answered-count]')!.textContent).toBe('1 done');
  expect(ring()!.getAttribute('data-answered-ring')).toBe('1');
});

 test('a refused answer resolved elsewhere cannot block completion of the remaining card', async () => {
  const tasks=[waits('T1',1),waits('T2',2)], {view}=show(tasks,'T1');
  approve(); await waitFor(()=>expect(shown()).toBe('T2'));
  outcome=refused; await finish();
  expect(useSitting.getState().departures.T1?.status()).toBe('conflict');
  publish(view,[finished(tasks[0]!),tasks[1]!]);
  await waitFor(()=>expect(useSitting.getState().departures.T1).toBeUndefined());
  outcome=carried; approve();
  await screen.findByText(i18n.t('reader:nextQuestion.allAnswered'));
  expect(document.querySelector('[data-answered-count]')!.textContent).toBe('1 done');
 });

test('cancelling completion restores the first failed card in bundle order', () => {
  ended(['T1','T2','T3']);
  act(()=>{
    useSitting.setState(state=>({order:['T2','T1','T3'],departures:{...state.departures,
      T1:{...state.departures.T1!,status:()=> 'refused'},T2:{...state.departures.T2!,status:()=> 'refused'}}}));
    projectDepartures();
  });
  expect(useViewStore.getState().selected).toBe('T2');
  expect(useSitting.getState().emptied).toBeNull();
});

test('a direct response preceding the home projection keeps the completed card and never invents a fresh turn', async () => {
  const first = waits('T1', 1);
  const { view } = show([first], 'T1');
  approve();
  await screen.findByText(i18n.t('reader:nextQuestion.allAnswered'));
  const opening = useSitting.getState().card;
  // A task write is newer than home: its row has no user turn, but home still lists the old review slot.
  const transitional = screenData(tree({ tasks: [finished(first)], home: homeFixture([{ taskId: 'T1', section: 'review' }]) }));
  view.rerender(<TestWorkspace data={transitional}>{contents}</TestWorkspace>);
  await screen.findByText(i18n.t('reader:nextQuestion.allAnswered'));
  expect(useSitting.getState().card).toBe(opening);
  expect(useSitting.getState().emptied?.taskId).toBe('T1');
  expect(fills()).toHaveLength(1);
});
