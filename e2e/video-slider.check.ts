import { commandFetch as fetch } from "../tests/helpers/command-fetch.ts";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { test, expect, open, swipe, waitForSliderArrival } from "./fixtures.ts";
import { decideValues } from "../tests/helpers/task-values.ts";
import { patchTask, seedQuestion, seedReview, taskFolder } from "./fixture/task-state.ts";
import { publishFixtureFiles } from "./fixture-writes.ts";
import type { Runtime } from "./server.ts";

// Eight seconds, 640×360, with a quiet tone: long enough to seek and catch sound left behind after leaving a slide.
const clip = new URL("./fixture/swipe-clip.webm", import.meta.url);
const small = new URL("./fixture/swipe-small.webm", import.meta.url);
const png = readFileSync(new URL("./fixture/wide-report.png", import.meta.url));
const modal = (page: Page) => page.locator("[data-image-slider-modal]");
const video = (page: Page) => modal(page).locator("video[data-image-slider-large]");
const count = (page: Page) => modal(page).locator("[data-image-slider-count]");
const ready = async (element: Locator) => expect.poll(() => element.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
const stopped = async (page: Page) => expect.poll(() => page.locator("video[data-task-video]").evaluateAll(videos => videos.every(v => (v as HTMLVideoElement).paused))).toBe(true);
async function settled(page: Page) {
  // Selection precedes arrival. Two equal track positions can belong to a delayed frame or an edge bounce.
  // Independent strokes start at the selected picture, through the same arrival boundary as other viewer checks.
  await waitForSliderArrival(modal(page));
}
async function across(page: Page, element: Locator, next = true) {
  await settled(page);
  const b = (await element.boundingBox())!;
  const y = b.y + b.height / 2;
  await swipe(page, { x: b.x + b.width * (next ? .85 : .15), y }, { x: b.x + b.width * (next ? .15 : .85), y });
}
async function seed(runtime: Runtime, task = "T111", first = clip) {
  const folder = join(taskFolder(runtime.root, task), "media");
  mkdirSync(folder, { recursive: true });
  copyFileSync(first, join(folder, "a.webm"));
  copyFileSync(small, join(folder, "b.webm"));
  writeFileSync(join(folder, "c.png"), png);
  publishFixtureFiles(runtime.root);
  await expect.poll(async () => {
    const view = await (await fetch(`${runtime.origin}/api/task/files?task=${task}`)).json() as { files: { name: string }[] };
    return view.files.filter(file => file.name.startsWith("media/")).length;
  }).toBe(3);
}

test.use({ isolated: true });
test.describe.configure({ timeout: 45_000 });
test.describe("phone video previews and the shared slider", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("a question gives its title the full width when open and shows the video duration beside the folded preview", async ({ page, runtime }) => {
    await seed(runtime, "T112");
    patchTask(runtime.root, "T112", { state: "doing", values: decideValues(["Use this clip?", ["Yes", "Use it"], ["No", "Skip it"]]) });
    seedQuestion(runtime.root, "T112", { to: "user", title: "Video choice", description: "Choose a clip.\n\n![Clip](media/a.webm)" });
    await open(page, runtime, "?agent=1&task=T112");
    const head = page.locator("[data-record-head]").filter({ hasText: "Video choice" });
    const body = page.getByText("Choose a clip.", { exact: true });
    await expect(body).toBeVisible();
    const title = await head.locator("[data-row-words]").boundingBox();
    expect(title!.width).toBeCloseTo((await body.boundingBox())!.width, 0);
    await head.locator('[data-record-toggle][aria-expanded="true"]').tap();
    const duration = head.getByText("0:08", { exact: true });
    await expect(duration).toBeVisible();
    await expect(head.locator("canvas")).toBeVisible();
    const frame = await head.locator("canvas").boundingBox();
    const time = await duration.boundingBox();
    expect(time!.x).toBeGreaterThan(frame!.x + frame!.width);
    expect(time!.height).toBeLessThan(frame!.height);

    const folded = await head.locator("[data-row-words]").boundingBox();
    expect(folded!.width).toBeCloseTo(title!.width, 0);
    expect(frame!.y).toBeGreaterThanOrEqual(folded!.y + folded!.height);
  });

  test("a report's video whose data does not come still shows its box and play button, open or folded", async ({ page, runtime }) => {
    await seed(runtime, "T112");
    seedReview(runtime.root, "T112", { title: "Video review", description: "![Video A](media/a.webm)" });
    let arrive = () => {};
    const arrived = new Promise<void>(resolve => { arrive = resolve; });
    await page.route(/\.webm/, async route => { await arrived; await route.continue(); });
    await open(page, runtime, "?agent=1&task=T112");
    const frame = page.locator("[data-video-frame]");
    // Opacity is the whole fault, and `toBeVisible` passes at 0.
    const seen = (mark: Locator) => mark.evaluate(element => {
      let opacity = getComputedStyle(element).visibility === "visible" ? 1 : 0;
      for (let each: Element | null = element; each; each = each.parentElement) opacity *= Number(getComputedStyle(each).opacity);
      return opacity;
    });
    const play = frame.locator("[data-video-play]");
    await expect.poll(() => seen(play)).toBe(1);
    expect(await frame.locator("video").evaluate((v: HTMLVideoElement) => v.readyState)).toBe(0);
    // Folded, the row's small picture of the same video waits for the same data.
    const head = page.locator("[data-record-head]").filter({ hasText: "Video review" });
    await head.locator('[data-record-toggle][aria-expanded="true"]').tap();
    const small = head.locator("canvas").locator("xpath=..");
    await expect.poll(() => seen(small)).toBe(1);
    const late = (await small.boundingBox())!;
    arrive();
    await expect(head.getByText("0:08", { exact: true })).toBeVisible();
    expect((await small.boundingBox())!.x).toBeCloseTo(late.x, 0);
    await head.locator('[data-record-toggle][aria-expanded="false"]').tap();
    await ready(frame.locator("video"));
    expect(await seen(play)).toBe(1);
  });

  test("a sent report uses the shared gallery for video swipes and returns to the report on close", async ({ page, runtime }) => {
    await seed(runtime, "T112");
    seedReview(runtime.root, "T112", { title: "Video review", description: "![Video A](media/a.webm)\n![Image](media/c.png)\n![Video B](media/b.webm)" });
    await open(page, runtime, "?agent=1&task=T112");
    await page.locator('[data-report-image-trigger][data-image-path="media/a.webm"]').tap();
    await ready(video(page));
    await expect(count(page)).toHaveText("1 of 3");
    await across(page, video(page));
    await expect(count(page)).toHaveText("2 of 3");
    await across(page, modal(page).locator("img[data-image-slider-large]"));
    await expect(count(page)).toHaveText("3 of 3");
    await ready(video(page));
    await across(page, video(page));
    await expect(count(page)).toHaveText("3 of 3");
    await stopped(page);
    await across(page, video(page), false);
    await expect(count(page)).toHaveText("2 of 3");
    await modal(page).locator("[data-image-slider-close]").tap();
    await expect(modal(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Video review/ })).toBeVisible();
    expect(new URL(page.url()).searchParams.get("image")).toBeNull();
    await stopped(page);

    // A narrow report must keep the expand button on the same line as play, even when the time needs two lines.
    const player = page.locator("[data-video-frame]").first();
    await player.evaluate(element => { element.style.maxWidth = "204px"; });
    await expect(player.locator("[data-video-time]")).toContainText("/");
    const play = await player.locator("[data-video-play]").boundingBox();
    const expand = await player.locator("[data-video-grow]").boundingBox();
    expect(expand!.y).toBeCloseTo(play!.y, 0);

    // The preview fades below the title without moving the status it stands beside.
    const head = page.locator("[data-record-head]").filter({ hasText: "Video review" });
    const statusTop = () => head.evaluate(row => row.querySelector("[data-row-end-words]")!.getBoundingClientRect().top - row.getBoundingClientRect().top);
    const opened = await statusTop();
    await head.locator('[data-record-toggle][aria-expanded="true"]').tap();
    await expect(head.locator("[data-row-attachments]")).toHaveCSS("opacity", "1");
    expect(await statusTop()).toBeCloseTo(opened, 0);
  });
});
