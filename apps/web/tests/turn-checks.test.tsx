import { expect, test } from "vitest";
import type { TaskChecklistView } from "@alpacawork/contract";
import type { TaskHistoryDTO } from "@alpacawork/contract/control";
import { buildTurnCheckIndex, resultRuns, selectInitialEntries, standingAt, tries, turnBoundaries, turnChecks } from "@/features/reader/turns/turn-checks";
import { historyFixture } from "./fixtures";

type Item = TaskChecklistView["groups"][number]["items"][number];
const pin = { version: 1, generation: 1 };
let seq = 0;
const sent = (kind: "ok" | "ng", at: string, uncounted: "earlier" | null = null) => ({ seq: ++seq, item: 1, at, run: null, because: null, uncounted, kind,
  detail: { ...pin, receivedVersion: 1, receivedGeneration: 1, how: "self" as const, via: kind, note: `${kind} at ${at}` } });
const added = (at: string) => ({ seq: ++seq, item: 1, at, run: null, because: null, uncounted: null, kind: "added" as const,
  detail: { pass: "p", how: "self" as const, path: null, text: "t", source: { kind: "none" as const } } });
const reopened = (at: string) => ({ seq: ++seq, item: 1, at, run: null, because: null, uncounted: null, kind: "reopened" as const, detail: pin });
const excluded = (at: string) => ({ seq: ++seq, item: 1, at, run: null, because: null, uncounted: null, kind: "excluded" as const,
  detail: { ...pin, reason: "no longer applies", trigger: "instruction" as const } });
const item = (id: string, events: unknown[]): Item => ({ id, text: id, pass: id, how: "self", path: null, source: { kind: "none" }, version: 1, generation: 1,
  status: "unchecked", ngs: 0, events } as unknown as Item);
const list = (items: Item[]): TaskChecklistView => ({ summary: { unchecked: 0, ok: 0, ng: 0, excluded: 0 }, senders: {},
  groups: [{ path: null, summary: { unchecked: 0, ok: 0, ng: 0, excluded: 0 }, items }] });
const ids = (entries: readonly { item: Item }[]) => entries.map(entry => entry.item.id);

// The request was asked at 10:00 and ended with a question at 11:00.
const from = "2026-12-04T10:00:00Z", to = "2026-12-04T11:00:00Z";
const at = (minute: number) => new Date(Date.parse("2026-12-04T10:00:00Z") + minute * 60_000).toISOString();

test("a span keeps each item in one exclusive origin and orders each section NG → unchecked → OK", () => {
  const found = turnChecks(list([
    item("addedPassed", [added(at(10)), sent("ok", at(20))]),
    item("addedNgOk", [added(at(10)), sent("ng", at(15)), sent("ok", at(25))]),
    item("carryNgFixed", [added(at(-30)), sent("ng", at(-20)), sent("ok", at(35))]),
    item("carryNgStill", [added(at(-30)), sent("ng", at(-20)), sent("ng", at(15))]),
    item("carryUn", [added(at(-30))]),
    item("reopenedNg", [added(at(-30)), sent("ok", at(-20)), reopened(at(5)), sent("ng", at(15))]),
    item("recheckedOk", [added(at(-30)), sent("ok", at(-20)), sent("ok", at(25))]),
    item("kept", [added(at(-30)), sent("ok", at(-20))]),
    item("setAside", [added(at(-30)), excluded(at(15))]),
    item("addedLater", [added(at(90))]),
  ]), { from, to, inclusive: true })!;

  expect(ids(found.target)).toEqual(["carryNgStill", "reopenedNg", "carryUn", "carryNgFixed", "recheckedOk"]);
  expect(ids(found.added)).toEqual(["addedPassed", "addedNgOk"]);
  expect(ids(found.active)).toEqual(["carryNgStill", "reopenedNg", "carryUn", "addedPassed", "addedNgOk", "carryNgFixed", "recheckedOk"]);
  expect(ids(found.ok)).toEqual(["addedPassed", "addedNgOk", "carryNgFixed", "recheckedOk"]);
  expect(ids(found.ng)).toEqual(["carryNgStill", "reopenedNg"]);
  expect(ids(found.unchecked)).toEqual(["carryUn"]);
  expect(found.kept.map(each => each.id)).toEqual(["kept"]);
  expect(found).toMatchObject({ from, at: to, addedCount: 2, targetCount: 5, total: 7 });

  const entry = (id: string) => found.active.find(each => each.item.id === id)!;
  expect(entry("addedNgOk")).toMatchObject({ origin: "added", originKind: "added", status: "ok", beforeStatus: null,
    hadNgInSpan: true, ngCountInSpan: 1, ngTotalByEnd: 1, latestAt: at(25) });
  expect(entry("carryNgFixed")).toMatchObject({ origin: "target", originKind: "carry-ng", status: "ok", beforeStatus: "ng",
    hadNgInSpan: false, ngCountInSpan: 0, ngTotalByEnd: 1 });
  expect(entry("carryNgStill")).toMatchObject({ origin: "target", originKind: "carry-ng", status: "ng", beforeStatus: "ng",
    hadNgInSpan: true, ngCountInSpan: 1, ngTotalByEnd: 2 });
  expect(entry("carryUn")).toMatchObject({ origin: "target", originKind: "carry-un", status: "unchecked", beforeStatus: "unchecked",
    hadNgInSpan: false });
  expect(entry("reopenedNg")).toMatchObject({ origin: "target", originKind: "reopened", status: "ng", beforeStatus: "ok" });
  expect(entry("recheckedOk")).toMatchObject({ origin: "target", originKind: "rechecked", status: "ok", beforeStatus: "ok" });
});

test("ends are inclusive for snapshots, exclusive for turn boundaries, and open for the live turn", () => {
  const items = [item("atEnd", [added(at(-30)), sent("ok", to)])];
  const inclusive = turnChecks(list(items), { from, to, inclusive: true })!;
  expect(ids(inclusive.active)).toEqual(["atEnd"]);
  expect(inclusive.active[0]!.status).toBe("ok");

  const exclusive = turnChecks(list(items), { from, to, inclusive: false })!;
  expect(exclusive.active[0]).toMatchObject({ item: items[0], status: "unchecked", beforeStatus: "unchecked", hadNgInSpan: false,
    originKind: "carry-un" });
  expect(turnChecks(list([item("later", [added(to)])]), { from, to, inclusive: false }))
    .toMatchObject({ total: 0, active: [], kept: [] });

  const live = turnChecks(list([item("after", [added(at(1)), sent("ok", at(120))])]), { from })!;
  expect(live.active[0]!.status).toBe("ok");
  expect(live.at).toBeNull();
});

test("a result that did not count changes nothing, and a result sent with the record's own time belongs to it", () => {
  const found = turnChecks(list([
    item("late", [added(at(-30)), sent("ok", at(-10)), sent("ng", at(30), "earlier")]),
    item("atTheEnd", [added(at(-30)), sent("ok", to)]),
  ]), { from, to, inclusive: true })!;
  expect(ids(found.ok)).toEqual(["atTheEnd"]);
  expect(ids(found.ng)).toEqual([]);
  expect(ids(found.unchecked)).toEqual([]);
  expect(found.kept.map(each => each.id)).toEqual(["late"]);
});

test("a request before the checklist had any item returns an empty turn summary", () => {
  expect(turnChecks(list([item("later", [added(at(90))])]), { from, to, inclusive: true }))
    .toMatchObject({ total: 0, addedCount: 0, targetCount: 0, active: [], kept: [] });
});

test("initial entries fit when they can, and otherwise balance both origins with a representative OK in each", () => {
  const items = [
    item("tNg1", [added(at(-30)), sent("ng", at(5))]),
    item("tNg2", [added(at(-30)), sent("ng", at(6))]),
    item("tNg3", [added(at(-30)), sent("ng", at(7))]),
    item("tOk", [added(at(-30)), sent("ok", at(8))]),
    item("aUn1", [added(at(5))]),
    item("aUn2", [added(at(6))]),
    item("aOk", [added(at(7)), sent("ok", at(8))]),
  ];
  const checks = turnChecks(list(items), { from, to, inclusive: true })!;
  expect(selectInitialEntries(checks, 10)).toEqual({ target: checks.target, added: checks.added, hiddenCount: 0 });

  const initial = selectInitialEntries(checks, 4);
  expect(initial.target).toHaveLength(2);
  expect(initial.added).toHaveLength(2);
  expect(initial.target.some(entry => entry.status === "ok")).toBe(true);
  expect(initial.added.some(entry => entry.status === "ok")).toBe(true);
  expect(initial.hiddenCount).toBe(3);
  expect(new Set([...ids(initial.target), ...ids(initial.added)]).size).toBe(4);

  const oneSided = turnChecks(list([
    item("ng", [added(at(-30)), sent("ng", at(5))]),
    item("unchecked", [added(at(-30))]),
    item("ok", [added(at(-30)), sent("ok", at(8))]),
  ]), { from, to, inclusive: true })!;
  const cut = selectInitialEntries(oneSided, 2);
  expect(cut.target.map(entry => entry.status)).toEqual(["ng", "ok"]);
  expect(cut.added).toEqual([]);
  expect(cut.hiddenCount).toBe(1);
});

const head = (number: number, fromAt: string, toAt: string | null, live = false) => ({
  number, from: fromAt, to: toAt, seats: 0, tokens: null, version: "1", live, reasons: [],
});
const historyPage = (turns: Record<string, ReturnType<typeof head>>, live: unknown = null) => ({
  events: [], nextBefore: null, turns, live,
} as unknown as TaskHistoryDTO);
const instant = (minute: number) => new Date(Date.parse("2026-12-04T10:00:00Z") + minute * 60_000).toISOString();

test("turn boundaries come from loaded History newest first, keeping canonical server turn numbers", () => {
  const pages = [historyPage({
    T1: head(1, instant(0), instant(60)),
    T2: head(2, instant(60), instant(120)),
    T3: head(3, instant(120), null),
  })];
  expect(turnBoundaries(pages)).toEqual([
    { key: "T3", from: instant(120), to: null, live: false, number: 3, title: "" },
    { key: "T2", from: instant(60), to: instant(120), live: false, number: 2, title: "" },
    { key: "T1", from: instant(0), to: instant(60), live: false, number: 1, title: "" },
  ]);
  const live = historyPage({ T3: head(3, instant(120), null, true) }, { key: "T3", head: head(3, instant(120), null, true), work: {} });
  expect(turnBoundaries([live])[0]).toMatchObject({ key: "T3", live: true, to: null, number: 3 });
  expect(turnBoundaries(undefined)).toEqual([]);
});

test("a turn uses its pending question or review, closing result, or first request across loaded pages", () => {
  const turn = (key: string, part: NonNullable<TaskHistoryDTO["events"][number]["turn"]>["part"]) => ({ key, part });
  const recent = historyPage({
    unreported: head(5, instant(240), null),
    working: head(4, instant(180), instant(240), true),
    pending: head(3, instant(120), instant(180)),
    review: head(2, instant(60), instant(120)),
  });
  recent.events = historyFixture([
    { id: "ungiven", kind: "dialogue", at: instant(245), title: "Unrelated conversation", turn: turn("unreported", "after") },
    { id: "pending-child", kind: "question", fromChild: true, askedTo: "user", at: instant(152), title: "A child's question", turn: turn("pending", "notice") },
    { id: "pending-result", kind: "report", at: instant(150), title: "A result already exists", turn: turn("pending", "result") },
    { id: "pending-question", kind: "question", askedTo: "user", at: instant(140), title: "Which receipt should we use?", turn: turn("pending", "notice") },
    { id: "review-result", kind: "report", at: instant(90), title: "Added the receipt preview", turn: turn("review", "result") },
    { id: "pending-review", kind: "review", at: instant(85), title: "Confirm the receipt preview", turn: turn("review", "notice") },
    { id: "review-ask", kind: "request", at: instant(65), title: "Add a receipt preview", turn: turn("review", "ask") },
    { id: "result", kind: "report", at: instant(30), title: "The receipt is ready", turn: turn("reported", "result") },
    { id: "second-ask", kind: "request", at: instant(20), title: "Include the date", turn: turn("reported", "ask") },
  ]);
  const older = historyPage({ reported: head(1, instant(0), instant(60)) });
  older.events = historyFixture([
    { id: "first-ask", kind: "dialogue", at: instant(0), title: "Add a receipt", turn: turn("reported", "ask") },
  ]);
  expect(turnBoundaries([recent, older]).map(({ key, title, live }) => ({ key, title, live }))).toEqual([
    { key: "unreported", title: "", live: false },
    { key: "working", title: "", live: true },
    { key: "pending", title: "Which receipt should we use?", live: false },
    { key: "review", title: "Confirm the receipt preview", live: false },
    { key: "reported", title: "The receipt is ready", live: false },
  ]);
  const withoutResult = { ...recent, events: recent.events.filter(event => event.id !== "result") };
  expect(turnBoundaries([withoutResult, older]).at(-1)?.title).toBe("Add a receipt");
});

test("a turn opened by an answer uses the answer's heading", () => {
  const page = historyPage({ answered: head(1, from, null) });
  page.events = historyFixture([
    { id: "answer", kind: "answer", at: from, answerText: "1-Use the original receipt\nKeep the existing date.", turn: { key: "answered", part: "ask" } },
  ]);
  expect(turnBoundaries([page])[0]).toMatchObject({ key: "answered", title: "Use the original receipt" });
});

test("the live History entry marks its turn as working even when its head is not live", () => {
  const activeHead = head(1, from, to);
  const page = historyPage({ active: activeHead, unreported: head(2, to, null) },
    { key: "active", head: activeHead, work: {} });
  expect(turnBoundaries([page]).map(({ key, live }) => ({ key, live }))).toEqual([
    { key: "unreported", live: false },
    { key: "active", live: true },
  ]);
});

test("server TurnHead.to and TurnHead.number stay canonical even with unloaded gaps between pages", () => {
  // T1 (#1, 0..60) and T3 (#3, 120..null) are loaded while T2 (#2, 60..120) is missing.
  const pages = [historyPage({
    T1: head(1, instant(0), instant(60)),
    T3: head(3, instant(120), null),
  })];
  const turns = turnBoundaries(pages);
  expect(turns).toEqual([
    { key: "T3", from: instant(120), to: null, live: false, number: 3, title: "" },
    { key: "T1", from: instant(0), to: instant(60), live: false, number: 1, title: "" },
  ]);
  const items = [
    item("fixedInGap", [added(instant(10)), sent("ng", instant(20)), sent("ok", instant(90))]),
  ];
  const index = buildTurnCheckIndex(list(items), turns);
  // T1 must still see NG at minute 60 and must not absorb T2's OK at minute 90.
  expect(index.turns[1]!.checks!.active[0]).toMatchObject({ status: "ng" });
  expect(index.turns[0]!.checks!.total).toBe(0);
});

test("an earlier turn that is still live keeps its server TurnHead.to so a newer turn's checks do not leak into it", () => {
  // T1's agent is still working (live: true) while T2 has already started at minute 60.
  const pages = [historyPage({
    T1: head(1, instant(0), instant(60), true),
    T2: head(2, instant(60), null, true),
  }, { key: "T2", head: head(2, instant(60), null, true), work: {} })];
  const turns = turnBoundaries(pages);
  expect(turns).toEqual([
    { key: "T2", from: instant(60), to: null, live: true, number: 2, title: "" },
    { key: "T1", from: instant(0), to: instant(60), live: true, number: 1, title: "" },
  ]);
  const items = [
    item("t1Check", [added(instant(10)), sent("ng", instant(20))]),
    item("t2AddedOk", [added(instant(70)), sent("ok", instant(80))]),
  ];
  const index = buildTurnCheckIndex(list(items), turns);
  // T1's unresolved NG carries into T2 as a target, while T2's newly added OK belongs only to T2 (never T1).
  expect(ids(index.turns[0]!.checks!.active)).toEqual(["t1Check", "t2AddedOk"]);
  expect(ids(index.turns[0]!.checks!.added)).toEqual(["t2AddedOk"]);
  expect(ids(index.turns[1]!.checks!.active)).toEqual(["t1Check"]);
});

test("the turn index pairs each boundary with its checks and collects items no loaded turn touched as earlier", () => {
  const pages = [historyPage({
    T1: head(1, instant(0), instant(60)),
    T2: head(2, instant(60), null),
  })];
  const turns = turnBoundaries(pages);
  const items = [
    item("t1Added", [added(instant(10)), sent("ok", instant(20))]),
    item("t2Added", [added(instant(70)), sent("ok", instant(80))]),
    item("keptFromBefore", [added(instant(-30)), sent("ok", instant(-20))]),
    item("setAside", [added(instant(-30)), excluded(instant(-10))]),
  ];
  const index = buildTurnCheckIndex(list(items), turns);
  expect(index.turns.map(turn => turn.key)).toEqual(["T2", "T1"]);
  expect(ids(index.turns[0]!.checks!.active)).toEqual(["t2Added"]);
  expect(ids(index.turns[1]!.checks!.active)).toEqual(["t1Added"]);
  expect(index.turns[0]!.checks!.kept.map(each => each.id)).toEqual(["t1Added", "keptFromBefore"]);
  // Both active items are accounted for by their turns; the untouched item stays available for the whole summary.
  expect(index.earlier.map(each => each.id)).toEqual(["keptFromBefore"]);
});

test("what set an item's state then is its last counted event by then, not a later one or one that did not count", () => {
  const sentBack = item("sentBack", [added(at(-60)), sent("ng", at(10)), sent("ok", at(40), "earlier"), sent("ng", at(90))]);
  expect(standingAt(sentBack, to)).toBe(sentBack.events[1]);
  expect(standingAt(sentBack)).toBe(sentBack.events[3]);
  expect(standingAt(sentBack, at(-120))).toBeNull();
});

test("an item's results come as runs of one result, up to a time, without those that did not count", () => {
  const retried = item("retried", [added(at(-60)), sent("ng", at(5)), sent("ng", at(10)),
    sent("ok", at(20), "earlier"), reopened(at(25)), sent("ok", at(40)), sent("ng", at(90))]);
  expect(resultRuns(retried, to)).toEqual([{ kind: "ng", n: 2 }, { kind: "ok", n: 1 }]);
  expect(resultRuns(retried)).toEqual([{ kind: "ng", n: 2 }, { kind: "ok", n: 1 }, { kind: "ng", n: 1 }]);
});

test("an item's results are numbered as they came, in the round of checking each came in, without those that did not count", () => {
  const retried = item("retried", [added(at(-60)), sent("ng", at(5)), sent("ok", at(20), "earlier"),
    reopened(at(25)), sent("ng", at(30)), sent("ok", at(40))]);
  expect(tries(retried).map(({ event, n, round }) => [event.at, n, round])).toEqual([
    [at(5), 1, 0], [at(30), 2, 1], [at(40), 3, 1]]);
});

test("times are compared as times, whatever their offset and fraction", () => {
  const found = turnChecks(list([
    item("inside", [added(at(-60)), sent("ok", "2026-12-04T19:30:00.492000+09:00")]),
    item("justBefore", [added(at(-60)), sent("ok", "2026-12-04T10:00:00.492000+00:00")]),
  ]), { from: "2026-12-04T10:00:00.989Z", to, inclusive: true })!;
  expect(ids(found.ok)).toEqual(["inside"]);
  expect(found.kept.map(each => each.id)).toEqual(["justBefore"]);
});
