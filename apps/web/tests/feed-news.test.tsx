import { expect, test } from "vitest";
import { feedNews } from "../src/features/reader/feed-news";

/** History's rows, newest first: `R` a report, `D` a day's divider, `W` a row standing above the reports, `n` arriving. */
function feed(rows: string) {
  const list = document.createElement("ol");
  const items = [...rows].map((kind, at) => {
    const item = document.createElement("li");
    item.dataset.motionKey = `${kind}${at}`;
    if (kind === "R" || kind === "n") item.dataset.reportKey = `${kind}${at}`;
    list.append(item);
    return { kind, item };
  });
  const stayed = items.filter(({ kind }) => kind !== "n").map(({ item }) => item);
  const arriving = items.filter(({ kind }) => kind === "n").map(({ item }) => item);
  return { stayed, news: arriving.map(item => feedNews(item, stayed)) };
}

test("a row arriving above every report that was there is news", () => {
  expect(feed("WnRR").news).toEqual([true]);
});

test("a row landing inside a turn under a newer report is news as well, as a row arriving at the top is", () => {
  // A reply to your words, drawn under the owner's newer report: it was drawn as nothing before.
  expect(feed("RnR").news).toEqual([true]);
  expect(feed("RRnnR").news).toEqual([true, true]);
});

test("older rows read under every report, and the rows filling an empty feed, are not news", () => {
  expect(feed("RRnn").news).toEqual([false, false]);
  expect(feed("nnn").news).toEqual([false, false, false]);
  // Only reports bound the news: a divider or a standing row under the arrival does not.
  expect(feed("RnD").news).toEqual([false]);
  expect(feed("Wn").news).toEqual([false]);
});
