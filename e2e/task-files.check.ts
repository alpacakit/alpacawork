import { projectRows } from './fixture/list-rows.ts';
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Response } from "@playwright/test";
import { taskProjectedFilesSchema } from "@alpacawork/contract/control";
import { test, expect, open } from "./fixtures.ts";
import { seedReview, taskFolder } from "./fixture/task-state.ts";

// These interaction scenarios need independent rows, rather than hidden ordinary children.
test.use({ isolated: true, runtimePrepare: async ({}, use) => { await use(root => projectRows(root, ['T111'])); } });

test.use({ isolated: true });

for (const viewport of [{ width: 1440, height: 900, name: "desktop" }]) {
  test(`task-folder files and a concise report on ${viewport.name}`, async ({ page, runtime }) => {
    test.setTimeout(60_000);
    const id = "T111";
    const isTaskFiles = (response: Response) => {
      const url = new URL(response.url());
      return response.ok() && url.pathname === "/api/task/files" && url.searchParams.get("task") === id;
    };
    await page.setViewportSize(viewport);
    const initial = page.waitForResponse(isTaskFiles);
    await open(page, runtime, `?task=${id}`);
    expect(taskProjectedFilesSchema.parse(await (await initial).json()).files).toEqual([]);
    // Keep the real screen subscribed before the external write. Observe its
    // refetch after the filesystem watch makes SSE publish the files.
    const observed = page.waitForResponse(async response => isTaskFiles(response) &&
      taskProjectedFilesSchema.parse(await response.json()).files.length === 7, { timeout: 10_000 });
    void observed.catch(() => {});
    const folder = taskFolder(runtime.root, id);
    mkdirSync(join(folder, "images"));
    mkdirSync(join(folder, "notes"));
    mkdirSync(join(folder, "files"));
    writeFileSync(join(folder, "report.md"), "# Review results\n![Screen](images/chart.png)\n");
    const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9vRhcAAAAASUVORK5CYII=", "base64");
    writeFileSync(join(folder, "images", "chart.png"), image);
    writeFileSync(join(folder, "notes", "plan.md"), "# Steps\n![Screen](../images/chart.png)\n");
    writeFileSync(join(folder, "files", "old.txt"), "Earlier copy");
    writeFileSync(join(folder, "images", "screen-desktop-light.png"), image);
    writeFileSync(join(folder, "images", "screen-desktop-dark.png"), image);
    // The newest set is first; keep the loose chart ahead of the light/dark comparison.
    const comparisonTime = new Date("2026-09-25T00:00:00Z");
    const chartTime = new Date("2026-09-25T00:01:00Z");
    for (const theme of ["light", "dark"]) {
      utimesSync(join(folder, "images", `screen-desktop-${theme}.png`), comparisonTime, comparisonTime);
    }
    utimesSync(join(folder, "images", "chart.png"), chartTime, chartTime);
    mkdirSync(join(folder, "work"));
    writeFileSync(join(folder, "work", "log.txt"), "Work log");
    const before = taskProjectedFilesSchema.parse(await (await observed).json());
    expect(before.files.map(file => file.name)).toEqual(
      ["files/old.txt", "images/chart.png", "images/screen-desktop-dark.png", "images/screen-desktop-light.png",
        "notes/plan.md", "report.md", "work/log.txt"]);
    const reader = page.locator('aside[data-reader-mode="embedded"]');
    // The right column counts reader-facing deliverables separately from the folder filters.
    const panel = page.locator('[data-inbox-right-panel] [data-inbox-widget="artifacts"]');
    await expect(panel.locator('[data-widget-caption-count]')).toHaveText("5");
    await panel.locator('[data-widget-more]').click();
    await expect(panel).toContainText("notes/plan.md");
    await expect(panel).toContainText("report.md");
    await expect(panel.getByRole("button", { name: /chart\.png/ })).toBeVisible();
    await expect(panel.getByRole("button", { name: /screen-desktop-dark\.png/ })).toBeVisible();
    await expect(panel).not.toContainText("index.md");

    const folders = panel.getByRole("toolbar");
    const taskFiles = folders.getByRole("button", { name: "Task files 6", exact: true });
    const work = folders.getByRole("button", { name: "Work files 1", exact: true });
    const earlierCopy = panel.getByRole("button", { name: /files\/old\.txt/ });
    const workLog = panel.getByRole("button", { name: /log\.txt/ });
    await expect(taskFiles).toHaveAttribute("aria-pressed", "true");
    await expect(earlierCopy).toBeVisible();
    await expect(workLog).toBeHidden();

    await work.click();
    await expect(work).toHaveAttribute("aria-pressed", "true");
    await expect(workLog).toBeVisible();
    await expect(earlierCopy).toBeHidden();

    await taskFiles.click();
    await expect(taskFiles).toHaveAttribute("aria-pressed", "true");
    await expect(earlierCopy).toBeVisible();
    await expect(workLog).toBeHidden();
    const preview = panel.getByRole('button', { name: /^images\/chart\.png / }).locator('img');
    await preview.scrollIntoViewIfNeeded();
    await expect.poll(() => preview.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
    await panel.evaluate(element => element.scrollTo(0, 0));
    // A document is read in the viewer, its pictures by its own folder.
    await panel.getByRole("button", { name: /notes\/plan.md/ }).click();
    const viewer = page.locator("[data-inbox-file-scroll]");
    await expect(viewer.getByRole("img", { name: "Screen" })).toBeVisible();
    expect(await viewer.getByRole("img", { name: "Screen" }).evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
    // What is open is in the URL: Back returns to History, Forward reopens the file.
    expect(new URL(page.url()).searchParams.get("view")).toBe(`${id}/notes/plan.md`);
    await page.goBack();
    await expect(viewer).toHaveCount(0);
    await expect(panel.getByRole("button", { name: /notes\/plan.md/ })).toBeVisible();
    await page.goForward();
    await expect(viewer.getByRole("img", { name: "Screen" })).toBeVisible();
    // A link to the images folder opens its file sheet and the shared slider.
    await open(page, runtime, `?task=${encodeURIComponent(id)}&tab=files&path=${encodeURIComponent("images/")}`);
    const files = page.locator('[data-widget-page="files"]');
    const images = files.getByRole("button", { name: "images 3", exact: true });
    await expect(images).toHaveAttribute("aria-current", "true");
    await expect(page).toHaveURL(url => url.searchParams.get("path") === "images/");
    await expect(reader.locator("[data-report-feed]")).toBeVisible();
    await files.getByRole("button", { name: "screen-desktop-dark.png", exact: true }).click();
    const slider = page.locator("[data-image-slider-modal]");
    const slide = slider.locator('[data-image-slider-current] img');
    await expect(slide).toHaveAttribute("src", /screen-desktop-dark\.png/);
    await expect(slider.locator("[data-image-slider-count]")).toHaveText("3 of 3");
    const entries = await page.evaluate(() => history.length);
    await page.keyboard.press("ArrowLeft");
    await expect(slider.locator("[data-image-slider-count]")).toHaveText("2 of 3");
    expect(new URL(page.url()).searchParams.get("path")).toBe("images/");
    expect(new URL(page.url()).searchParams.get("image")).toBe("images/screen-desktop-light.png");
    // Stepping replaces the entry, so one Back leaves the slider.
    expect(await page.evaluate(() => history.length)).toBe(entries);
    await page.goBack();
    await expect(slider).toHaveCount(0);
    await expect(images).toHaveAttribute("aria-current", "true");
    await page.goForward();
    await expect(slide).toHaveAttribute("src", /screen-desktop-light\.png/);
    seedReview(runtime.root, id, { title: "File review complete", description: "Please review the task folder" });
    // A report arriving from elsewhere leaves the file sheet and its slider where they are.
    // Close the slider, then read the received report on the same connection.
    await expect(files).toHaveCount(1);
    await expect(slider).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(slider).toHaveCount(0);
    await expect(images).toHaveAttribute("aria-current", "true");
    await page.locator(`[data-read="${id}"]`).click();
    const feed = reader.locator("[data-report-feed]");
    await expect(feed.getByRole("button", { name: /File review complete/ })).toHaveAttribute("aria-expanded", "true");
    await expect(feed.getByText("Please review the task folder", { exact: true })).toBeVisible();
  });
}
