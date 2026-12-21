import type { HistoryRow } from "./deliverable-data";

export type VersionGroupRows = [HistoryRow, ...HistoryRow[]];

/** Each turn and the period after the last report have one latest row. Unassigned versions stay separate. */
export function versionJournalGroups(rows: readonly HistoryRow[]) {
  const turns = new Map<number | null, VersionGroupRows>();
  const groups: VersionGroupRows[] = [];
  for (const row of rows) {
    const turn = row.turn;
    const group = turn ? turns.get(turn.number) : undefined;
    if (group) group.push(row);
    else {
      const first: VersionGroupRows = [row];
      groups.push(first);
      if (turn) turns.set(turn.number, first);
    }
  }
  return groups;
}
