import { expect, test } from "vitest";
import { result, run } from "./automation-fixture";
import { DAY_ROWS, joinDays, offeredFilters, resultKey, shownOfDay } from "../src/features/automations/results";
import type { Run } from "../src/features/automations/shape";

const came = (number: number, summary: string, extra: Partial<Run> = {}) => result(run(number, { summary, ...extra }));

test("days in a row that came to the same one thing read as one, except today and what left something to open", () => {
  const days = [
    { day: "2026-11-27", results: [came(9, "Checked 3")] },
    { day: "2026-11-26", results: [came(8, "Checked 12")] }, { day: "2026-11-25", results: [came(7, "Checked 1,204")] },
    { day: "2026-11-23", results: [came(6, "Checked 5")] },
    { day: "2026-11-22", results: [came(5, "Checked 5", { notify: true })] },
    { day: "2026-11-21", results: [came(4, "Checked 5"), came(3, "Nothing new")] },
  ];
  const joined = joinDays(days, "2026-11-27");
  expect(joined.map(({ day, from, results }) => [day, from, results.map(each => each.count)])).toEqual([
    ["2026-11-27", null, [1]], ["2026-11-26", "2026-11-25", [2]], ["2026-11-23", null, [1]], ["2026-11-22", null, [1]], ["2026-11-21", null, [1, 1]]]);
  // The newest of them is the one read, and the row stays the same as later days join it.
  expect([joined[1]!.results[0]!.run.number, resultKey(joined[1]!.results[0]!)]).toEqual([8, "A2:7"]);
});

test("a day with many results is cut, but not a failure nothing has worked since", () => {
  const many = Array.from({ length: DAY_ROWS + 5 }, (_, index) => came(40 - index, "Checked"));
  many[DAY_ROWS + 2] = came(20, "Broke", { state: "failed" });
  expect(shownOfDay(many, false).map(each => each.run.number)).toEqual([...many.slice(0, DAY_ROWS).map(each => each.run.number), 20]);
  expect(shownOfDay(many, true)).toHaveLength(many.length);
});

test("a filter is offered only where it would show something else than everything", () => {
  expect(offeredFilters({ all: 9, result: 2, failed: 0 }, "all")).toEqual(["all", "result"]);
  expect(offeredFilters({ all: 3, result: 3, failed: 0 }, "all")).toEqual([]);
  expect(offeredFilters({ all: 3, result: 3, failed: 0 }, "failed")).toEqual(["all", "failed"]);
});
