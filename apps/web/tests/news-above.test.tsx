import { expect, test } from "vitest";
import { newsAbove } from "../src/lib/motion";

/** A list's items, newest first: `R` a row, `D` a day's divider, `W` one standing above the rows, `n` arriving. */
function feed(rows: string) {
  const list = document.createElement("ol");
  const items = [...rows].map((kind, at) => {
    const item = document.createElement("li");
    item.dataset.motionKey = `${kind}${at}`;
    if (kind === "R" || kind === "n") item.dataset.motionRow = "";
    list.append(item);
    return { kind, item };
  });
  const stayed = items.filter(({ kind }) => kind !== "n").map(({ item }) => item);
  const arriving = items.filter(({ kind }) => kind === "n").map(({ item }) => item);
  return { stayed, news: arriving.map(item => newsAbove(item, { stayed })) };
}

test("a row arriving above every row that was there is news", () => {
  expect(feed("WnRR").news).toEqual([true]);
});

test("a row landing under a newer row is news as well, as a row arriving at the top is", () => {
  // In History, a reply to your words drawn under the owner's newer report.
  expect(feed("RnR").news).toEqual([true]);
  expect(feed("RRnnR").news).toEqual([true, true]);
});

test("older rows read under every row, and the rows filling an empty list, are not news", () => {
  expect(feed("RRnn").news).toEqual([false, false]);
  expect(feed("nnn").news).toEqual([false, false, false]);
  // Only rows bound the news: a divider or a standing item under the arrival does not.
  expect(feed("RnD").news).toEqual([false]);
  expect(feed("Wn").news).toEqual([false]);
});
