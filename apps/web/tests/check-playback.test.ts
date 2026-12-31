import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { nextStep, useCheckPlayback, type CheckRow } from "../src/features/reader/turns/check-playback";
import { keptRows } from "../src/lib/row-belt";

const rows = (list: string): CheckRow[] => list.split(" ").map((each) => {
  const [key, said] = each.split(":"), [verdict, checking] = said!.split("+");
  return { key: key!, verdict: verdict!, ...(checking && { checking: "R1" }) };
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); document.documentElement.removeAttribute("style"); });
const play = (shown: CheckRow[], latest: CheckRow[]) => {
  const seen: string[] = [];
  for (let step = nextStep(shown, latest); step; step = nextStep(step.rows, latest)) {
    seen.push(step.rows.map(({ key, verdict, checking }) => `${key}:${verdict}${checking ? "+now" : ""}`).join(" "));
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

test("checks begun on or left say so together, after the results and before the order, and light no row", () => {
  expect(play(rows("A:ng+now B:unchecked C:unchecked D:unchecked+now"), rows("B:unchecked+now C:unchecked+now D:unchecked A:ok"))).toEqual([
    "A:ok B:unchecked C:unchecked D:unchecked+now", "A:ok B:unchecked+now C:unchecked+now D:unchecked", "B:unchecked+now C:unchecked+now D:unchecked A:ok",
  ]);
  expect(nextStep(rows("A:ng B:ok"), rows("A:ng+now B:ok"))!.turned).toEqual([]);
});

test("a list of other checks is shown as it is", () => {
  expect(play(rows("A:ng B:ok"), rows("C:ng A:ok B:ok"))).toEqual(["C:ng A:ok B:ok"]);
});

test("a folded list picks its rows by the new verdict only once that verdict has been shown", () => {
  vi.useFakeTimers();
  vi.advanceTimersByTime(1_000);
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  document.documentElement.style.setProperty("--motion-sweep", "420ms");
  const verdicts = (list: readonly CheckRow[]) => list.map(({ verdict }) => verdict).join(" ");
  const { result, rerender } = renderHook(({ latest }) => useCheckPlayback(latest), { initialProps: { latest: rows("A:ng B:ok") } });
  rerender({ latest: rows("A:ok B:ok") });
  expect([verdicts(result.current.rows), verdicts(result.current.placed)]).toEqual(["ok ok", "ng ok"]);
  act(() => { vi.advanceTimersByTime(2_000); });
  expect(verdicts(result.current.placed)).toBe("ok ok");
});

test("a row that goes under the others leaves them standing", () => {
  expect([...keptRows(["A", "B", "C"], ["B", "C", "A"])].sort()).toEqual(["B", "C"]);
  expect([...keptRows(["A", "B", "C"], ["X", "A", "B"])].sort()).toEqual(["A", "B"]);
  expect(keptRows(["A"], ["B"]).size).toBe(0);
});
