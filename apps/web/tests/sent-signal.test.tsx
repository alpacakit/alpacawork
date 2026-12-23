import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { answerOnItsWay, messageTasks, reachedTasks } from "../src/domain/handed-over";
import { sendSignal, signalPlace, spokenFrom } from "../src/features/inbox/send-signal";
import type { Task } from "../src/data/types";

test("a message reaches the tasks it answers, presses, labels or writes of, and the one made for it, each once", () => {
  const sent = "2026-10-29T03:00:00.000Z";
  const task = (id: string, createdByMessage?: string) => ({ id, createdByMessage }) as Task;
  const tasks = [task("T1"), task("T2"), task("T3"), task("T4"), task("T5"), task("T6", "m2")];
  const answer = { id: "m1", at: sent, ...messageTasks({ ask: "T1（One） 1-A T3（Three） and `T4`", answers: [{ task: "T1" }] }) };
  const press = { id: "m2", at: sent, ...messageTasks({ ask: "Go on with T1", intent: { task: "T2" } }) };
  expect(reachedTasks([answer, press], tasks).map(reach => [reach.message, reach.task, reach.made])).toEqual([
    ["m1", "T1", false], ["m2", "T1", false], ["m2", "T2", false], ["m1", "T3", false], ["m2", "T6", true],
  ]);
});

test("an answer is on its way until each task it answers has moved, or had a question answered, since it was sent", () => {
  const before = "2026-10-29T02:59:00.000Z", sent = "2026-10-29T03:00:00.000Z", after = "2026-10-29T03:00:05.000Z";
  const task = (id: string, ...stateLog: object[]) => [id, { id, state: "doing", stateLog }] as [string, Task];
  const began = { kind: "reported", toState: "doing", at: before };
  const tasks = new Map([task("T1", began), task("T2", { ...began, at: after }), task("T3", began, { kind: "answered", toState: null, at: after })]);
  const answer = (...ids: string[]) => answerOnItsWay({ at: sent, ask: "1-A", answers: ids.map(id => ({ task: id })) }, tasks);
  expect([answer("T1", "T3"), answer("T2", "T3")]).toEqual([true, false]);
  expect(answerOnItsWay({ at: sent, ask: "How is T1?" }, tasks)).toBe(false);
});

beforeEach(() => {
  vi.useFakeTimers();
  document.elementFromPoint = () => null;
});
afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
  delete (document as Partial<Document>).elementFromPoint;
  delete (document as Partial<Document>).getAnimations;
});

test("in the open conversation a task just made is spoken of from its own line, while that line is in sight", () => {
  document.body.innerHTML = '<div data-coordinator-panel><p data-handoff-live="T1"></p><p data-handoff-live="T2"></p><textarea data-one-input></textarea></div>';
  const line = document.querySelector('[data-handoff-live="T2"]')!;
  line.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 20 }) as DOMRect;
  expect(spokenFrom("T2")).toBe(document.querySelector("textarea"));
  document.elementFromPoint = () => line;
  expect(spokenFrom("T2")).toBe(line);
});

test("words for a task in the folded rest of In progress arrive at the button over it", () => {
  document.body.innerHTML = '<div><div data-inbox-doing-body><p data-row="T1"></p><button data-inbox-doing-rest></button></div></div>';
  const list = document.body.firstElementChild as HTMLElement;
  expect(signalPlace(list, "T1", "doing")).toBe(list.querySelector("p"));
  expect(signalPlace(list, "T6", "doing")).toBe(list.querySelector("button"));
});

test("a signal whose place is still being uncovered arrives as that ends, with nothing else changing", async () => {
  document.body.innerHTML = '<ul><li data-row="T1"></li></ul>';
  const row = document.querySelector<HTMLElement>("li")!, arrived = vi.fn();
  row.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 40 }) as DOMRect;
  let shown = false, uncovered!: () => void;
  const reveal = { playState: "running", finished: new Promise<void>(resolve => { uncovered = resolve; }), effect: { target: row,
    getKeyframes: () => [{ clipPath: "inset(0 0 40px 0)" }], getComputedTiming: () => ({ endTime: 200 }) } };
  document.elementFromPoint = () => shown ? row : null;
  document.getAnimations = () => shown ? [] : [reveal as unknown as Animation];
  sendSignal(() => row, () => null, "blue", false, arrived);
  await vi.advanceTimersByTimeAsync(20);
  shown = true;
  uncovered();
  await vi.advanceTimersByTimeAsync(20);
  expect(arrived).toHaveBeenCalledWith(row);
});

test("a new row's words are held back for its dot only briefly, and shown again however the wait ends", () => {
  document.body.innerHTML = '<ul><li data-row="T1"><div data-row-label>Title</div></li></ul>';
  const row = document.querySelector<HTMLElement>("li")!, held = vi.fn();
  Object.assign(row.firstElementChild!, { animate: () => ({ cancel: held }) });
  sendSignal(() => row, () => null, "blue", true, () => {}).cancel();
  expect(held).toHaveBeenCalledTimes(1);
  const arrived = vi.fn();
  sendSignal(() => row, () => null, "blue", true, arrived);
  vi.advanceTimersByTime(1000);
  expect(held).toHaveBeenCalledTimes(2);
  expect(arrived).not.toHaveBeenCalled();
  vi.advanceTimersByTime(7000);
  expect(held).toHaveBeenCalledTimes(2);
  expect(arrived).toHaveBeenCalledWith(null);
});
