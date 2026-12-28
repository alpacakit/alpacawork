import { expect, test } from "vitest";
import type { CheckStatus } from "@alpacawork/contract";
import { nextStep, type CheckRow } from "../src/features/inbox/check-playback";
import { keptRows } from "../src/lib/row-belt";

const rows = (list: string): CheckRow[] => list.split(" ").map((each) => {
  const [key, status] = each.split(":");
  return { key: key!, status: status as CheckStatus };
});
const play = (shown: CheckRow[], latest: CheckRow[]) => {
  const seen: string[] = [];
  for (let step = nextStep(shown, latest); step; step = nextStep(step.rows, latest)) {
    seen.push(step.rows.map(({ key, status }) => `${key}:${status}`).join(" "));
    if (seen.length > 10) throw new Error("never settles");
  }
  return seen;
};

test("a check is seen to pass where it stands, one after another, before the rows take their new order", () => {
  expect(play(rows("A:ng B:ng C:unchecked"), rows("C:unchecked A:ok B:ok"))).toEqual([
    "A:ok B:ng C:unchecked", "A:ok B:ok C:unchecked", "C:unchecked A:ok B:ok",
  ]);
});

test("many verdicts change at once, and still before the order", () => {
  expect(play(rows("A:ng B:ng C:ng D:ng E:unchecked"), rows("E:unchecked A:ok B:ok C:ok D:ok"))).toEqual([
    "A:ok B:ok C:ok D:ok E:unchecked", "E:unchecked A:ok B:ok C:ok D:ok",
  ]);
});

test("a list of other checks is shown as it is", () => {
  expect(play(rows("A:ng B:ok"), rows("C:ng A:ok B:ok"))).toEqual(["C:ng A:ok B:ok"]);
});

test("a row that goes under the others leaves them standing", () => {
  expect([...keptRows(["A", "B", "C"], ["B", "C", "A"])].sort()).toEqual(["B", "C"]);
  expect([...keptRows(["A", "B", "C"], ["X", "A", "B"])].sort()).toEqual(["A", "B"]);
  expect(keptRows(["A"], ["B"]).size).toBe(0);
});
