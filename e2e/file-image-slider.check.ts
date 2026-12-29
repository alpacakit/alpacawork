import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { seedReview, taskFolder } from "./fixture/task-state.ts";
import { test, expect, open, openFile, openOtherOnPhone } from "./fixtures.ts";

const LONG = "A phone's screen with every item of the settings in one list, seen from the heading at its top to the button at its end";

function prepare(root: string) {
  const folder = join(taskFolder(root, "T112"), "images");
  mkdirSync(folder, { recursive: true });
  const picture = readFileSync(new URL("./fixture/wide-report.png", import.meta.url));
  for (const name of ["first.png", "linked.png", "last.png"]) writeFileSync(join(folder, name), picture);
  copyFileSync(new URL("./fixture/tall-report.png", import.meta.url), join(folder, "tall.png"));
  const paragraphs = Array.from({ length: 32 }, (_, at) => `Paragraph ${at + 1} of the comparison.`).join("\n\n");
  writeFileSync(join(folder, "comparison.md"),
    `# Comparison\n\n${paragraphs}\n\n| View | Detail |\n| --- | --- |\n| [Result](first.png) | [Details](linked.png) |\n\n<a href="last.png">Open the original image</a>\n\n${paragraphs}\n`);
  const notes = Array.from({ length: 32 }, (_, at) => `Comparison note ${at + 1}.`).join("\n\n");
  seedReview(root, "T112", { title: "Comparison report",
    description: `![First](images/first.png)\n\n[Details](images/linked.png)\n\n${notes}\n\n![Last](images/last.png)\n\n![${LONG}](images/tall.png)` });
}

test.use({ isolated: true, runtimePrepare: async ({}, use) => { await use(prepare); } });

test("History slides follow the report body across embedded and linked images", async ({ page, runtime }) => {
  await open(page, runtime, "?task=T112&agent=1");
  const reader = page.getByRole("complementary");
  const details = reader.getByRole("link", { name: "Details", exact: true });
  const modal = page.locator("[data-image-slider-modal]");
  const slide = modal.locator("[data-image-slider-current] img");
  // The picture (1000 x 100) stands in a room of its own shape, with nothing left empty above and under it.
  const first = reader.getByRole("img", { name: "First", exact: true });
  await expect.poll(() => first.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1000);
  const room = (await first.boundingBox())!;
  expect(room.width / room.height).toBeCloseTo(10, 0);
  // A caption longer than its picture is wide folds under it, rather than widening the frame past the picture.
  const tall = reader.getByRole("img", { name: LONG, exact: true });
  await tall.scrollIntoViewIfNeeded();
  await expect.poll(() => tall.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(250);
  const picture = (await tall.boundingBox())!, frame = (await tall.locator("xpath=ancestor::figure").boundingBox())!;
  expect(frame.width - picture.width).toBeLessThan(24);
  await reader.getByRole("button", { name: "First", exact: true }).click();
  await expect(slide).toHaveAttribute("alt", "First");
  await modal.getByRole("button", { name: "Next image" }).click();
  await expect(slide).toHaveAttribute("alt", "Details");
  await modal.getByRole("button", { name: "Next image" }).click();
  await expect(slide).toHaveAttribute("alt", "Last");
  await modal.getByRole("button", { name: "Close image" }).click();
  await expect(modal).toHaveCount(0);
  await expect(details).toBeVisible();
  await page.goForward();
  await expect(slide).toHaveAttribute("alt", "Last");
  await page.goBack();
  await expect(modal).toHaveCount(0);
  await details.click();
  await expect(slide).toHaveAttribute("alt", "Details");
  await modal.getByRole("button", { name: "Previous image" }).click();
  await expect(slide).toHaveAttribute("alt", "First");
});

test.describe("phone file viewer", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("closing an image tab returns to its folder from the list and a direct link", async ({ page, runtime }) => {
    const start = "?agent=1&task=T112&tab=files";
    const folder = page.locator('[data-phone-panel="files"] [data-seg="images/"]');
    const thumbnail = page.locator('[data-phone-panel="files"]').getByRole("button", { name: "first.png", exact: true });
    const image = page.locator('[data-phone-panel="file"] img');
    const closeImageTab = page.locator('[data-viewer-dock-sheet][data-open] [data-phone-opened] [data-inbox-tab="file"] [data-inbox-tab-close]');
    const expectFolder = async () => {
      await expect(folder).toHaveAttribute("aria-current", "true");
      await expect(image).toHaveCount(0);
      await expect(page).toHaveURL(url => url.searchParams.get("path") === "images/" && !url.searchParams.has("view"));
    };
    const expectImage = async () => {
      await expect(image).toHaveAttribute("src", /first\.png/);
      await expect(page).toHaveURL(url => url.searchParams.get("view") === "T112/images/first.png");
    };

    await open(page, runtime, start);
    await folder.tap();
    await expectFolder();
    await thumbnail.tap();
    await expectImage();
    await page.goBack();
    await expect(folder).not.toHaveAttribute("aria-current", "true");
    await expect(image).toHaveCount(0);
    await page.goForward();
    await expectImage();
    await closeImageTab.tap();
    await expectFolder();

    await thumbnail.tap();
    await expectImage();
    await openOtherOnPhone(page, "files");
    await expectFolder();

    await open(page, runtime, `${start}&path=images%2F&view=T112%2Fimages%2Ffirst.png`);
    await expectImage();
    await page.goBack();
    await expectFolder();
    await page.goForward();
    await expectImage();
    await closeImageTab.tap();
    await expectFolder();
  });

  test("a tab press and browser Back return to the same place in the Markdown file", async ({ page, runtime }) => {
    const viewer = await openFile(page, runtime, "T112", "images/comparison.md", "&agent=1");
    const scroll = viewer.locator("[data-inbox-file-scroll]");
    const result = viewer.getByRole("link", { name: "Result", exact: true });
    await result.evaluate(link => link.scrollIntoView({ block: "center" }));
    const position = await scroll.evaluate(element => element.scrollTop);
    expect(position).toBeGreaterThan(0);
    const expectPlace = async () => {
      await expect(page).toHaveURL(url => url.searchParams.get("view") === "T112/images/comparison.md");
      await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBe(position);
    };
    // A phone opens a linked picture as its own tab of the panel.
    const picture = (name: RegExp) => expect(viewer.getByRole("img")).toHaveAttribute("src", name);

    await result.tap();
    await picture(/first\.png/);
    await openOtherOnPhone(page, "file", "comparison.md");
    await expectPlace();

    for (const [link, name] of [["Details", /linked\.png/], ["Open the original image", /last\.png/]] as const) {
      await viewer.getByRole("link", { name: link, exact: true }).tap();
      await picture(name);
      await page.goBack();
      await expectPlace();
    }
  });
});
