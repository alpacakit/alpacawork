import type { TurnBoundary } from "@/features/reader/turns/turn-checks";
import type { DeliverableSummary } from "./side-shared";

/** One version as the version list reads it; `turn` is set only on the last version a turn's report showed. */
export type TurnVersion = {
  number: number;
  created_at: string;
  change: string | null;
  thumbnail: string | null;
  turn: { number: number } | null;
  verdict_counts: { ok: number; ng: number };
};

/** A deliverable as one turn left it: the last version added in that turn, and how many versions it added. */
export type TurnDeliverable = { item: DeliverableSummary; version: TurnVersion; added: number };

/** A turn that added versions, newest first, with the History heading when that turn is loaded. */
export type DeliverableTurn = {
  number: number;
  /** The turn still being worked: its versions are not reported yet. */
  live: boolean;
  boundary: TurnBoundary | null;
  rows: TurnDeliverable[];
};

export type DeliverableTurnIndex = { turns: DeliverableTurn[]; earlier: DeliverableSummary[] };

/**
 * The one rule that places each version in a turn:
 * - a version the server marked belongs to that turn;
 * - an unmarked version belongs to the turn of the next marked version (it was added on the way to that report);
 * - an unmarked version after the last marked one belongs to the turn after the newest loaded turn's start
 *   (the live turn while one is worked, or the next turn after a report); one older than that start belongs to no turn.
 * A deliverable none of whose versions has a turn goes to `earlier`.
 */
export function deliverableTurns(
  items: readonly DeliverableSummary[],
  versionsOf: (id: string) => readonly TurnVersion[] | undefined,
  turns: readonly TurnBoundary[],
): DeliverableTurnIndex {
  const newest = turns[0] ?? null;
  const pendingNumber = newest ? (newest.live ? newest.number : newest.number + 1) : null;
  const byTurn = new Map<number, Map<string, TurnDeliverable>>();
  const earlier: DeliverableSummary[] = [];
  for (const item of items) {
    const versions = [...(versionsOf(item.id) ?? [])].sort((a, b) => b.number - a.number);
    let placed = false;
    let carry: number | null = null;
    for (const version of versions) {
      if (version.turn) carry = version.turn.number;
      const number = carry ?? (pendingNumber !== null && newest && version.created_at >= newest.from ? pendingNumber : null);
      if (number === null) continue;
      placed = true;
      let rows = byTurn.get(number);
      if (!rows) byTurn.set(number, rows = new Map());
      const row = rows.get(item.id);
      if (row) row.added++;
      else rows.set(item.id, { item, version, added: 1 });
    }
    if (!placed) earlier.push(item);
  }
  const boundaries = new Map(turns.map(turn => [turn.number, turn]));
  const ordered = [...byTurn].sort(([a], [b]) => b - a).map(([number, rows]): DeliverableTurn => {
    const boundary = boundaries.get(number) ?? null;
    return {
      number,
      live: number === pendingNumber && !!newest?.live,
      boundary,
      rows: [...rows.values()].sort((a, b) => b.version.created_at.localeCompare(a.version.created_at)),
    };
  });
  return { turns: ordered, earlier };
}
