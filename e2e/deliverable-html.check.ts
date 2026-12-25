import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deliverablePartPath } from "@alpacawork/contract";
import { cliSync } from "../tests/helpers/http-cli.ts";
import { seedCheckedDeliverable } from "./fixture-writes.ts";
import { seedReview } from "./fixture/task-state.ts";
import { expect, open, test } from "./fixtures.ts";

const name = "Interactive mockups";
const first = "画面設定";
const second = "補足資料";
const report = "Review the interactive mockups";
const viewportPage = `<!doctype html>
<style>
  body { margin: 0; }
  main { height: calc(100dvh - 1px); display: flex; flex-direction: column; }
  section { min-height: 0; flex: 1; overflow: auto; }
</style>
<main><h1>Settings</h1><section><p style="min-height:800px">Options</p><button onclick="this.textContent = 'Option selected'">Last option</button></section></main>
<script>addEventListener("resize", () => { document.body.dataset.redrawn = innerHeight; });</script>`;
const resizablePage = `<!doctype html>
<style>
  .menu > aside { display: none; position: absolute; top: 1100px; height: 60px; }
  .menu:focus-within > aside { display: block; }
</style>
<button onclick="document.querySelector('aside').hidden = !document.querySelector('aside').hidden">Toggle floating panel</button>
<aside style="position:absolute;top:940px;height:70px">Floating panel</aside>
<div class="menu" style="display:inline-block">
  <button onclick="this.focus()">Focus menu</button>
  <aside><button onclick="this.textContent='Menu option selected'">Last menu option</button></aside>
</div>
<button onclick="document.querySelector('article').hidden = !document.querySelector('article').hidden">Toggle details</button>
<article hidden style="height:900px"><p>Details</p></article>`;

test.use({ isolated: true, locale: "ja-JP" });

for (const phone of [false, true]) test.describe(phone ? "phone" : "desktop", () => {
  test.use({
    viewport: phone ? { width: 390, height: 844 } : { width: 1680, height: 1000 },
    hasTouch: phone, isMobile: phone,
  });

  test("HTML stays readable and its maximized tab closes back to the selected part and version", async ({ page, runtime }) => {
    const files = mkdtempSync(join(tmpdir(), "alpacawork-e2e-html-"));
    let id: string;
    try {
      const a = join(files, "viewport.html"), b = join(files, "expandable.html");
      writeFileSync(a, viewportPage);
      writeFileSync(b, resizablePage);
      const add = (args: string[]) => {
        const result = cliSync(runtime.origin, args);
        expect(result.code, result.stderr || result.stdout).toBe(0);
        return JSON.parse(result.stdout).id as string;
      };
      id = add(["deliverable", "add", "--task", "T112", "--new", name, "--file", `${a}=${first}`, "--file", `${b}=${second}`]);
      writeFileSync(b, resizablePage.replace("Details", "New details"));
      add(["deliverable", "add", "--id", id, "--file", `${b}=${second}`]);
      seedReview(runtime.root, "T112", { title: report, description: `[Open preview](deliverable:${id}@1#${first}?show=whole)` });
      seedCheckedDeliverable(runtime.root, "T112", id, 1);
    } finally { rmSync(files, { recursive: true, force: true }); }

    await page.addInitScript(() => {
      if (window !== window.top) return;
      localStorage.setItem("alpacawork.guide", '{"stage":"done"}');
      localStorage.setItem("alpacawork.guide.phone", '{"stage":"done"}');
    });
    await open(page, runtime, "?agent=1&task=T112");
    if (phone) {
      const grow = page.locator("[data-reader-grow]:visible");
      await grow.click();
      await expect(grow).toHaveAccessibleName("シートに戻す");
    }
    const link = page.getByText("Open preview", { exact: true }).first();
    if (!await link.isVisible()) await page.getByRole("button", { name: new RegExp(report) }).click();
    await link.click();
    const stage = page.locator(`[data-deliverable-stage="${id}"]:not([data-deliverable-embedded]):visible`);
    const preview = stage.locator("iframe[data-html-frame]");
    await expect(preview).toHaveAttribute("src", `${deliverablePartPath(id, 1, first)}?frame=1`);
    const document = preview.contentFrame();
    await expect(document.getByRole("heading", { name: "Settings" })).toBeVisible();
    const sheetScroll = stage.locator("[data-sheet-scroll]");
    const lastOption = document.getByRole("button", { name: "Last option" });
    if (phone) {
      await sheetScroll.evaluate(sheet => { sheet.scrollTop = sheet.scrollHeight; });
      await document.locator("section").evaluate(section => { section.scrollTop = section.scrollHeight; });
    }
    await lastOption.click({ timeout: 5000 });
    await expect(document.getByRole("button", { name: "Option selected" })).toBeVisible();
    await expect.poll(() => document.locator("section").evaluate(section => section.clientHeight)).toBeGreaterThan(300);
    // The page is a pixel shorter than its frame and redraws on resize: the frame fits it once and then stays.
    const fittedHeight = phone ? 632 : 749;
    const frameHeight = () => document.locator("html").evaluate(html => html.clientHeight);
    await expect.poll(frameHeight).toBe(fittedHeight);
    await document.locator("html").evaluate(async () => {
      for (let frame = 0; frame < 20; frame++) await new Promise(requestAnimationFrame);
    });
    expect(await frameHeight()).toBe(fittedHeight);
    // The frame's growing with its page and the tab of its own are the same code at both widths.
    if (phone) return;

    const picker = stage.locator("[data-deliverable-items]:visible");
    if (await picker.locator("[data-open-item-sheet]").isVisible()) await picker.locator("[data-open-item-sheet]").click({ timeout: 5000 });
    await page.locator(`[data-deliverable-item="${second}"]:visible`).click();
    await expect(preview).toHaveAttribute("src", `${deliverablePartPath(id, 1, second)}?frame=1`);
    const toggle = document.getByRole("button", { name: "Toggle details" });
    const height = () => preview.evaluate(frame => frame.getBoundingClientRect().height);
    const floating = document.getByRole("button", { name: "Toggle floating panel" });
    await expect.poll(height).toBe(1010);
    const fitsFloating = () => document.locator("aside").first().evaluate(panel =>
      panel.getBoundingClientRect().bottom <= panel.ownerDocument.documentElement.clientHeight);
    await expect.poll(fitsFloating).toBe(true);
    const menu = document.getByRole("button", { name: "Focus menu" });
    await menu.focus();
    await expect.poll(height).toBe(1160);
    await document.getByRole("button", { name: "Last menu option" }).click();
    await expect(document.getByRole("button", { name: "Menu option selected" })).toBeVisible();
    await floating.focus();
    await expect.poll(height).toBe(1010);
    await floating.click();
    await expect.poll(height).toBeLessThan(200);
    await floating.click();
    await expect.poll(height).toBe(1010);
    await floating.click();
    await expect.poll(height).toBeLessThan(200);
    await toggle.click();
    await expect.poll(height).toBeGreaterThan(900);
    await toggle.click();
    await expect.poll(height).toBeLessThan(200);

    await stage.getByRole("button", { name: "HTMLを別タブで最大化" }).click();
    const htmlTab = page.locator('[data-inbox-tab="deliverable-html"]:visible');
    await expect(htmlTab.getByRole("tab")).toHaveAttribute("aria-selected", "true");
    await expect(stage).toHaveCount(0);
    const fill = page.locator("iframe[data-html-frame]:visible");
    await expect(fill).toHaveAttribute("src", `${deliverablePartPath(id, 1, second)}?frame=1`);
    await expect(fill).toHaveAttribute("sandbox", "allow-scripts");
    await expect.poll(() => fill.evaluate(frame => frame.getBoundingClientRect().height)).toBeGreaterThan(500);
    await fill.contentFrame().getByRole("button", { name: "Toggle details" }).click();
    await expect(fill.contentFrame().getByText("Details", { exact: true })).toBeVisible();

    await htmlTab.locator("[data-inbox-tab-close]").click();
    await expect(preview).toHaveAttribute("src", `${deliverablePartPath(id, 1, second)}?frame=1`);
    await expect(page.locator('[data-inbox-tab="deliverable-html"]')).toHaveCount(0);

    await open(page, runtime, "?agent=1&task=T112&view=checklist:T112/C1");
    const embedded = page.locator(`[data-deliverable-stage="${id}"][data-deliverable-embedded]:visible`);
    await expect(embedded.locator("iframe")).toBeVisible();
    const embeddedPicker = embedded.locator("[data-open-item-sheet]:visible");
    if (await embeddedPicker.count()) await embeddedPicker.click();
    await page.locator(`[data-deliverable-item="${second}"]:visible`).click();
    const embeddedPreview = embedded.locator("iframe[data-html-frame]");
    await expect(embeddedPreview).toHaveAttribute("src", `${deliverablePartPath(id, 1, second)}?frame=1`);
    await embedded.getByRole("button", { name: "HTMLを別タブで最大化" }).click();
    await expect(fill).toHaveAttribute("src", `${deliverablePartPath(id, 1, second)}?frame=1`);
    await htmlTab.locator("[data-inbox-tab-close]").click();
    await expect(embeddedPreview).toHaveAttribute("src", `${deliverablePartPath(id, 1, second)}?frame=1`);
  });
});
