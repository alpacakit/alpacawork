import { projectRows } from './fixture/list-rows.ts';
import { patchTask } from './fixture/task-state.ts';
import type { Locator, Page } from "@playwright/test";
import { expect, keepShot, open, settleMotion, test, touch, openAbout, openReference } from "./fixtures.ts";

// These interaction scenarios need independent rows, rather than hidden ordinary children.
test.use({ isolated: true, runtimePrepare: async ({}, use) => { await use(root => projectRows(root, ['T111', 'T113', 'T114'])); } });

/**
 * On a phone a task opens in a sheet from the bottom: two thirds of the screen at first, nothing dimmed behind
 * it. The grip sets its height (kept), a flick up makes the same sheet the whole screen. The URL is what the screen
 * shows: a task pressed anywhere (a reference in the sheet, a row behind it, the coordinator's card) is the
 * sheet's next step, the URL names it, Back shows the one before and Forward it again; × and a finger close the sheet,
 * and Back after them opens nothing again; what is open for a moment (a menu, a dialog, the coordinator unfolded)
 * closes with the step Back goes back over.
 */
const PHONE = { width: 412, height: 915 };
test.use({ isMobile: true, hasTouch: true, viewport: PHONE });

const sheet = (page: Page) => page.locator("[data-sheet]").filter({ has: page.locator("aside[data-reader-mode=sheet]") });
// The live sheet: a closing one leaves a still copy going down, which is no sheet of its own (no data-sheet).
const reader = (page: Page) => page.locator("[data-sheet] aside[data-reader-mode=sheet]");
const shown = (page: Page) => reader(page).locator("header [data-reader-task-id]");
const row = (page: Page, id: string) => page.locator(`[data-read="${id}"]`);
const top = async (box: Locator) => (await box.boundingBox())!.y;
const listScroller = (page: Page) => page.locator("[data-inbox-list-scroll]");

async function openList(page: Page, runtime: Parameters<typeof open>[1]) {
  await open(page, runtime, "?");
  await expect(row(page, "T113")).toBeVisible();
}

/** A point of the list above the sheet, under the bar, with nothing to press there (as useCloseOnPressBehind reads it). */
async function emptyBehind(page: Page): Promise<[number, number]> {
  const point = await page.evaluate((width) => {
    const interactive = "[data-sheet], button, a, input, textarea, select, label, summary, [role=button], [data-task-reference]";
    const targets = Array.from(document.querySelectorAll(interactive), element => element.getBoundingClientRect())
      .filter(box => box.width > 0 && box.height > 0);
    // Native touch can choose a nearby row from its narrow side gutter. Use a clear area in the middle instead.
    const x = width / 2, clearance = 20;
    for (let y = 8; y < innerHeight / 3; y += 4) {
      const at = document.elementFromPoint(x, y);
      if (at?.closest("main") && !at.closest(interactive) && !targets.some(box =>
        x >= box.left - clearance && x <= box.right + clearance && y >= box.top - clearance && y <= box.bottom + clearance)) return [x, y];
    }
    return null;
  }, PHONE.width);
  expect(point).not.toBeNull();
  return point as [number, number];
}
const url = (page: Page) => new URL(page.url()).searchParams.get("task");
/** T111's Context names T114: the reference pressed in a task's text. */
async function followReference(page: Page) {
  await openAbout(reader(page));
  await openReference(reader(page).locator('[data-task-reference="T114"]').first(), { tap: true });
  await expect(shown(page)).toHaveText("T114");
}

test("a row opens its task in a sheet over two thirds of the screen; the list behind scrolls; a row behind shows its task in the same sheet as a step Back returns from", async ({ page, runtime }) => {
  await openList(page, runtime);
  await row(page, "T113").tap();
  await expect(shown(page)).toHaveText("T113");
  await settleMotion(page);
  expect(await top(sheet(page))).toBeCloseTo(PHONE.height / 3, -1);
  await keepShot(page, "sheet-open");
  // Nothing behind is dimmed or out of reach: the list scrolls under a finger above the sheet.
  const list = listScroller(page);
  expect(await list.evaluate((element) => !!element.closest("[inert]"))).toBe(false);
  const before = await list.evaluate((element) => element.scrollTop);
  await touch(page, [[{ x: 200, y: 280 }], [{ x: 200, y: 230 }], [{ x: 200, y: 160 }], [{ x: 200, y: 120 }]]);
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(before);
  await list.evaluate((element) => { element.scrollTop = 0; });
  // A row pressed behind: the same sheet keeps Context, and the URL names the new task, one step on.
  await openAbout(reader(page));
  const tab = () => new URL(page.url()).searchParams.get("tab");
  const steps = await page.evaluate(() => history.length);
  const surface = await reader(page).elementHandle();
  await row(page, "T111").tap();
  await expect(shown(page)).toHaveText("T111");
  expect(url(page)).toBe("T111");
  expect(tab()).toBe("about");
  expect(await page.evaluate(() => history.length)).toBe(steps + 1);
  expect(await reader(page).evaluate((element, earlier) => element === earlier, surface)).toBe(true);
  await page.goBack();
  await expect(shown(page)).toHaveText("T113");
  await page.goForward();
  await expect(shown(page)).toHaveText("T111");
  // A press on nothing behind it takes it away. The next opening starts in History.
  await page.touchscreen.tap(...await emptyBehind(page));
  await expect(reader(page)).toHaveCount(0);
  await row(page, "T113").tap();
  await expect(shown(page)).toHaveText("T113");
  expect(tab()).toBeNull();
  await expect(reader(page).locator('[data-reader-entry="task"][aria-current="page"]')).toBeVisible();
});

test("every tab of the sheet runs its text on under the buttons over the input, as History does", async ({ page, runtime }) => {
  await openList(page, runtime);
  await row(page, "T111").tap();
  await expect(shown(page)).toHaveText("T111");
  const content = reader(page).locator("[data-reader-content]");
  const bottom = async () => { await settleMotion(page); const box = (await content.boundingBox())!; return box.y + box.height; };
  const history = await bottom();
  await openAbout(reader(page));
  await expect(reader(page).locator("[data-task-about]")).toBeVisible();
  expect(await bottom()).toBeCloseTo(history, 0);
});

test("a task named in the sheet's text is the sheet's next step: the URL names it, Back shows the first, Forward the second", async ({ page, runtime }) => {
  await openList(page, runtime);
  await row(page, "T111").tap();
  await settleMotion(page);
  const surface = await reader(page).elementHandle();
  await openAbout(reader(page));
  await keepShot(page, "sheet-before-follow");
  await openReference(reader(page).locator('[data-task-reference="T114"]').first(), { tap: true });
  await expect(shown(page)).toHaveText("T114");
  expect(url(page)).toBe("T114");
  // One sheet: what it shows changed, at the height it stands.
  expect(await reader(page).evaluate((element, earlier) => element === earlier, surface)).toBe(true);
  await expect(page.locator("[data-sheet]")).toHaveCount(1);
  expect(await top(sheet(page))).toBeCloseTo(PHONE.height / 3, -1);
  await keepShot(page, "sheet-followed");
  await page.goBack();
  await expect(shown(page)).toHaveText("T111");
  expect(url(page)).toBe("T111");
  await page.goForward();
  await expect(shown(page)).toHaveText("T114");
  // A reload shows what the URL names, and Back from it the task before.
  await page.reload();
  await expect(shown(page)).toHaveText("T114");
  await page.goBack();
  await expect(shown(page)).toHaveText("T111");
  // Context was a step of its own: Back from it is T111's reports, then the list.
  await page.goBack();
  await expect(shown(page)).toHaveText("T111");
  await expect(reader(page).locator("[data-task-about]")).toHaveCount(0);
  await page.goBack();
  await expect(reader(page)).toHaveCount(0);
});

test("a task's link opened straight on a phone has the list's step under it: × and then Back leave the app's steps", async ({ page, runtime }) => {
  await open(page, runtime);
  await open(page, runtime, "?task=T111");
  await expect(shown(page)).toHaveText("T111");
  await followReference(page);
  await page.goBack();
  await expect(shown(page)).toHaveText("T111");
  await reader(page).getByRole("button", { name: "Close details" }).tap();
  await expect(reader(page)).toHaveCount(0);
  await expect(row(page, "T113")).toBeVisible();
  await page.goBack();
  await expect(reader(page)).toHaveCount(0);
  expect(url(page)).toBeNull();
});

test("a sheet pulled down from the whole screen keeps its top edge while the finger holds it", async ({ page, runtime }) => {
  await openList(page, runtime);
  await row(page, "T113").tap();
  await expect(shown(page)).toHaveText("T113");
  await reader(page).locator("[data-reader-grow]").click(); await settleMotion(page);
  await expect(sheet(page)).toHaveAttribute("data-whole", "true");
  // Whole and still, it has no edge of its own; held, it has the edge it has at any other height.
  const edge = () => reader(page).evaluate((element) => getComputedStyle(element).borderTopColor);
  expect(await edge()).toBe("rgba(0, 0, 0, 0)");
  const grip = (await reader(page).locator("[data-task-sheet-grab]").first().boundingBox())!;
  const x = grip.x + grip.width / 2, y = grip.y + grip.height / 2;
  const session = await page.context().newCDPSession(page);
  await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  for (const down of [20, 60, 120]) await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + down }] });
  await expect(sheet(page)).toHaveAttribute("data-sheet-held", "");
  expect(await edge()).not.toBe("rgba(0, 0, 0, 0)");
  await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await session.detach();
});

// History arrives a few lines at a time while the sheet opens. A style rule that makes each line restyle the whole page
// (a `:has()` that must look for History's ancestors) turns every arrival into a long frame on a phone.
test("a line added to History in the sheet restyles what is near it, not the whole page", async ({ page, runtime, browser }) => {
  await openList(page, runtime);
  await row(page, "T113").tap();
  await expect(shown(page)).toHaveText("T113");
  const feed = reader(page).locator("[data-report-feed]");
  await expect(feed).toBeVisible(); await settleMotion(page);
  const elements = await page.evaluate(() => document.querySelectorAll("*").length);
  await browser.startTracing(page, { categories: ["devtools.timeline"] });
  await feed.evaluate((element) => {
    const line = document.createElement("p"); line.textContent = "A line that just arrived.";
    element.append(line); getComputedStyle(line).color;
  });
  const events: { name: string; args?: { elementCount?: number } }[] = JSON.parse((await browser.stopTracing()).toString()).traceEvents;
  const restyled = events.filter(event => event.name === "UpdateLayoutTree").reduce((sum, event) => sum + (event.args?.elementCount ?? 0), 0);
  expect(restyled).toBeLessThan(elements / 4);
});

test("dragging the detail sheet keeps the reading place and lets Back restore its own place", async ({ page, runtime }) => {
  patchTask(runtime.root, "T111", { values: { notes: "This fictional field guide describes a sample from the garden.\n\n".repeat(20) } });
  await openList(page, runtime);
  await row(page, "T111").tap();
  await expect(shown(page)).toHaveText("T111");
  const content = reader(page).locator("[data-reader-content]");
  const scroll = () => content.evaluate(element => Math.round(element.scrollTop));
  const context = reader(page).locator("[data-task-about]");
  await openAbout(reader(page));
  // Back from Context comes to the summary it was opened from; History is chosen from there.
  await page.goBack();
  await expect(reader(page).locator("[data-phone-switch]")).toHaveAttribute("aria-current", "page");
  await reader(page).locator('[data-reader-entry="task"]').click();
  await expect(context).toHaveCount(0);
  await settleMotion(page);
  const historyPlace = await scroll();
  await page.goForward();
  await expect(context).toBeVisible();
  await settleMotion(page);
  const contextPlace = await content.evaluate(element => {
    element.scrollTop = element.scrollHeight;
    return Math.round(element.scrollTop);
  });
  expect(contextPlace).toBeGreaterThan(historyPlace);

  const drag = async () => {
    const grip = (await sheet(page).locator(":scope > [data-sheet-handle]").boundingBox())!;
    const x = grip.x + grip.width / 2, y = grip.y + grip.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 25);
    await expect(sheet(page)).toHaveAttribute("data-sheet-held", "");
  };
  const release = async () => {
    await page.waitForTimeout(120); // Let the held grip come to rest before releasing it.
    await page.mouse.up();
    await settleMotion(page);
    await expect(sheet(page)).not.toHaveAttribute("data-sheet-held");
  };
  await drag();
  expect.soft(await scroll()).toBe(contextPlace);

  await page.goBack();
  await expect(context).toHaveCount(0);
  await expect.poll(scroll).toBe(historyPlace);
  await release();
  expect(await scroll()).toBe(historyPlace);

  // Save a History position that the full-height frame cannot reach while held.
  const deeperPlace = await content.evaluate(element => {
    element.scrollTop = element.scrollHeight - element.clientHeight - 120;
    return Math.round(element.scrollTop);
  });
  expect(deeperPlace).toBeGreaterThan(historyPlace);
  await expect.poll(() => page.evaluate(() => history.state?.readerPosition?.scroll)).toBe(deeperPlace);
  await page.goForward();
  await expect(context).toBeVisible();
  await expect(content).not.toHaveAttribute("data-placing");
  await content.evaluate(element => { element.scrollTop = 0; });
  await expect.poll(scroll).toBe(0);
  await drag();
  await page.goBack();
  await expect(context).toHaveCount(0);
  await expect(content.locator('[data-history-ready="true"]')).toBeAttached();
  await settleMotion(page, reader(page));
  await expect.poll(() => content.evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThan(deeperPlace);
  await expect.poll(() => content.evaluate(element => Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop))).toBeLessThanOrEqual(1);
  await release();
  await expect.poll(scroll, { timeout: 3000 }).toBe(deeperPlace);
});
