import { expect, test } from "vitest";
import { result, run } from "./automation-fixture";
import { DAY_ROWS, offeredFilters, shownMarks, shownOfDay } from "../src/features/automations/results";
import type { Run } from "../src/features/automations/shape";

const came = (number: number, summary: string, extra: Partial<Run> = {}) => result(run(number, { summary, ...extra }));

test("work under way turns where it stands, and never covers a failure", () => {
  // The last run went through; the task it handed the work to is still at it.
  expect(shownMarks({ marks: ["failed", "done"], running: false }, true)).toEqual(["failed", "active"]);
  expect(shownMarks({ marks: ["done", "failed"], running: false }, true)).toEqual(["done", "failed", "active"]);
  expect(shownMarks({ marks: ["done", "done"], running: true }, true)).toEqual(["done", "done", "active"]);
  expect(shownMarks({ marks: ["done"], running: false }, false)).toEqual(["done"]);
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
