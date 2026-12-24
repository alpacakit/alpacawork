import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { ControlStore } from "@alpacawork/db";
import { appendChecklistEvent } from "@alpacawork/backend/test-dist/control/checklist-events.js";
import { patchTask, taskFolder } from "./fixture/task-state.ts";
import type { Locator } from "@playwright/test";
import { test, expect, settleMotion, swipe } from "./fixtures.ts";

async function expectShareActionsToFit(card: Locator) {
  const actions = card.getByRole("button", { name: /^(Post to (X|Bluesky|Threads)|Copy|Save)$/ });
  await expect(actions).toHaveCount(5);
  await expect.poll(() => actions.evaluateAll(buttons => {
    const bounds = buttons[0]?.closest("[data-analysis-layer]")?.getBoundingClientRect();
    if (!bounds) return false;
    return buttons.every(button => {
      const { left, right } = button.getBoundingClientRect();
      return left >= bounds.left && right <= bounds.right;
    });
  })).toBe(true);
}

/** Close `sheet` and see its picture, frame by frame, only go down from where it stood, never out and back up. */
async function expectSheetToSink(page: import("@playwright/test").Page, sheet: Locator) {
  await settleMotion(page, sheet);
  const sinking = page.evaluate(() => new Promise<number[]>(done => {
    const tops: number[] = [], until = performance.now() + 600;
    const frame = () => {
      const picture = document.querySelector("[data-still-copy].pane-sheet");
      if (picture) tops.push(picture.getBoundingClientRect().top);
      if (performance.now() < until) requestAnimationFrame(frame); else done(tops);
    };
    requestAnimationFrame(frame);
  }));
  await sheet.getByRole("button", { name: "Close", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  const tops = await sinking;
  expect(tops.length).toBeGreaterThan(1);
  expect(tops).toEqual([...tops].sort((first, next) => first - next));
}

test("closing a shared card from a direct link leaves its task list open, and each sheet sinks as it goes", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${runtime.origin}/?face=analysis&list=finished&card=7d`);
  await expectSheetToSink(page, page.getByRole("dialog", { name: "Share" }));
  const list = page.getByRole("dialog", { name: "Finished tasks" });
  await expect(list).toBeVisible();
  await expectSheetToSink(page, list);
});

/** A sideways wheel over the analysis once its rows are drawn: the face stays where it is. */
async function noSidewaysSlide(page: import("@playwright/test").Page, origin: string) {
  await page.goto(`${origin}/?face=analysis`);
  const face = page.locator("[data-list-scroll]");
  await expect(face.locator("[data-answer] [data-row]").first()).toBeVisible();
  const box = (await face.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 100);
  for (let turn = 0; turn < 2; turn++) {
    await page.mouse.wheel(40, 0);
    await page.waitForTimeout(200);
    expect(await face.evaluate(node => node.scrollLeft)).toBe(0);
  }
}

test("a service's button says what became of the picture, then opens that service's post screen with the card's sentence", async ({ page, context, runtime }) => {
  await context.route(/^https:\/\/(x\.com|bsky\.app|www\.threads\.com)\//, route => route.fulfill({ body: "" }));
  await page.goto(`${runtime.origin}/?face=analysis`);
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const card = page.locator('[data-analysis-layer="card"]');
  await expect(card.getByRole("img", { name: /^AI task summary/ })).toBeVisible();
  const posted = async (opened: Promise<import("@playwright/test").Page>, start: string) => {
    const url = (await opened).url();
    expect(url.startsWith(start)).toBe(true);
    expect(decodeURIComponent(url.slice(start.length))).toMatch(/#alpacawork$/);
  };
  // Left alone, the post opens by itself once its few seconds have run; the picture's fate stands until then.
  let opened = page.waitForEvent("popup", { timeout: 6000 });
  await card.getByRole("button", { name: "Post to X" }).click();
  await expect(card.getByRole("status")).toContainText(/Image (copied|saved)/);
  await expect(card.getByText(/^Opening X in/)).toBeVisible();
  await posted(opened, "https://x.com/intent/post?text=");
  // What to do there stays said on the page until it is closed.
  await expect(card.getByRole("status")).toContainText(/Image (copied|saved)/);
  await card.getByRole("button", { name: "OK", exact: true }).click();
  await expect(card.getByRole("status")).toHaveCount(0);
  // Cancel keeps the page where it is.
  await card.getByRole("button", { name: "Post to Bluesky" }).click();
  await card.getByRole("button", { name: "Cancel" }).click();
  await expect(card.getByRole("status")).toHaveCount(0);
  for (const [name, start] of [["Bluesky", "https://bsky.app/intent/compose?text="], ["Threads", "https://www.threads.com/intent/post?text="]] as const) {
    opened = page.waitForEvent("popup", { timeout: 2000 });
    await card.getByRole("button", { name: `Post to ${name}` }).click();
    await card.getByRole("button", { name: "Open now" }).click();
    await posted(opened, start);
    await card.getByRole("button", { name: "OK", exact: true }).click();
  }
  // Where the browser stops the tab, the service is offered to open by hand.
  await page.evaluate(() => { window.open = () => null; });
  await card.getByRole("button", { name: "Post to Threads" }).click();
  await card.getByRole("button", { name: "Open now" }).click();
  await expect(card.getByRole("button", { name: "Open Threads" })).toBeVisible();
});

test("the share card uses the desktop tab strip when the side column cannot dock", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${runtime.origin}/?face=analysis`);
  await expect(page.locator("[data-desk-slot]")).toHaveCount(1);
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const card = page.locator('[data-desk-slot="right.top"] [data-analysis-layer="card"]');
  await expectShareActionsToFit(card);
  await expect(page.getByRole("tab", { name: "Analysis", exact: true })).toBeVisible();
  await page.setViewportSize({ width: 760, height: 720 });
  const strip = page.locator('[data-desk-strip-tab="analysis-card"]');
  await expect(strip).toBeVisible();
  await strip.click();
  await expect(card).toBeVisible();
  await expectShareActionsToFit(card);
  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();
  await expect(strip).toBeVisible();
});

const task = `T${111}`;
const checkItem = "C1";
const body = "The invoice preview shows the amount due.";
const latestBody = "The latest invoice preview also shows the currency.";
const code = "export const total = 42;";
const patch = [
  "diff --git a/receipt.txt b/receipt.txt", "--- a/receipt.txt", "+++ b/receipt.txt",
  "@@ -1 +1 @@", "-No total shown", "+Total due: 42", "",
].join("\n");

const analysisTaskTest = test.extend({
  isolated: true,
  runtimePrepare: async ({}, use) => {
    const codeRoot = mkdtempSync(join(tmpdir(), "receipt-code-"));
    try { await use(root => prepareAnalysisTask(root, codeRoot)); }
    finally { rmSync(codeRoot, { recursive: true, force: true }); }
  },
});

function prepareAnalysisTask(root: string, codeRoot: string) {
  const codePath = join(codeRoot, "receipt.ts");
  writeFileSync(codePath, code);
  for (const extension of ["diff", "patch"]) writeFileSync(join(taskFolder(root, task), `receipt.${extension}`), patch);
  const configPath = join(root, "config.yaml");
  const config = parse(readFileSync(configPath, "utf8"));
  const at = "2026-09-25T12:00:00.000Z";
  const control = new ControlStore(root);
  try {
    const deliverable = control.write(db => {
      const row = db.prepare("SELECT t.id, p.external_id AS project FROM tasks t JOIN tasks p ON p.id=t.project_task_id WHERE t.external_id=?").get(task)!;
      const id = String(row.id);
      const project = String(row.project);
      config.projects = { ...config.projects, [project]: { ...config.projects?.[project], cwd: codeRoot } };
      const deliverable = db.prepare("INSERT INTO deliverables(task_id,name,created_at) VALUES (?,'Receipt preview',?)").run(id, at).lastInsertRowid;
      let previous: number | bigint | null = null;
      let checkedVersion: number | bigint | undefined;
      for (const [index, text] of ["The first invoice preview omits the total.", body, latestBody].entries()) {
        const file = `# Receipt preview\n\n${text}\n`;
        const digest = createHash("sha256").update(file).digest("hex");
        const blobFolder = join(root, ".alpacawork", "blobs", digest.slice(0, 2));
        mkdirSync(blobFolder, { recursive: true });
        writeFileSync(join(blobFolder, digest), file);
        const version: number | bigint = db.prepare("INSERT INTO deliverable_versions(deliverable_id,number,based_on,created_at,source) VALUES (?,?,?,?,'person')")
          .run(deliverable, index + 1, previous, at).lastInsertRowid;
        db.prepare("INSERT INTO blobs VALUES (?,?,?)").run(digest, Buffer.byteLength(file), at);
        const part = db.prepare("INSERT INTO deliverable_parts(kind,blob,path) VALUES ('file',?,'receipt.md')").run(digest).lastInsertRowid;
        db.prepare("INSERT INTO version_parts VALUES (?,'whole','Receipt',0,?)").run(version, part);
        const summary = db.prepare("INSERT INTO deliverable_parts(kind,ref) VALUES ('url',?)")
          .run(`https://example.test/receipt/${index + 1}`).lastInsertRowid;
        db.prepare("INSERT INTO version_parts VALUES (?,'whole','Summary',1,?)").run(version, summary);
        if (text === body) checkedVersion = version;
        previous = version;
      }
      appendChecklistEvent(db, id, { kind: "added", item: 1, at, run: null, because: null,
        detail: { text: "Verify the amount due", pass: "The receipt shows the total", how: "self", path: null, source: { kind: "none" } } });
      const verdict = appendChecklistEvent(db, id, { kind: "ng", item: 1, at, run: null, because: null,
        detail: { version: 1, generation: 0, receivedVersion: 1, receivedGeneration: 0, how: "self", via: "ng", note: "The total lacks its currency" } });
      db.prepare("INSERT INTO verdict_versions VALUES (?,?,'subject')").run(verdict, checkedVersion!);
      return deliverable;
    });
    patchTask(root, task, { logs: [{
      id: "analysis-receipt", at, kind: "reported", actor: { kind: "human" }, fromState: null, toState: null,
      title: "Receipt files", description: `![Receipt diff](receipt.diff)\n\n![Receipt patch](receipt.patch)\n\n[Receipt source](${codePath})\n\n![Receipt comparison](deliverable:D${deliverable}@1..3#Receipt)`,
    }] });
  } finally { control.close(); }
  writeFileSync(configPath, stringify(config));
}

analysisTaskTest("the check history links to the matching receipt and can reopen it after a version change", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const url = new URL(runtime.origin);
  url.search = new URLSearchParams({ agent: "1", face: "analysis", task, view: `checklist:${task}/${checkItem}` }).toString();
  await page.goto(url.href);
  const top = page.locator('[data-desk-slot="right.top"]');
  // What is opened from the right column lands in the column read in.
  const main = page.locator('[data-desk-slot="center.top"]');
  const bottom = page.locator('[data-desk-slot="center.bottom"]');
  await expect(top.getByRole("tab", { name: new RegExp(`${checkItem} · Verify the amount due$`) }).locator('[data-verdict-square="ng"]')).toBeVisible();
  await expect(top.getByText(body, { exact: true })).toBeVisible();
  await top.locator("[data-frame-open]").click();
  const receiptTab = main.getByRole("tab", { name: /Receipt preview$/ });
  await receiptTab.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Split below", exact: true }).click();
  await expect(bottom.getByText(body, { exact: true })).toBeVisible();
  await expect(top.getByText(body, { exact: true })).toHaveCount(0);
  await top.locator("[data-deliverable-shown]").click();
  await expect(bottom.getByRole("tab", { name: /Receipt preview$/, selected: true })).toBeVisible();
  await bottom.locator("[data-deliverable-latest]").click();
  await expect(bottom.getByText(latestBody, { exact: true })).toBeVisible();
  await expect(top.getByText(body, { exact: true })).toBeVisible();
  await top.locator("[data-frame-open]").click();
  await expect(bottom.getByText(body, { exact: true })).toBeVisible();
  await expect(top.locator("[data-deliverable-shown]")).toBeVisible();
  await page.goBack();
  await expect(bottom.getByText(latestBody, { exact: true })).toBeVisible();
  await page.goForward();
  await expect(bottom.getByText(body, { exact: true })).toBeVisible();
  const item = bottom.locator("[data-open-item-sheet]");
  await item.click();
  await page.locator('[data-deliverable-item="Summary"]').click();
  await expect(item).toContainText("Summary");
  await top.locator("[data-frame-open]").click();
  await expect(bottom.getByText(body, { exact: true })).toBeVisible();
  await bottom.getByRole("button", { name: "Compare", exact: true }).click();
  await expect(bottom.locator('[data-deliverable-view="compare"]')).toBeVisible();
  await top.locator("[data-frame-open]").click();
  await expect(bottom.locator('[data-deliverable-view="whole"]')).toBeVisible();
  await expect(bottom.getByText(body, { exact: true })).toBeVisible();
});

analysisTaskTest("a history reference reopens its original comparison base", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${runtime.origin}/?agent=1&face=analysis&task=${task}`);
  const top = page.locator('[data-desk-slot="right.top"]');
  // What is opened from the right column lands in the column read in.
  const main = page.locator('[data-desk-slot="center.top"]');
  const bottom = page.locator('[data-desk-slot="center.bottom"]');
  const report = top.locator("li[data-report-key]").filter({ hasText: "Receipt files" });
  const disclosure = report.getByRole("button", { name: /Receipt files$/ });
  const open = report.locator("[data-deliverable-frame] [data-frame-open]");
  const openReference = async () => {
    if (await disclosure.getAttribute("aria-expanded") === "false") await disclosure.click();
    await open.click();
  };
  await openReference();
  await main.getByRole("tab", { name: /Receipt preview$/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Split below", exact: true }).click();
  const range = bottom.locator("[data-compare-range]");
  await expect(range).toHaveText("Version 1 → Version 3");
  await bottom.locator("[data-compare-base-previous]").click();
  await expect(range).toHaveText("Version 2 → Version 3");
  await openReference();
  await expect(range).toHaveText("Version 1 → Version 3");
});

analysisTaskTest("a task tab opens History without a menu, and Overview opens shared item tabs with real data", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${runtime.origin}/?agent=1&face=analysis&task=${task}`);
  const desk = page.locator('[data-desk-slot="right.top"]');
  // What is opened from the right column lands in the column read in.
  const main = page.locator('[data-desk-slot="center.top"]');
  const taskTab = desk.locator(`[data-desk-tab="task:${task}"]`);
  await expect(taskTab.getByRole("tab")).toHaveAttribute("aria-selected", "true");
  await expect(desk.locator("[data-reader-entries]")).toHaveCount(0);
  const overviewButton = desk.locator("[data-reader-overview-button]");
  await expect(overviewButton).toBeVisible();

  const report = desk.locator("li[data-report-key]").filter({ hasText: "Receipt files" });
  const diff = (ext: string) => report.locator(`[data-diff-summary-item="receipt.${ext}"] [data-diff-open]`);
  if (!await diff("diff").count()) await report.locator("button[aria-expanded]").first().click();
  for (const extension of ["diff", "patch"]) {
    await diff(extension).click();
    await expect(main.locator("[data-viewer-pages]")).toContainText("Total due: 42");
    await expect(main.getByRole("tab", { selected: true, name: new RegExp(`receipt\\.${extension}$`) })).toBeVisible();
    await page.goBack();
    await expect(report).toBeVisible();
  }
  await report.locator("[data-code-path]").click();
  await expect(main.locator("[data-viewer-pages]")).toContainText(code);
  await expect(page).toHaveURL(url => url.searchParams.get("face") === "analysis");
  await page.reload();
  await expect(main.locator("[data-viewer-pages]")).toContainText(code);

  await taskTab.getByRole("tab").click();
  await expect(taskTab.getByRole("tab")).toHaveAttribute("aria-selected", "true");
  await desk.locator("[data-reader-overview-button]").click();
  // The overview and what it opens may stand in either column.
  const overview = page.locator('[data-desk-tab="task-overview"]');
  await expect(overview).toHaveCount(1);
  await expect(overview.getByRole("tab")).toHaveAttribute("aria-selected", "true");
  await expect(overview.getByRole("tab")).toContainText(`${task} · Overview`);

  await page.locator('[data-inbox-widget="context"]:visible').click();
  await expect(page.locator(`[data-desk-tab="context:${task}"]`).getByRole("tab")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("[data-task-about]:visible")).toBeVisible();

  await overview.getByRole("tab").click();
  await expect(overview.getByRole("tab")).toHaveAttribute("aria-selected", "true");
  await page.locator('[data-inbox-widget="stats"]:visible').click();
  await expect(page.locator("[data-run-stats]:visible")).toBeVisible();

  await overview.getByRole("tab").click();
  await expect(overview.getByRole("tab")).toHaveAttribute("aria-selected", "true");
  const files = page.locator('[data-inbox-widget="artifacts"]:visible');
  await files.locator("[data-deliverable-earlier] [data-widget-more]").click();
  await files.locator("[data-deliverable-row]").first().click();
  await expect(page.locator("[data-deliverable-stage]:visible")).toBeVisible();

  await overview.getByRole("tab").click();
  await expect(overview.getByRole("tab")).toHaveAttribute("aria-selected", "true");
  const checks = page.locator('[data-inbox-widget="checklist"]:visible');
  await checks.locator("[data-turn-accordion-toggle]").click();
  await checks.locator("[data-turn-check-row]").first().click();
  await expect(page.locator("[data-check-stage]:visible")).toBeVisible();
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("the analysis does not slide sideways on a phone", async ({ page, runtime }) => {
    await noSidewaysSlide(page, runtime.origin);
  });

  test("the close button on a phone's check details is reachable below the header", async ({ page, runtime }) => {
    await page.goto(`${runtime.origin}/?face=analysis&check=fixture-check`);
    const details = page.getByRole("dialog", { name: "Check details" });
    await details.getByRole("button", { name: "Close", exact: true }).tap({ timeout: 5000 });
    await expect(details).toHaveCount(0);
  });

  test("flicking the share card down closes it and keeps the analysis open", async ({ page, runtime }) => {
    await page.goto(`${runtime.origin}/?face=analysis`);
    await page.getByRole("button", { name: "Share", exact: true }).tap();
    const card = page.getByRole("dialog", { name: "Share" });
    await expect(card).toBeVisible();
    await settleMotion(page, card);
    await expectShareActionsToFit(card);
    const grip = (await card.getByRole("separator").boundingBox())!;
    const from = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
    await swipe(page, from, { ...from, y: from.y + 200 });
    await expect(card).toHaveCount(0);
    await expect(page).toHaveURL(url => url.searchParams.get("face") === "analysis" && !url.searchParams.has("card"));
  });
});
