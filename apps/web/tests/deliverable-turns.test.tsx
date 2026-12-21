import { describe, expect, it } from "vitest";
import { deliverableTurns, type TurnVersion } from "@/features/inbox/deliverable-turns";
import type { DeliverableSummary } from "@/features/inbox/side-shared";
import type { TurnBoundary } from "@/features/reader/turns/turn-checks";

const item = (id: string): DeliverableSummary => ({
  id, name: id, note: "", updated_at: "", latest: null, change: null, thumbnail: null, for_item: null,
  dropped_at: null, drop_reason: null, labels: [], parts: [],
});
const version = (number: number, created_at: string, turn?: number): TurnVersion => ({
  number, created_at, change: null, thumbnail: null, turn: turn ? { number: turn } : null, verdict_counts: { ok: 0, ng: 0 },
});
const turn = (number: number, from: string, to: string | null, live = false): TurnBoundary => ({ key: `k${number}`, from, to, live, number, title: `t${number}` });

describe("deliverableTurns", () => {
  it("places unmarked versions in the next marked version's turn, newer ones in the live turn, and the rest before the turns", () => {
    const versions = new Map<string, TurnVersion[]>([
      ["D1", [version(1, "2026-12-01T01:00Z"), version(2, "2026-12-01T02:00Z", 1), version(3, "2026-12-02T01:00Z"), version(4, "2026-12-02T02:00Z", 2), version(5, "2026-12-03T01:00Z")]],
      ["D2", [version(1, "2026-11-01T00:00Z")]],
      // Unmarked and in an older turn's time with turns after it: imported, not waiting for a turn.
      ["D3", [version(1, "2026-12-01T05:00Z")]],
    ]);
    const index = deliverableTurns([item("D1"), item("D2"), item("D3")], id => versions.get(id), [
      turn(3, "2026-12-03T00:00Z", null, true), turn(2, "2026-12-02T00:00Z", "2026-12-03T00:00Z"), turn(1, "2026-12-01T00:00Z", "2026-12-02T00:00Z"),
    ]);
    expect(index.turns.map(t => [t.number, t.live, t.rows.map(r => [r.item.id, r.version.number, r.added])])).toEqual([
      [3, true, [["D1", 5, 1]]],
      [2, false, [["D1", 4, 2]]],
      [1, false, [["D1", 2, 2]]],
    ]);
    expect(index.earlier.map(i => i.id)).toEqual(["D2", "D3"]);
  });

  it("keeps a version added after the newest report under \"after the report\" while no next turn has started", () => {
    const versions = new Map([["D1", [version(1, "2026-12-02T01:00Z", 2), version(2, "2026-12-02T05:00Z")]]]);
    const index = deliverableTurns([item("D1")], id => versions.get(id), [turn(2, "2026-12-02T00:00Z", null)]);
    expect(index.turns.map(t => [t.number, t.live, t.rows.map(r => r.version.number)])).toEqual([[null, false, [2]], [2, false, [1]]]);
  });

  it("puts a version added after a report and before the next turn began in that next turn", () => {
    const versions = new Map([["D1", [version(5, "2026-12-02T01:00Z", 2), version(6, "2026-12-02T05:00Z")]]]);
    const index = deliverableTurns([item("D1")], id => versions.get(id),
      [turn(3, "2026-12-02T06:00Z", null, true), turn(2, "2026-12-02T00:00Z", "2026-12-02T06:00Z")]);
    expect(index.turns.map(t => [t.number, t.live, t.rows.map(r => r.version.number)])).toEqual([[3, true, [6]], [2, false, [5]]]);
  });
});
