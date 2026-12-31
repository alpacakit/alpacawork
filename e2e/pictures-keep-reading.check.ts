import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cliSync } from "../tests/helpers/http-cli.ts";
import { patchTask, seedReview, taskFolder } from "./fixture/task-state.ts";
import { test, expect, open, pressFileRow } from "./fixtures.ts";

const PICTURES = 16;
const pictures = Array.from({ length: PICTURES }, (_, at) => `![Picture ${at}](p${at}.png)\n\nLine ${at} read under it.`).join("\n\n");
/** With closing words: at a column's very end, one that shrinks cannot be told from one scrolled up. */
const text = [pictures, ...Array.from({ length: 30 }, (_, at) => `Closing words ${at}.`)].join("\n\n");

function prepare(root: string) {
  const folder = taskFolder(root, "T112");
  for (let at = 0; at < PICTURES; at++)
    copyFileSync(new URL(`./fixture/${at % 2 ? "tall" : "wide"}-report.png`, import.meta.url), join(folder, `p${at}.png`));
  // The same under a name whose header is not read: a browser goes by what a picture holds.
  for (let at = 0; at < PICTURES; at++) copyFileSync(join(folder, `p${at}.png`), join(folder, `p${at}.avif`));
  writeFileSync(join(folder, "pictures.md"), text);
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

test("a report opened before its pictures have come stands from the first as it does with them", async ({ page, runtime }) => {
  seedReview(runtime.root, "T112", { title: "Pictures", description: pictures });
  await page.route(/file\?path=.*\.png/, async route => { await new Promise(done => setTimeout(done, 800)); await route.continue(); });
  // Every height the report was painted at, from the frame it first shows.
  await page.addInitScript(() => {
    const heights = Object.assign(window, { heights: new Set<number>() }).heights;
    const look = () => {
      const line = [...document.querySelectorAll("[data-report-feed] p")].find(each => each.textContent === "Line 15 read under it.");
      if (line) heights.add(Math.round((line as HTMLElement).getBoundingClientRect().top - line.closest("[data-markdown-body]")!.getBoundingClientRect().top));
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  await open(page, runtime, "?agent=1&task=T112");
  await expect.poll(() => page.getByRole("img", { name: "Picture 0", exact: true }).evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1000);
  expect(await page.evaluate(() => [...(window as unknown as { heights: Set<number> }).heights])).toHaveLength(1);
});

for (const holding of ["pictures", "pictures of unknown size", "pictures under a compared document"] as const) test(`reading History back up without a stop, a report's ${holding} coming late leave the words where they stand`, async ({ page, runtime }) => {
  let description = holding === "pictures of unknown size" ? pictures.replaceAll(".png", ".avif") : pictures;
  if (holding === "pictures under a compared document") {
    const folder = join(runtime.root, "compared"), add = (...args: string[]) => {
      const added = cliSync(runtime.origin, ["deliverable", "add", ...args], {}, folder);
      expect(added.code, added.stderr).toBe(0);
      return JSON.parse(added.stdout).id as string;
    };
    mkdirSync(folder);
    writeFileSync(join(folder, "a.txt"), "First");
    writeFileSync(join(folder, "doc.md"), "# Document\n\nWritten later.");
    const id = add("--task", "T112", "--new", "Sample", "--file", `${join(folder, "a.txt")}=A`);
    add("--id", id, "--file", `${join(folder, "doc.md")}=Doc`);
    description = `![Compared](deliverable:${id}@1..2#Doc)\n\n${pictures}`;
  }
  seedReview(runtime.root, "T112", { title: "Pictures", description });
  await page.route(/file\?path=.*\.(png|avif)/, async route => { await new Promise(done => setTimeout(done, 150)); await route.continue(); });
  await open(page, runtime, "?agent=1&task=T112");
  const feed = page.locator("[data-report-feed]");
  await expect(feed.getByText(`Line ${PICTURES - 1} read under it.`)).toBeAttached();
  if (holding === "pictures under a compared document") await expect(feed.getByText("Written later.")).toBeAttached();
  const { drifts, seen } = await feed.evaluate(async (part: HTMLElement) => {
    const lines = [...part.querySelectorAll("p")].filter(each => /^Line \d/.test(each.textContent!));
    let area = part;
    while (!(area.scrollHeight > area.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(area).overflowY))) area = area.parentElement!;
    const wait = (ms: number) => new Promise(done => setTimeout(done, ms));
    for (let go = 0; go < 2; go++) { area.scrollTop = area.scrollHeight; await wait(600); }
    // Read where a frame is laid out for good, as it is painted: after the page's own observers, by a size changed in it.
    const mark = document.body.appendChild(document.createElement("i"));
    mark.style.cssText = "position: fixed; height: 1px; width: 1px";
    let laid = () => {};
    new ResizeObserver(() => laid()).observe(mark);
    const painted = () => new Promise<void>(done => requestAnimationFrame(() => { laid = done; mark.style.width = `${mark.offsetWidth % 2 + 1}px`; }));
    await painted();
    const drifts: number[] = [];
    let seen = 0;
    for (let frame = 0; area.scrollTop > 0 && frame < 400; frame++) {
      const view = area.getBoundingClientRect(), from = area.scrollTop;
      const read = lines.map(line => ({ line, top: line.getBoundingClientRect().top })).filter(({ top }) => top > view.top + 60 && top < view.bottom - 60);
      area.scrollTop -= 24;
      const by = area.scrollTop - from;
      await painted();
      seen += read.length;
      drifts.push(...read.map(({ line, top }) => Math.round(line.getBoundingClientRect().top - top + by)));
    }
    return { drifts: drifts.filter(by => Math.abs(by) > 2), seen };
  });
  expect(seen).toBeGreaterThan(50);
  expect(drifts).toEqual([]);
});
