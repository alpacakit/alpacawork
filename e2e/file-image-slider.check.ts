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
  const notes = Array.from({ length: 32 }, (_, at) => `Comparison note ${at + 1}.`).join("\n\n");
  seedReview(root, "T112", { title: "Comparison report",
    description: `![First](images/first.png)\n\n[Details](images/linked.png)\n\n${notes}\n\n![Last](images/last.png)` });
}

test.use({ isolated: true, runtimePrepare: async ({}, use) => { await use(prepare); } });

test("History images reserve space and load when they come into view", async ({ page, runtime }) => {
  const session = await page.context().newCDPSession(page);
  const issues: string[] = [];
  session.on("Audits.issueAdded", ({ issue }) => issues.push(issue.code));
  await session.send("Audits.enable");
  const requested = new Set<string>();
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname === "/api/tasks/T112/file") requested.add(url.searchParams.get("path") ?? "");
  });

  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  await page.route(url => url.pathname === "/api/tasks/T112/file" && url.searchParams.get("path") === "images/first.png",
    async route => { await ready; await route.continue(); });
  const reader = page.getByRole("complementary");
  const first = reader.getByRole("img", { name: "First", exact: true });
  const last = reader.getByRole("img", { name: "Last", exact: true });
  const details = reader.getByRole("link", { name: "Details", exact: true });
  const loaded = (image: HTMLImageElement) => image.complete && image.naturalWidth > 0;
  try {
    await open(page, runtime, "?task=T112&agent=1");
    await first.scrollIntoViewIfNeeded();
    await expect.poll(() => requested.has("images/first.png")).toBe(true);
    const reserved = (await first.boundingBox())!;
    const linkPosition = (await details.boundingBox())!.y;
    expect(reserved.height).toBeGreaterThan(0);
    release();
    await expect.poll(() => first.evaluate(loaded)).toBe(true);
    expect((await first.boundingBox())!.height).toBeCloseTo(reserved.height, 1);
    expect((await details.boundingBox())!.y).toBeCloseTo(linkPosition, 1);
    expect(requested.has("images/linked.png")).toBe(false);
    // The desktop Overview may request its own preview of the same file.
    await expect(last).not.toHaveAttribute("src", /.+/);
    await last.scrollIntoViewIfNeeded();
    await expect.poll(() => last.evaluate(loaded)).toBe(true);
    expect(issues).not.toContain("LazyLoadImageIssue");
  } finally {
    release();
    await session.detach();
  }
});

test("History slides follow the report body across embedded and linked images", async ({ page, runtime }) => {
  await open(page, runtime, "?task=T112&agent=1");
  const reader = page.getByRole("complementary");
  const details = reader.getByRole("link", { name: "Details", exact: true });
  const modal = page.locator("[data-image-slider-modal]");
  const slide = modal.locator("[data-image-slider-current] img");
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
    const closeImageTab = page.locator('[data-phone-panel-tabs] [data-inbox-tab="file"] [data-inbox-tab-close]');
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
    await page.locator('[data-phone-panel-tabs] [data-inbox-tab="files"]').getByRole("tab").tap();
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
