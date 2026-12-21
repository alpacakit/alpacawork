import type { HistoryRow } from "./deliverable-data";

export type VersionGroupRows = [HistoryRow, ...HistoryRow[]];

/** Each numbered turn has one latest row. Versions outside a numbered turn stay individually selectable. */
export function versionJournalGroups(rows: readonly HistoryRow[]) {
  const turns = new Map<number, VersionGroupRows>();
  const groups: VersionGroupRows[] = [];
  for (const row of rows) {
    const number = row.turn?.number;
    const group = number == null ? undefined : turns.get(number);
    if (group) group.push(row);
    else {
      const first: VersionGroupRows = [row];
      groups.push(first);
      if (number != null) turns.set(number, first);
    }
  }
  return groups;
}
