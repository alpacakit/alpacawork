import { expect, test } from "vitest";
import { currentEntry, stepEntry } from "../src/state/history-step";
import { screenNavigation } from "../src/state/view-store";
import { carryReaderPosition } from "../src/state/reader-position";

test("a way to another Task that is no reference in what is read keeps where the reader was, and Back marks no reference, not even the one followed from there before", () => {
  const here = { task: "T1", pane: "task", path: null } as const, there = { task: "T2", pane: "task", path: null } as const;
  const before = { ...screenNavigation(), ...here };
  const after = { ...screenNavigation(), ...there };
  const prior = stepEntry({ readerPosition: { ...here, scroll: 40, referenceId: "T3", occurrence: 0, rows: { "request:T1:R1": true } } });
  history.replaceState(prior, "", location.href);
  carryReaderPosition(prior, before, after, true, { task: "T1" }, new URL(location.href));
  const kept = currentEntry()?.readerPosition;
  expect(kept).toMatchObject({ task: "T1", scroll: 40, rows: { "request:T1:R1": true } });
  expect(kept?.referenceId).toBeUndefined();
  expect(kept?.occurrence).toBeUndefined();
  // Followed as nothing at all, the step would keep that reference, and Back would mark it though it was not pressed.
  history.replaceState(prior, "", location.href);
  carryReaderPosition(prior, before, after, true, null, new URL(location.href));
  expect(currentEntry()?.readerPosition).toMatchObject({ referenceId: "T3", occurrence: 0 });
});
