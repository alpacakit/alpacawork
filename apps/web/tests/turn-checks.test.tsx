import { expect, test } from "vitest";
import type { TaskChecklistView } from "@alpacawork/contract";
import { checkResults, resultRuns, standingAt, turnChecks } from "@/features/reader/turns/turn-checks";

type Item = TaskChecklistView["groups"][number]["items"][number];
const pin = { version: 1, generation: 1 };
const sent = (kind: "ok" | "ng", at: string, uncounted: "earlier" | null = null) => ({ seq: at.length, item: 1, at, run: null, because: null, uncounted, kind,
  detail: { ...pin, receivedVersion: 1, receivedGeneration: 1, how: "self" as const, via: kind, note: `${kind} at ${at}` } });
const added = (at: string) => ({ seq: 0, item: 1, at, run: null, because: null, uncounted: null, kind: "added" as const,
  detail: { pass: "p", how: "self" as const, path: null, text: "t", source: { kind: "none" as const } } });
const reopened = (at: string) => ({ seq: 0, item: 1, at, run: null, because: null, uncounted: null, kind: "reopened" as const, detail: pin });
const excluded = (at: string) => ({ seq: 0, item: 1, at, run: null, because: null, uncounted: null, kind: "excluded" as const,
  detail: { ...pin, reason: "no longer applies", trigger: "instruction" as const } });
const item = (id: string, events: unknown[]): Item => ({ id, text: id, pass: id, how: "self", path: null, source: { kind: "none" }, version: 1, generation: 1,
  status: "unchecked", ngs: 0, events } as unknown as Item);
const list = (items: Item[]): TaskChecklistView => ({ summary: { unchecked: 0, ok: 0, ng: 0, excluded: 0 }, senders: {},
  groups: [{ path: null, summary: { unchecked: 0, ok: 0, ng: 0, excluded: 0 }, items }] });
const ids = (found: ReturnType<typeof turnChecks>) => found && { ok: found.ok.map(each => each.id), ng: found.ng.map(each => each.id),
  unchecked: found.unchecked.map(each => each.id), kept: found.kept.map(each => each.id) };

// The request was asked at 10:00 and ended with a question at 11:00.
const from = "2026-12-04T10:00:00Z", to = "2026-12-04T11:00:00Z";

test("each item is counted once, where it stood when the request ended", () => {
  const found = turnChecks(list([
    item("passed", [added("2026-12-04T09:00:00Z"), sent("ok", "2026-12-04T10:30:00Z")]),
    item("earlier", [added("2026-12-04T09:00:00Z"), sent("ok", "2026-12-04T09:30:00Z")]),
    item("sentBackThenReopened", [added("2026-12-04T09:00:00Z"), sent("ng", "2026-12-04T10:10:00Z"), reopened("2026-12-04T10:20:00Z")]),
    item("stillNg", [added("2026-12-04T09:00:00Z"), sent("ng", "2026-12-04T10:10:00Z")]),
    item("fixed", [added("2026-12-04T09:00:00Z"), sent("ng", "2026-12-04T10:10:00Z"), sent("ok", "2026-12-04T10:50:00Z")]),
    item("redoneByTheChange", [added("2026-12-04T09:00:00Z"), sent("ok", "2026-12-04T09:30:00Z"), reopened("2026-12-04T10:05:00Z")]),
    item("setAside", [added("2026-12-04T09:00:00Z"), excluded("2026-12-04T10:15:00Z")]),
    item("addedLater", [added("2026-12-04T11:30:00Z")]),
    item("checkedLater", [added("2026-12-04T09:00:00Z"), sent("ok", "2026-12-04T11:30:00Z")]),
  ]), from, to);
  expect(ids(found)).toEqual({ ok: ["passed", "fixed"], ng: ["stillNg"], unchecked: ["sentBackThenReopened", "redoneByTheChange", "checkedLater"], kept: ["earlier"] });
});

test("a result that did not count changes nothing, and a result sent with the record's own time belongs to it", () => {
  const found = turnChecks(list([
    item("late", [added("2026-12-04T09:00:00Z"), sent("ok", "2026-12-04T09:30:00Z"), sent("ng", "2026-12-04T10:30:00Z", "earlier")]),
    item("atTheEnd", [added("2026-12-04T09:00:00Z"), sent("ok", to)]),
  ]), from, to);
  expect(ids(found)).toEqual({ ok: ["atTheEnd"], ng: [], unchecked: [], kept: ["late"] });
});

test("a request before the checklist had any item says nothing", () => {
  expect(turnChecks(list([item("later", [added("2026-12-04T12:00:00Z")])]), from, to)).toBeNull();
});

test("what set an item's state then is its last counted event by then, not a later one or one that did not count", () => {
  const sentBack = item("sentBack", [added("2026-12-04T09:00:00Z"), sent("ng", "2026-12-04T10:10:00Z"), sent("ok", "2026-12-04T10:40:00Z", "earlier"), sent("ng", "2026-12-04T11:30:00Z")]);
  expect(standingAt(sentBack, to)).toBe(sentBack.events[1]);
  expect(standingAt(sentBack)).toBe(sentBack.events[3]);
  expect(standingAt(sentBack, "2026-12-04T08:00:00Z")).toBeNull();
});

test("an item's results come as runs of one result, up to a time, without those that did not count", () => {
  const retried = item("retried", [added("2026-12-04T09:00:00Z"), sent("ng", "2026-12-04T10:05:00Z"), sent("ng", "2026-12-04T10:10:00Z"),
    sent("ok", "2026-12-04T10:20:00Z", "earlier"), reopened("2026-12-04T10:25:00Z"), sent("ok", "2026-12-04T10:40:00Z"), sent("ng", "2026-12-04T11:30:00Z")]);
  expect(resultRuns(checkResults(retried), to)).toEqual([{ kind: "ng", n: 2 }, { kind: "ok", n: 1 }]);
  expect(resultRuns(checkResults(retried))).toEqual([{ kind: "ng", n: 2 }, { kind: "ok", n: 1 }, { kind: "ng", n: 1 }]);
});

test("only a recorded reopen or counted NG marks a new round, even with late results and repeated OKs", () => {
  const result = (kind: "ok" | "ng", at: string, generation: number, uncounted: "earlier" | null = null) => {
    const event = sent(kind, at, uncounted);
    return { ...event, detail: { ...event.detail, generation } };
  };
  const retried = item("retried", [
    added("2026-12-04T09:00:00Z"),
    result("ok", "2026-12-04T10:05:00Z", 1),
    result("ok", "2026-12-04T10:15:00Z", 1),
    reopened("2026-12-04T10:25:00Z"),
    result("ng", "2026-12-04T10:26:00Z", 1, "earlier"),
    result("ng", "2026-12-04T10:30:00Z", 2),
    result("ok", "2026-12-04T10:35:00Z", 2, "earlier"),
    result("ok", "2026-12-04T10:40:00Z", 3),
    result("ok", "2026-12-04T10:45:00Z", 3),
  ]);
  expect(checkResults(retried).map(({ n, boundary }) => [n, boundary])).toEqual([
    [1, null], [2, null], [null, null], [3, "reopened"], [null, null], [4, "afterNg"], [5, null],
  ]);
});

test("times are compared as times, whatever their offset and fraction", () => {
  const found = turnChecks(list([
    item("inside", [added("2026-12-04T09:00:00Z"), sent("ok", "2026-12-04T19:30:00.492000+09:00")]),
    item("justBefore", [added("2026-12-04T09:00:00Z"), sent("ok", "2026-12-04T10:00:00.492000+00:00")]),
  ]), "2026-12-04T10:00:00.989Z", to);
  expect(ids(found)).toEqual({ ok: ["inside"], ng: [], unchecked: [], kept: ["justBefore"] });
});
