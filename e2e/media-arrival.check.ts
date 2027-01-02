import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { test, expect, open } from "./fixtures.ts";
import { seedReview, taskFolder } from "./fixture/task-state.ts";
import { publishFixtureFiles } from "./fixture-writes.ts";
import type { Runtime } from "./server.ts";

const fixture = (name: string) => new URL(`./fixture/${name}`, import.meta.url);

function seed(runtime: Runtime, description: string) {
  const folder = join(taskFolder(runtime.root, "T112"), "media");
  mkdirSync(folder, { recursive: true });
  for (const name of ["first.webm", "far.webm"]) copyFileSync(fixture("swipe-clip.webm"), join(folder, name));
  copyFileSync(fixture("tall-report.png"), join(folder, "tall.png"));
  copyFileSync(fixture("wide-report.png"), join(folder, "wide.png"));
  writeFileSync(join(folder, "page.html"), `<body style="margin:0"><div style="height:1200px">Page</div></body>`);
  publishFixtureFiles(runtime.root);
  seedReview(runtime.root, "T112", { title: "Media review", description });
}
/** Every media request of the page waits until `arrive`; `asked` names the files asked for. */
async function hold(page: Page) {
  let arrive = () => {};
  const arrived = new Promise<void>(resolve => { arrive = resolve; }), asked: string[] = [];
  await page.route(/media%2F|media\//, async route => {
    asked.push(decodeURIComponent(route.request().url()).match(/media\/([\w.]+)/)![1]!);
    await arrived;
    await route.continue();
  });
  return { arrive, asked };
}

test.use({ isolated: true });
for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) test.describe(`at ${viewport.width}px`, () => {
  test.use({ viewport, hasTouch: viewport.width < 800, isMobile: viewport.width < 800 });

  test("late pictures and videos take the room they then fill, and move no words", async ({ page, runtime }) => {
    seed(runtime, ["![Clip](media/first.webm)", "After the video.", "![Wide](media/wide.png)", "After the picture.",
      '<p><img src="media/tall.png" alt="Tall" width="200"></p>', "After the HTML picture."].join("\n\n"));
    const { arrive } = await hold(page);
    await open(page, runtime, "?agent=1&task=T112");
    const words = ["After the video.", "After the picture.", "After the HTML picture."].map(text => page.getByText(text, { exact: true }));
    const media = page.locator("[data-video-frame], [data-video-frame] video, img[alt=Wide], img[alt=Tall]");
    await expect(media).toHaveCount(4);
    await expect(words[2]!).toBeAttached();
    const places = async () => [await media.evaluateAll(all => all.map(each => { const { width, height } = each.getBoundingClientRect(); return [width, height].map(Math.round); })),
      await words[0]!.evaluate((first, rest) => rest.map(each => Math.round(each!.getBoundingClientRect().y - first.getBoundingClientRect().y)), await Promise.all(words.map(each => each.elementHandle()))),
      await words[0]!.evaluate(first => Math.round(first.getBoundingClientRect().y - document.querySelector("[data-video-frame]")!.getBoundingClientRect().y))];
    const late = await places();
    const tint = () => page.locator("img[alt=Tall]").evaluate(img => getComputedStyle(img).backgroundColor);
    expect(await tint()).not.toBe("rgba(0, 0, 0, 0)");
    expect(await page.locator("[data-video-frame] video").evaluate((v: HTMLVideoElement) => v.readyState)).toBe(0);
    arrive();
    await page.locator("img[alt=Tall]").scrollIntoViewIfNeeded();
    await expect.poll(() => page.evaluate(() => [...document.querySelectorAll<HTMLImageElement>("img[alt=Wide], img[alt=Tall]")].every(img => img.naturalWidth > 0)
      && document.querySelector<HTMLVideoElement>("[data-video-frame] video")!.readyState >= 2)).toBe(true);
    expect(await places()).toEqual(late);
    expect(await tint()).toBe("rgba(0, 0, 0, 0)");
  });

  if (viewport.width < 800) test("an HTML page opened again takes the height it had from the first", async ({ page, runtime }) => {
    seed(runtime, "![Page](media/page.html)\n\nAfter the page.");
    await open(page, runtime, "?agent=1&task=T112");
    const frame = page.locator("iframe[data-html-frame]");
    await expect.poll(async () => (await frame.boundingBox())?.height).toBe(1200);
    const { arrive } = await hold(page);
    await page.getByRole("tab", { name: /Overview/ }).or(page.getByRole("button", { name: /Overview/ })).first().click();
    await expect(frame).toBeHidden();
    await page.goBack();
    await expect(frame).toBeVisible();
    expect((await frame.boundingBox())!.height).toBe(1200);
    arrive();
  });

  test("a video far down is asked for as it comes near, and one picked at a time before it came starts there", async ({ page, runtime }) => {
    seed(runtime, ["![Clip](media/first.webm)", ...Array.from({ length: 120 }, (_, i) => `${i}`), "![Far](media/far.webm)"].join("\n\n"));
    const { arrive, asked } = await hold(page);
    await open(page, runtime, "?agent=1&task=T112");
    const first = page.locator("[data-video-frame]").first(), far = page.locator("[data-video-frame]").last();
    await expect.poll(() => asked).toContain("first.webm");
    await expect(first.getByText("/ 0:08")).toBeVisible();
    await first.locator("[data-video-seek]").focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(first.getByText("0:02", { exact: true })).toBeVisible();
    arrive();
    await expect.poll(() => first.locator("video").evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
    expect(await first.locator("video").evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(2, 1);
    expect(asked).not.toContain("far.webm");
    await far.scrollIntoViewIfNeeded();
    await expect.poll(() => far.locator("video").evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
  });
});
