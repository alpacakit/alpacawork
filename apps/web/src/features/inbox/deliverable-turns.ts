import type { DeliverableOverviewTurn } from "@alpacawork/contract";
import type { DeliverableSummary } from "./side-shared";

export type TurnVersion = NonNullable<DeliverableSummary["turnVersions"]>[number];
export type TurnDeliverable = { item: DeliverableSummary; version: TurnVersion };
export type DeliverableTurn = { turn: DeliverableOverviewTurn; rows: TurnDeliverable[] };
export type DeliverableTurnIndex = { turns: DeliverableTurn[]; earlier: DeliverableSummary[] };

/** Arrange the server's representatives by turn. Unassigned deliverables stand at the end of the overview. */
export function deliverableTurns(items: readonly DeliverableSummary[]): DeliverableTurnIndex {
  const byTurn = new Map<number | null, DeliverableTurn>();
  const earlier: DeliverableSummary[] = [];
  for (const item of items) {
    const versions = item.turnVersions ?? [];
    if (!versions.length) earlier.push(item);
    for (const version of versions) {
      const group = byTurn.get(version.turn.number) ?? { turn: version.turn, rows: [] };
      group.rows.push({ item, version });
      byTurn.set(version.turn.number, group);
    }
  }
  const turns = [...byTurn.values()].sort((a, b) =>
    (b.turn.number ?? Infinity) - (a.turn.number ?? Infinity));
  for (const turn of turns) turn.rows.sort((a, b) => Date.parse(b.version.created_at) - Date.parse(a.version.created_at));
  return { turns, earlier };
}
