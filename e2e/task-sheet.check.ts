import { projectRows } from './fixture/list-rows.ts';
import { runningRunsTest } from './fixture/running-runs.ts';
import type { Browser, Locator, Page } from "@playwright/test";
import { expect, open, settleMotion, test, touch, openAbout, openReference, writeCoordinator } from "./fixtures.ts";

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
// A phone shows the sheet's Context in the panel docked over it.
const inContext = (page: Page) => page.locator('[data-phone-panel="context"]');
/** T111's Context names T114: the reference pressed in a task's text. */
async function followReference(page: Page) {
  await openAbout(reader(page));
  await openReference(inContext(page).locator('[data-task-reference="T114"]').first(), { tap: true });
  await expect(shown(page)).toHaveText("T114");
}

test("a row opens its task in a sheet over two thirds of the screen; the list behind scrolls; a row behind shows its task in the same sheet as a step Back returns from", async ({ page, runtime }) => {
  await openList(page, runtime);
  await row(page, "T113").tap();
  await expect(shown(page)).toHaveText("T113");
  await settleMotion(page);
  expect(await top(sheet(page))).toBeCloseTo(PHONE.height / 3, -1);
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

test("a task named in the sheet's text is the sheet's next step: the URL names it, Back shows the first, Forward the second", async ({ page, runtime }) => {
  await openList(page, runtime);
  await row(page, "T111").tap();
  await settleMotion(page);
  const surface = await reader(page).elementHandle();
  await openAbout(reader(page));
  await openReference(inContext(page).locator('[data-task-reference="T114"]').first(), { tap: true });
  await expect(shown(page)).toHaveText("T114");
  expect(url(page)).toBe("T114");
  // One sheet: what it shows changed, at the height it stands.
  expect(await reader(page).evaluate((element, earlier) => element === earlier, surface)).toBe(true);
  await expect(page.locator("[data-sheet]")).toHaveCount(1);
  expect(await top(sheet(page))).toBeCloseTo(PHONE.height / 3, -1);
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
  // Overview and the Context over it were steps of their own: Back folds the panel, then returns to T111's
  // reports, then to the list.
  await page.goBack();
  await expect(inContext(page)).toHaveCount(0);
  await expect(reader(page).locator("[data-phone-switch]")).toHaveAttribute("aria-current", "page");
  await page.goBack();
  await expect(reader(page).locator('[data-reader-entry="task"]')).toHaveAttribute("aria-current", "page");
  await expect(shown(page)).toHaveText("T111");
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
  // Back returns to the Context it was followed from; with History in its row the sheet's own × is in reach.
  await page.locator('[data-viewer-dock-sheet][data-open] [data-reader-entry="task"]').tap();
  await expect(inContext(page)).toHaveCount(0);
  await reader(page).getByRole("button", { name: "Close details" }).tap();
  await expect(reader(page)).toHaveCount(0);
  await expect(row(page, "T113")).toBeVisible();
  await page.goBack();
  await expect(reader(page)).toHaveCount(0);
  expect(url(page)).toBeNull();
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
  const restyled = await restyledBy(browser, page, () => feed.evaluate((element) => {
    const line = document.createElement("p"); line.textContent = "A line that just arrived.";
    element.append(line); getComputedStyle(line).color;
  }));
  expect(restyled).toBeLessThan(elements / 4);
});

// The same for the first letter of a message, as a phone meets it: its keyboard up, and work going in the list behind.
runningRunsTest("the first letter typed over an open task restyles the input, not the whole page", async ({ page, runtime, scene, browser }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${runtime.origin}/?agent=1&task=${scene.busy}`);
  await expect(page.locator("[data-inbox-doing-toggle]")).toBeAttached();
  await expect(page.locator("li[data-working-row]")).toBeVisible();
  await writeCoordinator(page);
  await page.setViewportSize({ width: 390, height: 466 });
  await expect(page.locator(":root")).toHaveAttribute("data-keyboard-up");
  await settleMotion(page, page.locator("body"), true);
  const elements = await page.evaluate(() => document.querySelectorAll("*").length);
  const restyled = await restyledBy(browser, page, async () => {
    await page.keyboard.type("a");
    await expect(page.locator("[data-one-input]")).toHaveText("a"); await settleMotion(page, page.locator("body"), true);
  });
  // Summed over the letter's several updates, well under the page once.
  expect(restyled).toBeLessThan(elements * 3 / 4);
});

/** How many elements the page works the styles of out again for `change`, summed over every time it does. */
async function restyledBy(browser: Browser, page: Page, change: () => Promise<void>) {
  await browser.startTracing(page, { categories: ["devtools.timeline"] });
  await change();
  const events: { name: string; args?: { elementCount?: number } }[] = JSON.parse((await browser.stopTracing()).toString()).traceEvents;
  return events.filter(event => event.name === "UpdateLayoutTree").reduce((sum, event) => sum + (event.args?.elementCount ?? 0), 0);
}
