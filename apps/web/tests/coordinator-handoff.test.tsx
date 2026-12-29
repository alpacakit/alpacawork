import { expect, test } from "vitest";
import type { CoordinatorTurn } from "../src/data/coordinator";
import { handoffs } from "../src/features/coordinator/handoff";

type Result = NonNullable<CoordinatorTurn["result"]>;
const turn = (id: string, result: Result | null, status: CoordinatorTurn["status"] = "succeeded") =>
  ({ id, status, result } as CoordinatorTurn);
const write = (task: string, kind: Result["writes"][number]["kind"], words?: string): Result["writes"][number] =>
  ({ task, record: `${task}-${kind}`, kind, toState: null, ...words ? { words } : {} });
const NONE = new Map();
const refusal = (task: string): Result["refused"][number] => ({ code: "conflict", message: "changed", retry: "reread", task });

test("a message is handed to each Task it wrote on, with what each was told; one with no writes is answered only", () => {
  const read = handoffs([
    turn("made", { writes: [write("T5", "created"), write("T5", "responsible_changed"), write("T5", "request_accepted", "Review the settings words.")], refused: [], automations: [] }),
    turn("asked", { writes: [], refused: [], automations: [] }),
  ], NONE);
  expect(read.get("made")).toEqual({ slips: [{ task: "T5", handed: true, did: "request", words: "Review the settings words." }] });
  expect(read.get("asked")).toEqual({ slips: [] });
});

test("a refusal stays to be sent again until a later message reaches that Task", () => {
  const before = handoffs([turn("tried", { writes: [], refused: [refusal("T4")], automations: [] })], NONE);
  expect(before.get("tried")).toEqual({ slips: [{ task: "T4", handed: false, resent: false }] });
  const after = handoffs([turn("tried", { writes: [], refused: [refusal("T4")], automations: [] }), turn("again", { writes: [write("T4", "request_accepted", "Accept it.")], refused: [], automations: [] })], NONE);
  expect(after.get("tried")).toEqual({ slips: [{ task: "T4", handed: false, resent: true }] });
  // A Task written on in the same message is handed, not refused; a turned-down write elsewhere stays to be sent again.
  const mixed = handoffs([turn("both", { writes: [write("T1", "answered", "1-A")], refused: [refusal("T1"), refusal("T2")], automations: [] })], NONE).get("both")!;
  // What was written is an answer: its slip says so, as the Task's History does.
  expect(mixed).toEqual({ slips: [{ task: "T1", handed: true, did: "answer", words: "1-A" }, { task: "T2", handed: false, resent: false }] });
});

test("what a message sent into another while it worked reached is that row's", () => {
  const joined = turn("joined", { writes: [write("T7", "request_accepted", "Also check the phone width.")], refused: [], automations: [] }, "joined");
  const head = turn("head", { writes: [], refused: [], automations: [] });
  expect(handoffs([head, joined], new Map([["head", [joined]]])).get("head")).toEqual({ slips: [{ task: "T7", handed: true, did: "request", words: "Also check the phone width." }] });
});

test("while it is at work a message says what it has sent so far, not what it only created or what was refused; with nothing to say, nothing", () => {
  const working = { ...turn("working", null, "running"), written: [write("T7", "created"), write("T8", "created"), write("T8", "request_accepted", "Fix it.")] };
  const failed = turn("failed", { writes: [write("T9", "created")], refused: [refusal("T4")], automations: [] }, "failed");
  const read = handoffs([working, failed, turn("started", null, "running"), turn("nothing", { writes: [], refused: [], automations: [] }, "failed"), turn("old", null)], NONE);
  expect([...read.values()].reverse()).toEqual([{ slips: [{ task: "T8", handed: true, did: "request", words: "Fix it." }] }, { slips: [{ task: "T9", handed: true, did: "created" }] }, null, null, null]);
});

test("a Task told nothing is said to be created or changed, never sent a request", () => {
  const read = handoffs([turn("wrote", { writes: [write("T1", "created"), write("T1", "responsible_changed"), write("T2", "retitled")], refused: [], automations: [] })], NONE);
  expect(read.get("wrote")).toEqual({ slips: [{ task: "T1", handed: true, did: "created" }, { task: "T2", handed: true, did: "changed" }] });
});

test("changes alone fill the reply, keeping each joined message's automation warning and one link per setting", () => {
  const setting = { kind: "setting", area: "notifications", project: null } as const;
  const head = turn("head", { writes: [], refused: [], automations: [], changes: [setting] });
  const joined = { ...turn("joined", { writes: [], refused: [], automations: [
    { automationId: "A3", name: "Signal", deleted: false, kind: "disabled", revision: 4, seq: 8, badgeMatch: "mismatch" },
  ], changes: [setting, { ...setting, project: "P2" }] }, "joined"), automation: "A2" };
  const read = handoffs([head, joined], new Map([["head", [joined]]]));
  expect(read.get("head")?.slips).toEqual([
    { handed: true, changes: [{ kind: "automation", id: "A3", name: "Signal", deleted: false, revision: 4, seq: 8, action: "disabled", mismatch: "A2" }] },
    { handed: true, changes: [setting] },
    { handed: true, changes: [{ ...setting, project: "P2" }] },
  ]);
});

test("a joined stop between two activations keeps each recorded activation in order", () => {
  const event = (revision: number, kind: "enabled" | "disabled") =>
    ({ automationId: "A1", name: "Digest", deleted: false, kind, revision, seq: revision, badgeMatch: "match" } as const);
  const head = turn("head", { writes: [], refused: [], automations: [event(1, "enabled"), event(3, "enabled")] });
  const joined = turn("joined", { writes: [], refused: [], automations: [event(2, "disabled")] }, "joined");
  const slips = handoffs([head, joined], new Map([["head", [joined]]])).get("head")!.slips;
  expect(slips).toMatchObject([1, 2, 3].map(seq => ({ changes: [{ seq }] })));
});

test("joined edits retain each recorded summary on its own link and group settings without history", () => {
  const edit = { automationId: "A1", name: "Digest", deleted: false, kind: "edited", badgeMatch: "match" } as const;
  const setting = (added: number) => ({ kind: "setting", area: "exclusions", project: null,
    summary: { kind: "exclusions", added, removed: 0 } } as const);
  const schedule = { cron: "0 9 * * 1-5", timezone: "Asia/Tokyo" };
  const head = turn("head", { writes: [], refused: [], automations: [{ ...edit, seq: 4, revision: 2, schedule: { ...schedule, cron: "0 10 * * 1-5" } }], changes: [setting(1)] });
  const joined = turn("joined", { writes: [], refused: [], automations: [{ ...edit, seq: 3, revision: 1, schedule }], changes: [setting(2)] }, "joined");
  expect(handoffs([head, joined], new Map([["head", [joined]]])).get("head")?.slips).toMatchObject([
    { changes: [{ schedule }] },
    { changes: [{ schedule: { ...schedule, cron: "0 10 * * 1-5" } }] },
    { changes: [setting(1), setting(2)] },
  ]);
});
