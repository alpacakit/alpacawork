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

test("opening a share card shows its loading state and starts reading its numbers while its code is held", async ({ page, runtime }) => {
  let releaseCardCode!: () => void;
  const cardCode = new Promise<void>(resolve => { releaseCardCode = resolve; });
  await page.route("**/assets/Layers-*.js", async route => {
    await cardCode;
    await route.continue();
  });
  let totalsRequested = false;
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname === "/api/commands/analysis/usage" && url.searchParams.get("by") === "model" && !url.searchParams.has("bucket"))
      totalsRequested = true;
  });

  try {
    await page.goto(runtime.origin);
    await page.getByRole("button", { name: "Analysis", exact: true }).click();
    const open = page.getByRole("button", { name: "Share", exact: true });
    await open.click();
    const card = page.locator('[data-analysis-layer="card"]');
    await expect(card.getByRole("status", { name: "Loading" })).toBeVisible();
    await expect.poll(() => totalsRequested).toBe(true);
    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await expect(open).toBeFocused();
  } finally {
    releaseCardCode();
  }
});

test("closing a shared card from a direct link leaves its task list open", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${runtime.origin}/?face=analysis&list=finished&card=7d`);
  const card = page.getByRole("dialog", { name: "Share" });
  await card.getByRole("button", { name: "Close", exact: true }).click();
  await expect(card).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Finished tasks" })).toBeVisible();
});

test("in a short window the share card's picture keeps its size when its code arrives and brings a scrollbar", async ({ playwright, launchOptions, runtime }) => {
  // Scrollbars that take room, as on Windows and most Linux desktops: headless Chromium hides its own.
  const browser = await playwright.chromium.launch({ ...launchOptions, ignoreDefaultArgs: ["--hide-scrollbars"],
    args: ["--disable-features=OverlayScrollbar,FluentOverlayScrollbar"] });
  let releaseCardCode!: () => void;
  const cardCode = new Promise<void>(resolve => { releaseCardCode = resolve; });
  try {
    const page = await browser.newPage({ viewport: { width: 1024, height: 640 }, locale: "en-US", serviceWorkers: "block" });
    await page.route("**/assets/Layers-*.js", async route => {
      await cardCode;
      await route.continue();
    });
    await page.goto(`${runtime.origin}/?face=analysis`);
    await page.getByRole("button", { name: "Share", exact: true }).click();
    const card = page.locator('[data-analysis-layer="card"]');
    const frame = card.getByRole("status", { name: "Loading" }).locator("..");
    await expect(frame).toBeVisible();
    await settleMotion(page, card, true);
    const body = card;
    // [the room kept for the scrollbar, taller than the window]. The room is there while the card waits.
    const scroll = () => body.evaluate(node => [Math.round(node.getBoundingClientRect().width) - node.clientWidth, node.scrollHeight > node.clientHeight]);
    const [barWhileWaiting] = await scroll();
    const waiting = (await frame.boundingBox())!;
    releaseCardCode();
    const picture = card.getByRole("img", { name: /^AI task summary/ });
    await expect(picture).toBeVisible();
    await expect(card.getByRole("button", { name: "Post to X" })).toBeVisible();
    // The picture and its controls overflow the tab, so the scrollbar is needed once they arrive.
    expect(await scroll()).toEqual([barWhileWaiting, true]);
    expect(barWhileWaiting).toBeGreaterThan(0);
    const drawn = (await picture.boundingBox())!;
    expect([drawn.x, drawn.width, drawn.height]).toEqual([waiting.x, waiting.width, waiting.height]);
  } finally {
    releaseCardCode();
    await browser.close();
  }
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

test("the analysis does not slide sideways when everything on it fits", async ({ page, runtime }) => {
  await noSidewaysSlide(page, runtime.origin);
});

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

test("four analysis tabs leave room for the selected title and stay selectable", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${runtime.origin}/?face=analysis&list=finished&check=fixture-check&drill=runFailures&card=7d`);
  const tabs = page.locator('[data-desk-slot="right.top"]').getByRole("tab");
  await expect(tabs).toHaveCount(4);
  const list = tabs.filter({ hasText: "Finished tasks" });
  await list.click();
  await expect(list).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => list.locator("[data-inbox-tab-name]").evaluate(name => {
    const text = document.createRange();
    text.selectNodeContents(name);
    return name.getBoundingClientRect().width >= text.getBoundingClientRect().width;
  })).toBe(true);
  await expect(page.getByRole("tab", { name: "Share", exact: true })).toHaveAttribute("aria-selected", "false");
});

test("analysis graph selections reuse their detail tab while different tasks open in their own tabs", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${runtime.origin}/?agent=1&face=analysis`);
  await page.getByRole("button", { name: "All time", exact: true }).click();
  const process = page.locator('[data-analysis-section="process"]');
  await process.scrollIntoViewIfNeeded();
  const chart = process.locator("[data-chart-row]").first();
  await expect(chart).toBeVisible();
  await expect.poll(() => process.locator("[data-day-column]").count()).toBeGreaterThan(20);
  const right = page.locator('[data-desk-slot="right.top"]');
  const drillTab = right.locator('[data-desk-tab="analysis-drill"]');
  const drill = right.locator('[data-analysis-detail="drill"]');

  // The sample's turns are on the first day of the record.
  await chart.focus();
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/drill=turnActivity/);
  await expect(page).toHaveURL(url => url.searchParams.get("drillDays") === "2026-09-25~2026-09-25");
  await expect(drillTab).toHaveCount(1);
  await expect(drillTab.getByRole("tab")).toHaveAttribute("aria-selected", "true");

  // Choosing another condition of the graph updates the same tab.
  await process.locator("button:visible").filter({ hasText: "No launch" }).first().click();
  await expect(page).toHaveURL(/drill=turnActivity/);
  await expect(page).toHaveURL(/drillFacet=noRun/);
  await expect(drillTab).toHaveCount(1);
  await expect(drillTab.getByRole("tab")).toHaveAttribute("aria-selected", "true");

  await drill.locator('[data-seg="tasks"]').click();
  await expect(page).toHaveURL(url => url.searchParams.get("drill") === "turnActivity" && url.searchParams.get("drillTab") === null);
  await expect(drill.locator('[data-unit-row="T111"]').first()).toBeVisible();
  await expect(drillTab).toHaveCount(1);
  // A task opens beside the drill it was opened from, keeping the drill available.
  const center = page.locator('[data-desk-slot="center.top"]');
  const firstTask = center.locator('[data-desk-tab="task:T111"]').getByRole("tab");
  const secondTask = center.locator('[data-desk-tab="task:T113"]').getByRole("tab");
  await drill.locator('[data-unit-row="T111"]').first().click();
  await expect(firstTask).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(url => url.searchParams.get("task") === "T111");
  await drillTab.getByRole("tab").click();
  await drill.locator('[data-unit-row="T113"]').first().click();
  await expect(secondTask).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(url => url.searchParams.get("task") === "T113");
  await expect(firstTask).toHaveAttribute("aria-selected", "false");
  await expect(drillTab).toHaveCount(1);
});

test("the analysis keeps its scrollbar's room beside its charts, not over them", async ({ page, runtime }) => {
  await page.goto(`${runtime.origin}/?face=analysis`);
  const face = page.locator("[data-list-scroll]");
  await expect(face.locator("[data-answer] [data-row]").first()).toBeVisible();
  // A scrollbar drawn over what scrolls (a Mac's) stands in the scroller's last 12px: nothing of the face is there.
  const room = await face.evaluate(node => node.getBoundingClientRect().left + node.clientWidth - node.querySelector("[data-answer]")!.getBoundingClientRect().right);
  expect(room).toBeGreaterThanOrEqual(12);
});

test("resizing the analysis side column leaves room for the charts", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(`${runtime.origin}/?face=analysis`);
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const panel = page.locator('[data-desk-slot="right.top"]');
  await expect(panel).toBeVisible();
  await settleMotion(page, panel);
  const width = async () => Math.round((await panel.boundingBox())!.width);
  const start = await width(), from = (await page.locator('[data-inbox-side="pinned"] > [data-inbox-col-edge="right"]').boundingBox())!;
  const drag = async (to: number) => {
    const edge = (await page.locator('[data-inbox-side="pinned"] > [data-inbox-col-edge="right"]').boundingBox())!;
    await page.mouse.move(edge.x + edge.width / 2, edge.y + 200);
    await page.mouse.down();
    await page.mouse.move(to, edge.y + 200, { steps: 6 });
    await page.mouse.up();
  };
  await drag(from.x + from.width / 2 - 80);
  // It widens as far as the pointer went, and the charts are laid out again beside it.
  await expect.poll(width).toBeGreaterThan(start + 60);
  expect(await width()).toBeLessThan(start + 100);
  await expect.poll(async () => {
    const charts = (await page.locator("[data-chart-row]").first().boundingBox())!;
    return charts.x + charts.width <= (await panel.boundingBox())!.x;
  }).toBe(true);
  await drag(20);
  const center = page.locator('[data-desk-slot="center.top"]');
  await expect.poll(async () => Math.round((await center.boundingBox())!.width)).toBeGreaterThanOrEqual(360);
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

test("closing a task tab returns to its analysis list without repeating the list on Back", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${runtime.origin}/?agent=1&face=analysis&list=finished&task=${task}`);
  const list = page.getByRole("tab", { name: "Finished tasks", exact: true });
  const taskTab = page.locator(`[data-desk-tab="task:${task}"]`);
  await list.click();
  await page.getByRole("tab", { name: "Analysis", exact: true }).click();
  await expect(page).not.toHaveURL(/list=/);
  await list.click();
  await taskTab.getByRole("tab").click();
  await expect(page).toHaveURL(/task=/);

  await taskTab.locator("[data-inbox-tab-close]").click();
  await expect(taskTab).toHaveCount(0);
  await expect(list).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/list=finished/);
  await expect(page).not.toHaveURL(/task=/);
  await page.goBack();
  await expect(page).not.toHaveURL(/list=|task=/);
});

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
  const bottom = page.locator('[data-desk-slot="right.bottom"]');
  await expect(top.getByRole("tab", { name: new RegExp(`${checkItem} · Verify the amount due$`) }).locator('[data-verdict-square="ng"]')).toBeVisible();
  await expect(top.getByText(body, { exact: true })).toBeVisible();
  await top.locator("[data-frame-open]").click();
  const receiptTab = top.getByRole("tab", { name: /Receipt preview$/ });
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
  await bottom.getByRole("button", { name: "Summary", exact: true }).click();
  await expect(bottom.getByRole("button", { name: "Summary", pressed: true })).toBeVisible();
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
  const bottom = page.locator('[data-desk-slot="right.bottom"]');
  const report = top.locator("li[data-report-key]").filter({ hasText: "Receipt files" });
  const disclosure = report.getByRole("button", { name: /Receipt files$/ });
  const open = report.locator("[data-deliverable-frame] [data-frame-open]");
  const openReference = async () => {
    if (await disclosure.getAttribute("aria-expanded") === "false") await disclosure.click();
    await open.click();
  };
  await openReference();
  await top.getByRole("tab", { name: /Receipt preview$/ }).click({ button: "right" });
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
    await expect(desk.locator("[data-viewer-pages]")).toContainText("Total due: 42");
    await expect(desk.getByRole("tab", { selected: true, name: new RegExp(`receipt\\.${extension}$`) })).toBeVisible();
    await page.goBack();
    await expect(report).toBeVisible();
  }
  await report.locator("[data-code-path]").click();
  await expect(desk.locator("[data-viewer-pages]")).toContainText(code);
  await expect(page).toHaveURL(url => url.searchParams.get("face") === "analysis");
  await page.reload();
  await expect(desk.locator("[data-viewer-pages]")).toContainText(code);

  await taskTab.getByRole("tab").click();
  await expect(taskTab.getByRole("tab")).toHaveAttribute("aria-selected", "true");
  await desk.locator("[data-reader-overview-button]").click();
  const overview = desk.locator('[data-desk-tab="task-overview"]');
  await expect(overview).toHaveCount(1);
  await expect(overview.getByRole("tab")).toHaveAttribute("aria-selected", "true");
  await expect(overview.getByRole("tab")).toContainText(`${task} · Overview`);

  await desk.locator('[data-inbox-widget="context"]').click();
  await expect(desk.locator(`[data-desk-tab="context:${task}"]`).getByRole("tab")).toHaveAttribute("aria-selected", "true");
  await expect(desk.locator("[data-task-about]")).toBeVisible();

  await overview.getByRole("tab").click();
  await expect(overview.getByRole("tab")).toHaveAttribute("aria-selected", "true");
  await desk.locator('[data-inbox-widget="stats"]').click();
  await expect(desk.locator("[data-run-stats]")).toBeVisible();

  await overview.getByRole("tab").click();
  await expect(overview.getByRole("tab")).toHaveAttribute("aria-selected", "true");
  await desk.locator('[data-inbox-widget="artifacts"] [data-deliverable-row]').first().click();
  await expect(desk.locator("[data-deliverable-stage]")).toBeVisible();

  await overview.getByRole("tab").click();
  await expect(overview.getByRole("tab")).toHaveAttribute("aria-selected", "true");
  await desk.locator('[data-inbox-widget="checklist"] [data-turn-check-row]').first().click();
  await expect(desk.locator("[data-check-stage]")).toBeVisible();
});

analysisTaskTest("one shared Overview tab follows another task, Back, Forward, closing and reloading", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${runtime.origin}/?agent=1&face=analysis&task=${task}`);
  const desk = page.locator('[data-desk-slot="right.top"]');
  const overview = desk.locator('[data-desk-tab="task-overview"]');
  await expect(desk.locator(`[data-desk-tab="task:${task}"]`).getByRole("tab")).toHaveAttribute("aria-selected", "true");
  await desk.locator("[data-reader-overview-button]").click();
  await expect(overview).toHaveCount(1);
  await expect(overview.getByRole("tab")).toContainText(`${task} · Overview`);

  await desk.locator('[data-inbox-widget="family"] [data-family-row="T112"] [data-family-go]').click();
  await expect(page).toHaveURL(/task=T112/);
  await expect(desk.locator('[data-desk-tab="task:T112"]').getByRole("tab")).toHaveAttribute("aria-selected", "true");
  await expect(desk.locator(`[data-desk-tab="task:${task}"]`)).toHaveCount(1);
  await desk.locator("[data-reader-overview-button]").click();
  await expect(overview).toHaveCount(1);
  await expect(overview.getByRole("tab")).toHaveAttribute("aria-selected", "true");
  await expect(overview.getByRole("tab")).toContainText("T112 · Overview");
  await expect(page).toHaveURL(url => url.searchParams.get("task") === "T112" && url.searchParams.get("summary") === "1");

  await page.goBack();
  await expect(desk.locator('[data-desk-tab="task:T112"]').getByRole("tab")).toHaveAttribute("aria-selected", "true");
  await page.goBack();
  await expect(overview.getByRole("tab")).toHaveAttribute("aria-selected", "true");
  await expect(overview.getByRole("tab")).toContainText(`${task} · Overview`);
  await page.goForward();
  await expect(desk.locator('[data-desk-tab="task:T112"]').getByRole("tab")).toHaveAttribute("aria-selected", "true");
  await page.goForward();
  await expect(overview.getByRole("tab")).toHaveAttribute("aria-selected", "true");
  await expect(overview.getByRole("tab")).toContainText("T112 · Overview");

  await overview.locator("[data-inbox-tab-close]").click();
  await expect(overview).toHaveCount(0);
  await expect(desk.locator('[data-desk-tab="task:T112"]').getByRole("tab")).toHaveAttribute("aria-selected", "true");
  await expect(page).not.toHaveURL(/summary=/);

  await desk.locator("[data-reader-overview-button]").click();
  await expect(overview).toHaveCount(1);
  await expect(overview.getByRole("tab")).toContainText("T112 · Overview");
  await page.reload();
  await expect(overview).toHaveCount(1);
  await expect(overview.getByRole("tab")).toHaveAttribute("aria-selected", "true");
  await expect(overview.getByRole("tab")).toContainText("T112 · Overview");
  await expect(desk.locator("[data-reader-entries]")).toHaveCount(0);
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

  test("a share card made shorter by hand opens at its full height the next time", async ({ page, runtime }) => {
    await page.goto(`${runtime.origin}/?face=analysis`);
    const open = page.getByRole("button", { name: "Share", exact: true });
    const card = page.getByRole("dialog", { name: "Share" });
    const height = async () => (await card.boundingBox())!.height;
    await open.tap();
    await settleMotion(page, card);
    const full = await height();
    await card.getByRole("separator").focus();
    for (let step = 0; step < 6; step++) await page.keyboard.press("ArrowDown");
    await expect.poll(height).toBeLessThan(full - 100);
    await card.getByRole("button", { name: "Close", exact: true }).tap();
    await expect(card).toHaveCount(0);
    await open.tap();
    await settleMotion(page, card);
    expect(await height()).toBe(full);
  });
});
