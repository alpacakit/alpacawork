import { expect, test } from "vitest";
import type { CoordinatorTurn } from "../src/data/coordinator";
import { handoffs, settled, unsent } from "../src/features/coordinator/handoff";

type Result = NonNullable<CoordinatorTurn["result"]>;
const turn = (id: string, result: Result | null, status: CoordinatorTurn["status"] = "succeeded") =>
  ({ id, status, result } as CoordinatorTurn);
const write = (task: string, kind: Result["writes"][number]["kind"], words?: string): Result["writes"][number] =>
  ({ task, record: `${task}-${kind}`, kind, toState: null, ...words ? { words } : {} });
const NONE = new Map();
const refusal = (task: string): Result["refused"][number] => ({ code: "conflict", message: "changed", retry: "reread", task });

test("a message is handed to each Task it wrote on, with what each was told; one with no writes is answered only", () => {
  const read = handoffs([
    turn("made", { writes: [write("T5", "created"), write("T5", "responsible_changed"), write("T5", "request_accepted", "Review the settings words.")], refused: [] }),
    turn("asked", { writes: [], refused: [] }),
  ], NONE);
  expect(read.get("made")).toEqual({ slips: [{ task: "T5", handed: true, words: "Review the settings words." }] });
  expect(read.get("asked")).toEqual({ slips: [] });
  expect(settled(read.get("made")!)).toBe(true);
  expect(settled(read.get("asked")!)).toBe(false);
  expect([unsent(read.get("made")!), unsent(read.get("asked")!)]).toEqual([false, true]);
});

test("a refusal stays to be sent again until a later message reaches that Task", () => {
  const before = handoffs([turn("tried", { writes: [], refused: [refusal("T4")] })], NONE);
  expect(before.get("tried")).toEqual({ slips: [{ task: "T4", handed: false, resent: false }] });
  const after = handoffs([turn("tried", { writes: [], refused: [refusal("T4")] }), turn("again", { writes: [write("T4", "request_accepted", "Accept it.")], refused: [] })], NONE);
  expect(after.get("tried")).toEqual({ slips: [{ task: "T4", handed: false, resent: true }] });
  expect([unsent(before.get("tried")!), unsent(after.get("tried")!)]).toEqual([true, false]);
  // A Task written on in the same message is handed, not refused; a turned-down write elsewhere keeps it unsettled.
  const mixed = handoffs([turn("both", { writes: [write("T1", "answered", "1-A")], refused: [refusal("T1"), refusal("T2")] })], NONE).get("both")!;
  // What was written is an answer: its slip says so, as the Task's History does.
  expect(mixed).toEqual({ slips: [{ task: "T1", handed: true, words: "1-A", answer: true }, { task: "T2", handed: false, resent: false }] });
  expect(settled(mixed)).toBe(false);
});

test("what a message sent into another while it worked reached is that row's", () => {
  const joined = turn("joined", { writes: [write("T7", "request_accepted", "Also check the phone width.")], refused: [] }, "joined");
  const head = turn("head", { writes: [], refused: [] });
  expect(handoffs([head, joined], new Map([["head", [joined]]])).get("head")).toEqual({ slips: [{ task: "T7", handed: true, words: "Also check the phone width." }] });
});

test("nothing is said of a message without a receipt", () => {
  const read = handoffs([turn("working", null, "running"), turn("failed", { writes: [], refused: [] }, "failed"), turn("old", null)], NONE);
  expect([...read.values()]).toEqual([null, null, null]);
});
