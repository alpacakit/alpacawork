import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { commandFetch } from "../tests/helpers/command-fetch.ts";
import { test, expect, open, openCoordinator, settleMotion } from "./fixtures.ts";
import { configureCoordinator, revealReplies } from "./coordinator-fixture.ts";
import { seedReview, taskFolder } from "./fixture/task-state.ts";
import { publishFixtureFiles } from "./fixture-writes.ts";
import type { Runtime } from "./server.ts";

const fixture = (name: string) => new URL(`./fixture/${name}`, import.meta.url);

function seed(runtime: Runtime, description: string, files: Record<string, string> = {}) {
  const folder = join(taskFolder(runtime.root, "T112"), "media");
  mkdirSync(folder, { recursive: true });
  for (const name of ["first.webm", "far.webm"]) copyFileSync(fixture("swipe-clip.webm"), join(folder, name));
  copyFileSync(fixture("tall-report.png"), join(folder, "tall.png"));
  copyFileSync(fixture("wide-report.png"), join(folder, "wide.png"));
  writeFileSync(join(folder, "page.html"), `<body style="margin:0"><div style="height:1200px">Page</div></body>`);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  publishFixtureFiles(runtime.root);
  seedReview(runtime.root, "T112", { title: "Media review", description });
}
/** Every media request of the page waits until `arrive`; `asked` names the files asked for. */
async function hold(page: Page) {
  let arrive = () => {};
  const arrived = new Promise<void>(resolve => { arrive = resolve; }), asked: string[] = [];
  await page.route(/media%2F|media\/|area=answers/, async route => {
    asked.push(decodeURIComponent(route.request().url()).match(/([\w.]+\.\w+)(?:&|$)/)![1]!);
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

  test("a picture far down, small or in a table, has its own size before it is asked for", async ({ page, runtime }) => {
    const sizes = { icon: [24, 24], crop: [240, 44], strip: [1600, 60], wide: [900, 600] };
    const alt = (name: string) => `${name}, in words that take more room than the picture itself has`;
    seed(runtime, [...Array.from({ length: 120 }, (_, i) => `${i}`), ...["icon", "crop", "strip"].map(name => `![${alt(name)}](media/${name}.svg)`),
      `| Before | After |\n| --- | --- |\n| ![${alt("wide")}](media/wide.svg) | ![${alt("wide")}](media/wide.svg) |`, "The end."].join("\n\n"),
      Object.fromEntries(Object.entries(sizes).map(([name, [w, h]]) => [`${name}.svg`, `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%"/></svg>`])));
    await open(page, runtime, "?agent=1&task=T112");
    const pictures = page.locator("[data-markdown-body] img");
    await expect(pictures).toHaveCount(5);
    const places = () => pictures.evaluateAll(all => all.map(img => { const { width, height } = img.getBoundingClientRect(); return [width, height].map(Math.round); }));
    expect(await pictures.evaluateAll(all => all.filter(img => !(img as HTMLImageElement).src.startsWith("data:")).length)).toBe(0);
    const far = await places();
    await page.getByText("The end.", { exact: true }).scrollIntoViewIfNeeded();
    await expect.poll(() => pictures.evaluateAll(all => all.every(img => !(img as HTMLImageElement).src.startsWith("data:") && (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0))).toBe(true);
    expect(await places()).toEqual(far);
  });

  test("an answer's late pictures and videos move no words, in the conversation and in a Task's History", async ({ page, runtime }) => {
    configureCoordinator(runtime.root);
    const source = realpathSync(mkdtempSync(join(tmpdir(), "answer-media-")));
    try {
      copyFileSync(fixture("swipe-clip.webm"), join(source, "clip.webm"));
      copyFileSync(fixture("tall-report.png"), join(source, "tall.png"));
      writeFileSync(join(source, "answer.md"), `![Clip](${source}/clip.webm)\n\n![Tall](${source}/tall.png)\n\nAfter the answer's media.`);
      const coordinator = async () => (await (await page.request.get(`${runtime.origin}/api/coordinator`)).json()).conversation;
      const id = crypto.randomUUID();
      expect((await page.request.post(`${runtime.origin}/api/coordinator/messages`, { data: { conversationId: (await coordinator()).id, id, text: `answer-from:${source}/answer.md`, attachments: [] } })).ok()).toBe(true);
      await expect.poll(async () => (await coordinator()).turns.at(-1)?.status, { timeout: 20_000 }).toBe("succeeded");
      const linked = await commandFetch(`${runtime.origin}/api/commands/coordinator/message/set`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: id, tasks: ["T112"] }) });
      expect(linked.status, await linked.text()).toBe(200);
      for (const place of ["conversation", "History"]) await test.step(place, async () => {
        const { arrive } = await hold(page);
        await open(page, runtime, place === "History" ? "?agent=1&task=T112&tab=history" : "?agent=1");
        if (place === "conversation") { await openCoordinator(page); await revealReplies(page); }
        const body = page.locator("[data-markdown-body]").filter({ hasText: "After the answer's media." }).filter({ visible: true }).first();
        await expect(body).toBeVisible();
        await settleMotion(page);
        const places = () => body.evaluate(at => [...at.querySelectorAll("[data-report-image-trigger], [data-video-frame], img, p")].map(each => {
          const { y, width, height } = each.getBoundingClientRect(); return [y - at.getBoundingClientRect().y, width, height].map(Math.round); }));
        const late = await places();
        expect(late.length).toBeGreaterThanOrEqual(4);
        arrive();
        await body.getByRole("img", { name: "Tall" }).first().scrollIntoViewIfNeeded();
        await expect.poll(() => body.evaluate(at => at.querySelector<HTMLImageElement>("img[alt=Tall]")!.naturalWidth > 0
          && [...at.querySelectorAll("video")].every(video => video.readyState >= 2))).toBe(true);
        await settleMotion(page);
        expect(await places()).toEqual(late);
        await page.unrouteAll({ behavior: "wait" });
      });
    } finally { rmSync(source, { recursive: true, force: true }); }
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
