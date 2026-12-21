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

/**
 * A turn that added versions, newest first, with the History heading when that turn is loaded. `number` is null for the
 * versions added after the newest turn's report: they belong to the turn that has not started yet.
 */
export type DeliverableTurn = {
  number: number | null;
  /** The turn still being worked: its versions are not reported yet. */
  live: boolean;
  boundary: TurnBoundary | null;
  rows: TurnDeliverable[];
};

export type DeliverableTurnIndex = { turns: DeliverableTurn[]; earlier: DeliverableSummary[] };

/** After the newest turn's report, before the next turn starts. */
const AFTER_REPORT = 0;

/**
 * The one rule that places each version in a turn:
 * - a version the server marked belongs to that turn;
 * - an unmarked version belongs to the turn of the next marked version (it was added on the way to that report);
 * - an unmarked version after the last marked one was added after its turn's report, so it belongs to the next turn:
 *   in the live turn's time, or in the turn just before it, to the live turn; in the newest turn's time once that turn
 *   is reported, to "after the report" (`number: null`) until the next turn starts;
 * - any older unmarked version after the last marked one belongs to no turn (what was imported from the old format).
 * A deliverable none of whose versions has a turn goes to `earlier`.
 */
export function deliverableTurns(
  items: readonly DeliverableSummary[],
  versionsOf: (id: string) => readonly TurnVersion[] | undefined,
  turns: readonly TurnBoundary[],
): DeliverableTurnIndex {
  // Only the newest turn, and the one a live turn follows, can still be waiting for the turn after them.
  const [newest, previous] = turns;
  const nextTurnOf = (at: string): number | null => {
    const time = Date.parse(at);
    const within = (turn: TurnBoundary | undefined) =>
      !!turn && Date.parse(turn.from) <= time && (turn.to === null || time < Date.parse(turn.to));
    if (within(newest)) return newest!.live ? newest!.number : AFTER_REPORT;
    if (newest?.live && within(previous)) return newest.number;
    return null;
  };
  const byTurn = new Map<number, Map<string, TurnDeliverable>>();
  const earlier: DeliverableSummary[] = [];
  for (const item of items) {
    const versions = [...(versionsOf(item.id) ?? [])].sort((a, b) => b.number - a.number);
    let placed = false;
    let carry: number | null = null;
    for (const version of versions) {
      if (version.turn) carry = version.turn.number;
      const number = carry ?? nextTurnOf(version.created_at);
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
  // "After the report" (0) comes before every turn.
  const ordered = [...byTurn].sort(([a], [b]) => (a === AFTER_REPORT ? -1 : b === AFTER_REPORT ? 1 : b - a)).map(([number, rows]): DeliverableTurn => {
    const boundary = number === AFTER_REPORT ? null : boundaries.get(number) ?? null;
    return {
      number: number === AFTER_REPORT ? null : number,
      live: !!boundary?.live,
      boundary,
      rows: [...rows.values()].sort((a, b) => b.version.created_at.localeCompare(a.version.created_at)),
    };
  });
  return { turns: ordered, earlier };
}
