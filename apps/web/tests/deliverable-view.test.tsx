import { expect, it } from "vitest";
import { deliverableView } from "../src/features/reader/deliverable-view";

it("shows the whole snapshot for unavailable changes and comparisons", () => {
  const first = { number: 1, change: null };
  expect(deliverableView("compare", first, [], null).mode).toBe("whole");
  expect(deliverableView("change", first, [], null).mode).toBe("whole");
  expect(deliverableView("change", first, [{ role: "change" }], null).mode).toBe("change");
  expect(deliverableView("compare", { ...first, number: 2 }, [], 1).mode).toBe("compare");
});
