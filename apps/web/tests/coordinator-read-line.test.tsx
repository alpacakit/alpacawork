import { snapshotJson, SERVED, servedTurn } from './conversation-fixture';
import { setConversationState } from './conversation-fixture';
import { beforeAll, beforeEach, afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { TestCoordinatorCard } from "./coordinator-card-fixture";
import { useConversation } from "../src/features/coordinator/coordinator";
import { arrive, allRead, learn, opening, stand } from "../src/features/coordinator/read-boundary";
import type { CoordinatorConversation, CoordinatorTurn } from "../src/data/coordinator";
import { TestWorkspace, screenData } from "./fixtures";

const at = "2026-10-19T08:00:00.000Z";
const answered = (n: number, extra: Partial<CoordinatorTurn> = {}): CoordinatorTurn => servedTurn('conversation-1', { id: `turn-${n}`, at, ask: `Request ${n}`,
  attachments: [], status: "succeeded", waiting: false, answer: `Answer ${n}.`, answeredAt: at, seen: n <= 3, error: null, result: null, ...extra });
const conversation = (turns: CoordinatorTurn[]): CoordinatorConversation => ({ id: "conversation-1", nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false, admitted: {}, cancelled: [], turns });
const five = [1, 2, 3, 4, 5].map(n => answered(n));
/** E: the history's entrance; o/f: an open/folded exchange. */
const shape = () => [...document.querySelectorAll<HTMLElement>("[data-coordinator-thread] > li")]
  .map(row => row.dataset.earlier ? "E" : row.dataset.exchange === "open" ? "o" : "f").join("");
function show(turns: CoordinatorTurn[]) {
  vi.stubGlobal("fetch", vi.fn().mockImplementation((url: string, init?: RequestInit) => Promise.resolve(new Response(snapshotJson(url.endsWith("/read") ? JSON.parse(String(init?.body)) : useConversation.getState().conversation)))));
  setConversationState({ conversation: conversation(turns) });
  setConversationState({ open: true, expanded: true, opening: opening(turns) });
  render(<TestWorkspace><TestCoordinatorCard /></TestWorkspace>);
  // A person is at the page: only then does an open conversation read.
  fireEvent.pointerDown(document);
}
beforeAll(() => startI18n());
beforeEach(async () => { screenData(); await i18n.changeLanguage("en"); setConversationState(useConversation.getInitialState()); });
afterEach(async () => { await act(async () => {}); cleanup(); vi.unstubAllGlobals(); setConversationState(useConversation.getInitialState()); });

test("presentation chooses the latest sent exchange, excluding waiting and joined messages", () => {
  const turns = [answered(1, { seen: false }), answered(2, { seen: false }),
    answered(3, { status: 'queued', waiting: true, answeredAt: null }), answered(4, { status: 'joined' })];
  expect(opening(turns).latest).toBe('turn-2');
  expect(allRead(conversation(turns))).toBe(false);
});

test("an opening shows the latest reply not read yet, over a request sent after it, and still does once the press has read it", () => {
  const working = answered(5, { status: 'running', answer: null, answeredAt: null, seen: false });
  const pressed = opening([answered(3), answered(4), working], 1);
  expect(pressed).toMatchObject({ latest: 'turn-4', from: 'turn-4', replies: ['turn-4'] });
  expect(learn(pressed, [answered(3), answered(4, { seen: true }), working], 1, [])).toMatchObject({ latest: 'turn-4', from: 'turn-4', settled: true });
  // One that failed is a reply too.
  expect(opening([answered(3), answered(4, { status: 'failed', answer: null, error: 'exit' }), working], 1)).toMatchObject({ latest: 'turn-4', replies: ['turn-4'] });
  expect(opening([answered(3), answered(4, { seen: true }), working])).toMatchObject({ latest: 'turn-5', replies: [] });
});

test("a message drawn whole before its reply came is cut short only once the thread has come to it", () => {
  const joined = answered(5, { status: 'joined', into: 'turn-4', answer: null, answeredAt: null });
  const before = [answered(3), answered(4, { status: 'running', answer: null, answeredAt: null }), joined], now = answered(4, { seen: false });
  // Not drawn yet, what was said is short from its first drawing, joined to it or not.
  expect(learn(opening(before, 1), [answered(3), now, joined, answered(6, { seen: false })], 1, before)).toMatchObject({ replies: ['turn-6'], short: ['turn-6'] });
  expect(opening([now, joined]).short).toEqual(['turn-4', 'turn-5']);
  const known = learn(opening(before, 1), [answered(3), now, joined], 1, before);
  expect(known).toMatchObject({ replies: ['turn-4'], short: [] });
  // Of what was drawn whole, only the message the thread comes to is cut, not the one out of sight over it.
  expect(arrive(known, 'turn-5').short).toEqual(['turn-5']);
});

test("a reply that the press's own read brings is opened at without taking away what the press drew", async () => {
  const before = [answered(3), answered(4)];
  show(before);
  const drawn = document.querySelector('[data-coordinator-message="turn-4"]')!;
  const pressed = opening(before, 1), after = [...before, answered(5)];
  // Not once the person has moved.
  expect(learn(stand(pressed), after, 1, before)).toMatchObject({ latest: 'turn-4', replies: ['turn-4'] });
  act(() => setConversationState({ conversation: conversation(after), opening: learn({ ...pressed, id: useConversation.getState().opening!.id }, after, 1, before) }));
  expect(useConversation.getState().opening).toMatchObject({ latest: 'turn-5', from: 'turn-4' });
  expect(document.querySelector('[data-coordinator-message="turn-4"]')).toBe(drawn);
  expect(shape()).toBe('Eoo');
});

test("opening reads folded history without unfolding it; its entrance counts messages, read or not", async () => {
  show(five);
  expect(shape()).toBe('Eo');
  expect(document.querySelector('[data-earlier]')?.textContent).toContain('4 earlier messages');
  await waitFor(() => expect(useConversation.getState().read).toBe(true));
  expect(shape()).toBe('Eo');
  expect(document.querySelector('[data-earlier]')?.textContent).toContain('4 earlier messages');
  const calls = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/read'));
  expect(calls.flatMap(([, init]) => JSON.parse(String(init?.body)).seen)).toEqual(['turn-4', 'turn-5']);
});

test("revealing history removes its entrance, shows earlier exchanges and hands focus to the next operation without scrolling", async () => {
  show(five.map(turn => ({ ...turn, seen: true })));
  expect(shape()).toBe('Eo');
  const button = document.querySelector<HTMLButtonElement>('[data-earlier] button')!;
  const next = document.querySelector<HTMLButtonElement>('[data-coordinator-message="turn-5"] button')!;
  const focus = vi.spyOn(next, 'focus');
  button.focus();
  fireEvent.click(button);
  await act(async () => {});
  expect(document.querySelector('[data-earlier]')).toBeNull();
  expect(shape()).toBe('ffffo');
  expect([...document.querySelectorAll<HTMLElement>('[data-coordinator-message]')].map(row => row.dataset.coordinatorMessage))
    .toEqual(five.map(turn => turn.id));
  expect(document.activeElement).toBe(next);
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
});

test("arrivals stay shown while old history remains independently folded", async () => {
  show(five.map(turn => ({ ...turn, seen: true })));
  act(() => setConversationState({ conversation: conversation([...five.map(turn => ({ ...turn, seen: true })), answered(6)]) }));
  expect(shape()).toBe('Eoo');
  fireEvent.keyDown(document);
  await waitFor(() => expect(useConversation.getState().read).toBe(true));
});

test("opening the conversation again folds manually opened history", async () => {
  const animations = Object.getOwnPropertyDescriptor(Element.prototype, 'getAnimations');
  Object.defineProperty(Element.prototype, 'getAnimations', { configurable: true, value: () => [] });
  try {
    show(five.map(turn => ({ ...turn, seen: true })));
    fireEvent.click(document.querySelector('[data-earlier] button')!);
    expect(document.querySelector('[data-earlier]')).toBeNull();
    act(() => useConversation.getState().setExpanded(false));
    await act(async () => useConversation.getState().setExpanded(true));
    expect(shape()).toBe('Eo');
    expect(document.querySelector('[data-earlier]')?.getAttribute('data-earlier')).toBe('folded');
    expect(document.querySelector('[data-coordinator-turn]')?.getAttribute('data-coordinator-message')).toBe('turn-5');
  } finally {
    if (animations) Object.defineProperty(Element.prototype, 'getAnimations', animations);
    else Reflect.deleteProperty(Element.prototype, 'getAnimations');
  }
});

test('reopening after midnight refreshes message dates and still accepts a changed answer', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  // JSDOM has no running animations; this case keeps the real reopen path.
  const animations = Object.getOwnPropertyDescriptor(Element.prototype, 'getAnimations');
  Object.defineProperty(Element.prototype, 'getAnimations', { configurable: true, value: () => [] });
  try {
    vi.setSystemTime(new Date(at));
    const turn = answered(1, { seen: true });
    show([turn]);
    const clock = () => document.querySelector('[data-coordinator-answer-meta] time')?.textContent;
    const format = (withDate: boolean) => new Date(at).toLocaleString('en', { ...(withDate ? { month: 'numeric', day: 'numeric' } as const : {}), hour: '2-digit', minute: '2-digit', hour12: false });
    expect(clock()).toBe(format(false));
    act(() => useConversation.getState().setExpanded(false));
    vi.setSystemTime(new Date(Date.parse(at) + 24 * 60 * 60_000));
    await act(async () => useConversation.getState().setExpanded(true));
    expect(clock()).toBe(format(true));
    act(() => setConversationState({ conversation: conversation([{ ...turn, answer: 'The answer changed after reopening.' }]) }));
    expect(document.querySelector('[data-ask-answer]')?.textContent).toContain('The answer changed after reopening.');
  } finally {
    vi.useRealTimers();
    if (animations) Object.defineProperty(Element.prototype, 'getAnimations', animations);
    else Reflect.deleteProperty(Element.prototype, 'getAnimations');
  }
});
