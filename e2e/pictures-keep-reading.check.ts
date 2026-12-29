import { copyFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { patchTask, seedReview, taskFolder } from "./fixture/task-state.ts";
import { test, expect, open, pressFileRow } from "./fixtures.ts";

/** Closing words follow them: at a column's very end, one that shrinks cannot be told from one scrolled up. */
const PICTURES = 16;

function prepare(root: string) {
  const folder = taskFolder(root, "T112");
  const text = Array.from({ length: PICTURES }, (_, at) => {
    copyFileSync(new URL(`./fixture/${at % 2 ? "tall" : "wide"}-report.png`, import.meta.url), join(folder, `p${at}.png`));
    return `![Picture ${at}](p${at}.png)\n\nLine ${at} read under it.`;
  }).concat(Array.from({ length: 30 }, (_, at) => `Closing words ${at}.`)).join("\n\n");
  writeFileSync(join(folder, "pictures.md"), text);
  seedReview(root, "T112", { title: "Pictures", description: "See the file." });
  patchTask(root, "T112", { values: { goal: text } });
}

test.use({ isolated: true, viewport: { width: 1440, height: 900 }, runtimePrepare: async ({}, use) => { await use(prepare); } });

for (const where of ["a task's context", "a file"] as const) test(`reading back up ${where}, pictures getting their size above leave the words where they stand`, async ({ page, runtime }) => {
  // Not every browser keeps what is read in place by itself: none does here.
  await page.addInitScript(() => addEventListener("DOMContentLoaded", () => {
    document.head.append(Object.assign(document.createElement("style"), { textContent: "* { overflow-anchor: none !important; }" }));
  }));
  if (where === "a file") await pressFileRow(page, runtime, "T112", "pictures.md", "&agent=1");
  else await open(page, runtime, "?agent=1&task=T112&tab=about");
  const column = page.locator(where === "a file" ? "[data-inbox-file-scroll]" : '[data-widget-page="context"]');
  await expect(column.getByText(`Line ${PICTURES - 1} read under it.`)).toBeAttached();
  const drifts = await column.evaluate(async (area: HTMLElement) => {
    const settle = () => new Promise(done => setTimeout(done, 150));
    const lines = () => [...area.querySelectorAll("p")].filter(each => /^Line \d/.test(each.textContent!));
    area.scrollTop = area.scrollHeight;
    await settle();
    const drifts: number[] = [];
    for (let step = 0; area.scrollTop > 0 && step < 60; step++) {
      const view = area.getBoundingClientRect();
      area.scrollTop -= 120;
      const read = lines().filter(each => { const { top, bottom } = each.getBoundingClientRect(); return top > view.top + 60 && bottom < view.bottom; });
      const before = read.map(each => each.getBoundingClientRect().top);
      await settle();
      drifts.push(...read.map((each, at) => Math.round(each.getBoundingClientRect().top - before[at]!)));
    }
    return drifts;
  });
  expect(drifts.length).toBeGreaterThan(5);
  expect(drifts.filter(by => Math.abs(by) > 2)).toEqual([]);
});
