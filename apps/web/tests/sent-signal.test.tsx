import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { messageTasks, passedOn, reachedTasks } from "../src/domain/handed-over";
import { sendSignal } from "../src/features/inbox/send-signal";
import type { Task } from "../src/data/types";

test("a message reaches the tasks it answers, presses, labels or writes of, and the one made for it, each once", () => {
  const sent = "2026-10-29T03:00:00.000Z";
  const task = (id: string, createdAt?: string) => ({ id, createdInChat: !!createdAt, createdAt }) as Task;
  const tasks = [task("T1"), task("T2"), task("T3"), task("T4"), task("T5"), task("T6", "2026-10-29T03:00:01.000Z")];
  const answer = { id: "m1", at: sent, ...messageTasks({ ask: "T1（One） 1-A T3（Three） and `T4`", answers: [{ task: "T1" }] }) };
  const press = { id: "m2", at: sent, ...messageTasks({ ask: "Go on with T1", intent: { task: "T2" } }) };
  expect(reachedTasks([answer, press], tasks).map(reach => [reach.message, reach.task, reach.made])).toEqual([
    ["m1", "T1", false], ["m2", "T1", false], ["m2", "T2", false], ["m1", "T3", false], ["m2", "T6", true],
  ]);
  expect(passedOn({ at: sent, ask: "T1（One） 1-A and T3", answers: [{ task: "T1" }] }, new Map(), null)).toEqual({ kind: "answer", tasks: ["T1"] });
  expect(passedOn({ at: sent, ask: "Go on with T3 in P1（Project）" }, new Map(), null)).toEqual({ kind: "message", tasks: ["T3"] });
  expect(passedOn({ at: sent, ask: "Make a task" }, new Map(), null)).toBeNull();
  // The task open needs no number when it is the only one.
  expect(passedOn({ at: sent, ask: "1-A", answers: [{ task: "T1" }] }, new Map(), "T1")).toEqual({ kind: "answer", tasks: [] });
  expect(passedOn({ at: sent, ask: "Go on with T3" }, new Map(), "T3")).toBeNull();
  expect(passedOn({ at: sent, ask: "Go on with T3" }, new Map(), "T1")).toEqual({ kind: "message", tasks: ["T3"] });
  expect(passedOn({ at: sent, ask: "1-A 2-B", answers: [{ task: "T1" }, { task: "T2" }] }, new Map(), "T1")).toEqual({ kind: "answer", tasks: ["T1", "T2"] });
});

test("a message is passed on until each task it is for has moved, or had a question answered, since it was sent", () => {
  const before = "2026-10-29T02:59:00.000Z", sent = "2026-10-29T03:00:00.000Z", after = "2026-10-29T03:00:05.000Z";
  const task = (id: string, ...stateLog: object[]) => [id, { id, state: "doing", stateLog }] as [string, Task];
  const began = { kind: "reported", toState: "doing", at: before };
  const tasks = new Map([task("T1", began), task("T2", { ...began, at: after }), task("T3", began, { kind: "answered", toState: null, at: after })]);
  expect(passedOn({ at: sent, ask: "How are T1, T2 and T3?" }, tasks, null)).toEqual({ kind: "message", tasks: ["T1"] });
  expect(passedOn({ at: sent, ask: "1-A", answers: [{ task: "T3" }] }, tasks, null)).toBeNull();
});

beforeEach(() => {
  vi.useFakeTimers();
  document.elementFromPoint = () => null;
});
afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
  delete (document as Partial<Document>).elementFromPoint;
});

test("a new row's words are held back for its dot only briefly, and shown again however the wait ends", () => {
  document.body.innerHTML = '<ul><li data-row="T1"><div data-row-label>Title</div></li></ul>';
  const row = document.querySelector<HTMLElement>("li")!, held = vi.fn();
  Object.assign(row.firstElementChild!, { animate: () => ({ cancel: held }) });
  sendSignal(() => row, true, () => {}).cancel();
  expect(held).toHaveBeenCalledTimes(1);
  const arrived = vi.fn();
  sendSignal(() => row, true, arrived);
  vi.advanceTimersByTime(1000);
  expect(held).toHaveBeenCalledTimes(2);
  expect(arrived).not.toHaveBeenCalled();
  vi.advanceTimersByTime(7000);
  expect(held).toHaveBeenCalledTimes(2);
  expect(arrived).toHaveBeenCalledWith(null);
});
