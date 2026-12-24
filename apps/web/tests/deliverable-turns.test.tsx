import { expect, it } from "vitest";
import { deliverableTurns, type TurnVersion } from "@/features/inbox/deliverable-turns";
import type { DeliverableSummary } from "@/features/inbox/side-shared";
import { versionJournalGroups } from "@/features/reader/version-journal-groups";

const item = (id: string, turnVersions: TurnVersion[]): DeliverableSummary => ({
  id, name: id, note: "", updated_at: "", latest: null, change: null, thumbnail: null, for_item: null,
  dropped_at: null, drop_reason: null, labels: [], parts: [], turnVersions,
});
const head = (number: number | null): TurnVersion["turn"] =>
  number === null ? { number } : { number, from: "2026-12-01T00:00Z", live: false, headings: [] };
const version = (number: number, created_at: string, turn: number | null): TurnVersion => ({
  number, created_at, change: null, thumbnail: null, turn: head(turn),
});

it("shows server-assigned representatives by descending turn and date, with unassigned deliverables at the end", () => {
  const index = deliverableTurns([
    item("D1", [version(3, "2026-12-03T00:00Z", null), version(2, "2026-12-02T02:00Z", 2), version(1, "2026-12-01T01:00Z", 1)]),
    item("D2", []),
    item("D3", [version(1, "2026-12-02T03:00Z", 2)]),
  ]);
  expect(index.turns.map(t => [t.turn.number, t.rows.map(r => [r.item.id, r.version.number])])).toEqual([
    [null, [["D1", 3]]],
    [2, [["D3", 1], ["D1", 2]]],
    [1, [["D1", 1]]],
  ]);
  expect(index.earlier.map(i => i.id)).toEqual(["D2"]);
});

it("keeps the newest row and its intermediate versions together even across pages, leaving unassigned versions separate", () => {
  const rows = [version(7, "", null), version(6, "", null), version(5, "", 2), version(4, "", 2), version(3, "", 2), version(2, "", 1), version(1, "", 1)]
    .map(row => ({ ...row, verdict_counts: { ok: 0, ng: 0 }, source: "person", run_id: null }));
  const unassigned = [2, 1].map(number => ({ ...rows.find(row => row.number === number)!, turn: null }));
  const history = versionJournalGroups([...rows.slice(0, 5), ...unassigned]);
  expect(history.map(group => group.map(row => row.number))).toEqual([[7, 6], [5, 4, 3], [2], [1]]);
});
