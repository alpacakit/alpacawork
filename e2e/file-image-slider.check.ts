import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { seedReview, taskFolder } from "./fixture/task-state.ts";
import { test, expect, open, openFile } from "./fixtures.ts";

function prepare(root: string) {
  const folder = join(taskFolder(root, "T112"), "images");
  mkdirSync(folder, { recursive: true });
  const picture = readFileSync(new URL("./fixture/wide-report.png", import.meta.url));
  for (const name of ["first.png", "linked.png", "last.png"]) writeFileSync(join(folder, name), picture);
  const paragraphs = Array.from({ length: 32 }, (_, at) => `Paragraph ${at + 1} of the comparison.`).join("\n\n");
  writeFileSync(join(folder, "comparison.md"),
    `# Comparison\n\n${paragraphs}\n\n| View | Detail |\n| --- | --- |\n| [Result](first.png) | [Details](linked.png) |\n\n<a href="last.png">Open the original image</a>\n\n${paragraphs}\n`);
  seedReview(root, "T112", { title: "Comparison report",
    description: "![First](images/first.png)\n\n[Details](images/linked.png)\n\n![Last](images/last.png)" });
}

test.use({ isolated: true, runtimePrepare: async ({}, use) => { await use(prepare); } });

test("History slides follow the report body across embedded and linked images", async ({ page, runtime }) => {
  await open(page, runtime, "?task=T112&agent=1");
  const reader = page.getByRole("complementary");
  const modal = page.locator("[data-image-slider-modal]");
  const slide = modal.locator("[data-image-slider-current] img");
  const details = reader.getByRole("link", { name: "Details", exact: true });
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

  test("Close and browser Back return to the same place in the Markdown file", async ({ page, runtime }) => {
    await openFile(page, runtime, "T112", "images/comparison.md", "&agent=1");
    const viewer = page.locator("[data-viewer]");
    const scroll = viewer.locator("[data-viewer-scroll]");
    const result = viewer.getByRole("link", { name: "Result", exact: true });
    const details = viewer.getByRole("link", { name: "Details", exact: true });
    const modal = page.locator("[data-image-slider-modal]");
    await result.evaluate(link => link.scrollIntoView({ block: "center" }));
    const position = await scroll.evaluate(element => element.scrollTop);
    expect(position).toBeGreaterThan(0);
    const location = page.url();

    await result.tap();
    await expect(modal.locator("[data-image-slider-current] img")).toHaveAttribute("src", /first\.png/);
    await modal.getByRole("button", { name: "Close image" }).tap();
    await expect(modal).toHaveCount(0);
    await expect(page).toHaveURL(location);
    await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBe(position);

    await details.tap();
    await expect(modal.locator("[data-image-slider-current] img")).toHaveAttribute("src", /linked\.png/);
    await page.goBack();
    await expect(modal).toHaveCount(0);
    await expect(page).toHaveURL(location);
    await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBe(position);

    await viewer.getByRole("link", { name: "Open the original image" }).tap();
    await expect(modal.locator("[data-image-slider-current] img")).toHaveAttribute("src", /last\.png/);
    await expect(page).toHaveURL(location);
    await page.keyboard.press("Escape");
    await expect(modal).toHaveCount(0);
    await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBe(position);

    await page.goBack();
    await expect(viewer).toHaveCount(0);
  });
});
