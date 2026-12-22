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
  expect(passedOn({ ask: "T1（One） 1-A and T3", answers: [{ task: "T1" }] })).toEqual({ kind: "answer", tasks: ["T1"] });
  expect(passedOn({ ask: "Go on with T3 in P1（Project）" })).toEqual({ kind: "instruction", tasks: ["T3"] });
  expect(passedOn({ ask: "Make a task" })).toBeNull();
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

test("a new row's words are held back for its dot and shown again however the wait ends", () => {
  document.body.innerHTML = '<ul><li data-row="T1"><div data-row-label>Title</div></li></ul>';
  const row = document.querySelector<HTMLElement>("li")!, held = vi.fn();
  Object.assign(row.firstElementChild!, { animate: () => ({ cancel: held }) });
  sendSignal(() => row, true, () => {}).cancel();
  expect(held).toHaveBeenCalledTimes(1);
  const arrived = vi.fn();
  sendSignal(() => row, true, arrived);
  vi.advanceTimersByTime(8000);
  expect(held).toHaveBeenCalledTimes(2);
  expect(arrived).toHaveBeenCalledWith(null);
});
