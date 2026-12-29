import type { Locator, Page } from "@playwright/test";
import { commandPost } from "./command-post.ts";
import { questionRow } from "./fixture/list-rows.ts";
import { patchTask } from "./fixture/task-state.ts";
import { expect, keepShot, open, settleMotion, test } from "./fixtures.ts";

test.use({ isolated: true, runtimePrepare: async ({}, use) => {
  await use(root => questionRow(root, "T112"));
} });

const back = (page: Page) => page.locator("[data-history-back]");
const forward = (page: Page) => page.locator("[data-history-forward]");
const opening = (page: Page) => page.locator('[data-deliverable-stage]:visible');
const length = (page: Page) => page.evaluate(() => history.length);

test("folding a History record leaves a hidden deliverable closed", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1920, height: 900 });
  const title = "Review the synthetic records";
  patchTask(runtime.root, "T111", { logs: [{
    id: "L-history-sidebar", at: "2026-10-01T12:00:00.000Z", kind: "reported",
    actor: { kind: "human" }, fromState: null, toState: null, title,
    description: "The first group is complete.\n\nPlease verify the second group.",
  }] });
  const response = await commandPost(page.request, runtime.origin + "/api/commands/deliverable/add", {
    data: { task: "T111", new: "Synthetic preview", change: "First draft" },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const { id } = await response.json();

  await open(page, runtime, "?agent=1&task=T111");
  const right = page.locator("[data-inbox-right]");
  await right.hover();
  await right.locator(`[data-summary-line="${id}"]`).click();
  await expect(page.getByRole("tab", { name: "Synthetic preview" })).toBeVisible();
  await expect(right).toHaveAttribute("data-inbox-right", "closed");

  const record = page.locator("[data-record][data-yours]").getByRole("button", { name: new RegExp(title) });
  await expect(record).toHaveAttribute("aria-expanded", "false");
  await keepShot(page, "history-sidebar-before");
  for (const expanded of ["true", "false"]) {
    await record.click();
    await expect(record).toHaveAttribute("aria-expanded", expanded);
    await settleMotion(page, undefined, true);
    await keepShot(page, `history-sidebar-row-${expanded}`);
    await expect(right).toHaveAttribute("data-inbox-right", "closed", { timeout: 1000 });
  }
});

function screen(page: Page) {
  return page.evaluate(() => {
    const drawn = (query: string) => [...document.querySelectorAll<HTMLElement>(query)]
      .filter(node => node.getClientRects().length && !node.closest("[inert]"));
    return {
      url: location.search,
      task: drawn("[data-reader-head-row] [data-reader-task-id]").map(node => node.textContent),
      list: drawn("[data-inbox-task-list]").map(node => node.dataset.inboxTaskList),
      desk: drawn("[data-desk-slot] [data-desk-tab] [aria-selected=true]").map(node =>
        [node.closest<HTMLElement>("[data-desk-slot]")!.dataset.deskSlot, node.closest<HTMLElement>("[data-desk-tab]")!.dataset.deskTab]),
      phone: drawn("[data-phone-tab][aria-current=page], [data-phone-panel]").map(node => node.dataset.inboxTab ?? node.dataset.phonePanel),
    };
  });
}

async function sameStep(page: Page, before: Awaited<ReturnType<typeof screen>>) {
  const after = await screen(page);
  await page.goBack();
  await expect.poll(() => screen(page)).toEqual(before);
  await page.goForward();
  await expect.poll(() => screen(page)).toEqual(after);
  await back(page).click();
  await expect.poll(() => screen(page)).toEqual(before);
  await forward(page).click();
  await expect.poll(() => screen(page)).toEqual(after);
}

for (const phone of [false, true]) test.describe(phone ? "phone history" : "desktop history", () => {
  test.use({ viewport: phone ? { width: 390, height: 844 } : { width: 1920, height: 900 },
    isMobile: phone, hasTouch: phone, reducedMotion: "reduce" });

  test("the fixed controls traverse the same list, task and deliverable entries as the browser", async ({ page, runtime }) => {
    const response = await commandPost(page.request, runtime.origin + "/api/commands/deliverable/add", {
      data: { task: "T112", new: "Synthetic preview", change: "First draft" },
    });
    expect(response.ok(), await response.text()).toBe(true);
    const { id } = await response.json();
    const direct = await page.context().newPage();
    await direct.goto(runtime.origin + "/?agent=1&task=T112");
    await expect(direct.locator("[data-reader-head-row] [data-reader-task-id]")).toHaveText("T112");
    await expect(back(direct)).toHaveCount(0);
    await expect(forward(direct)).toHaveCount(0);
    if (!phone) {
      const revision = await commandPost(direct.request, runtime.origin + "/api/commands/deliverable/add", {
        data: { id, change: "Revised draft" },
      });
      expect(revision.ok(), await revision.text()).toBe(true);
      await direct.goto(`${runtime.origin}/?agent=1&task=T112&view=deliverable:${id}@1`);
      const bar = opening(direct).locator("[data-deliverable-modebar]");
      const restart = bar.getByRole("button", { name: "Restart from here" });
      const latest = bar.getByRole("button", { name: "Latest: Version 2" });
      await latest.click();
      await expect(restart).toHaveCount(0);

      await direct.setViewportSize({ width: 390, height: 844 });
      await direct.goto(`${runtime.origin}/?agent=1&task=T112&view=deliverable:${id}@1`);
      await expect(restart).toBeVisible();
    }
    await direct.close();

    await open(page, runtime, "?agent=1");
    await expect(page.locator('[data-inbox-task-list="inbox"]')).toBeVisible();
    await expect(back(page)).toHaveCount(0);
    const inbox = await screen(page);
    await page.locator('[data-inbox-mode-bar] [data-seg="other"]').click();
    await expect(page.locator('[data-inbox-task-list="other"]')).toBeVisible();
    const position = await back(page).boundingBox();
    await sameStep(page, inbox);
    await back(page).click();
    await expect.poll(() => screen(page)).toEqual(inbox);

    await page.locator('[data-read="T112"]:visible').first().click();
    await expect(page.locator("[data-reader-head-row] [data-reader-task-id]")).toHaveText("T112");
    await sameStep(page, inbox);
    const task = await screen(page);
    if (phone) {
      await page.locator("[data-phone-switch]").click();
      await expect(page.locator("[data-phone-switch]")).toHaveAttribute("aria-current", "page");
      await sameStep(page, task);
      await page.locator('[data-inbox-widget="artifacts"] [data-widget-fold-head]').click();
    }

    // A phone folds what was made before any turn.
    if (phone) await page.locator("[data-deliverable-earlier]").getByRole("button", { name: /Deliverables before these turns/ }).click();
    else await page.locator("[data-inbox-right]").hover();
    const overview = await screen(page);
    await page.locator(`[${phone ? "data-deliverable-row" : "data-summary-line"}="${id}"]:visible`).click();
    await expect(opening(page)).toBeVisible();
    await sameStep(page, overview);
    const item = await screen(page);
    await page.reload();
    await expect(opening(page)).toBeVisible();
    await expect.poll(() => screen(page)).toEqual(item);
    await sameStep(page, overview);
    expect(await back(page).boundingBox()).toEqual(position);

    if (phone) {
      // Putting the panel away goes back to where it was opened from; Overview in its row is a step onward.
      await page.keyboard.press("Escape");
      await expect(opening(page)).toHaveCount(0);
      await expect.poll(() => screen(page)).toEqual(overview);
      await forward(page).click();
      await expect(opening(page)).toBeVisible();
      await page.locator("[data-viewer-dock-sheet][data-open] [data-phone-switch]").click();
      await expect(opening(page)).toHaveCount(0);
      await sameStep(page, item);
      await back(page).click();
      await expect.poll(() => screen(page)).toEqual(item);
      for (const previous of [overview, task, inbox]) {
        await back(page).click();
        await expect.poll(() => screen(page)).toEqual(previous);
      }
    } else {
      const deliverable = page.locator('[data-desk-tab^="deliverable:"]');
      // Beside the History column nothing covers it; in that column the two take turns.
      await deliverable.getByRole("tab").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Move to center" }).click();
      await expect(page.locator('[data-desk-slot="center.top"]').getByRole("tab", { name: "Synthetic preview" })).toHaveAttribute("aria-selected", "true");
      const item = await screen(page);
      const historyTab = page.locator('[data-desk-slot="center.top"] [data-desk-tab="history"] [role=tab]');
      await historyTab.click();
      await expect(historyTab).toHaveAttribute("aria-selected", "true");
      await sameStep(page, item);
      await back(page).click();
      await expect.poll(() => screen(page)).toEqual(item);
      await deliverable.getByRole("tab").click({ button: "right" });
      const beforeSplit = await length(page);
      await page.getByRole("menuitem", { name: "Split below" }).click();
      await expect(page.locator('[data-desk-slot="center.bottom"]')).toBeVisible();
      expect(await length(page)).toBe(beforeSplit);
      await deliverable.getByRole("tab").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Move to right" }).click();
      await expect(page.locator('[data-desk-slot="right.top"]').getByRole("tab", { name: "Synthetic preview" })).toBeVisible();
      expect(await back(page).boundingBox()).toEqual(position);

      const splitItem = await screen(page);
      const close = page.locator('[data-desk-tab^="deliverable:"] [data-inbox-tab-close]');
      await close.click();
      await expect(opening(page)).toHaveCount(0);
      expect(await length(page)).toBe(beforeSplit);
      const closed = await screen(page);
      await page.goBack();
      const previousTab = await screen(page);
      await page.goForward();
      await expect.poll(() => screen(page)).toEqual(closed);
      await back(page).click();
      await expect.poll(() => screen(page)).toEqual(previousTab);
      await forward(page).click();
      await expect.poll(() => screen(page)).toEqual(closed);
      expect(closed.url).not.toBe(splitItem.url);

      for (const previous of [overview, inbox]) {
        await back(page).click();
        await expect.poll(() => screen(page)).toEqual(previous);
      }
    }
  });
});

test.describe("automation and change history tabs", () => {
  test.use({ viewport: { width: 1920, height: 680 }, reducedMotion: "reduce" });

  test("reuse the automation preview and keep linked changes beside the timeline", async ({ page, runtime }) => {
    // A list wide enough for the header to keep its screens beside the back button.
    await page.addInitScript(() => localStorage.setItem("alpacawork.inbox.leftWidth", "544"));
    const origin = runtime.origin;
    const create = async (name: string) => {
      const result = await commandPost(page.request, origin + "/api/commands/automation/new", {
        data: { under: "P1", name, reason: "Synthetic setup", files: [{ path: "main.ts", source: `
          import type { Config, RunHandler } from 'alpacawork';
          export const config = { on: { event: 'schedule', where: { cron: '0 18 * * 5' } }, limits: { perDay: 1 } } satisfies Config;
          /** Summarize the weekly work. */
          export const run: RunHandler<typeof config> = async () => ({ summary: 'Synthetic result' });
        ` }] },
      });
      expect(result.ok(), await result.text()).toBe(true);
      return (await result.json()).automation as { id: string; hash: string };
    };
    const morning = await create("Morning review");
    const evening = await create("Evening review");
    const renamed = await commandPost(page.request, origin + "/api/commands/automation/rename", {
      data: { automation: evening.id, expectedHash: evening.hash, name: "Evening summary", reason: "Synthetic rename" },
    });
    expect(renamed.ok(), await renamed.text()).toBe(true);
    await Promise.all(Array.from({ length: 7 }, (_, index) => create(`Scheduled rule ${index + 1}`)));

    const scrollList = async (list: Locator) => {
      await expect.poll(() => list.evaluate(node => node.scrollHeight - node.clientHeight)).toBeGreaterThan(0);
      await list.evaluate(node => { node.scrollTop = node.scrollHeight; });
      await expect.poll(() => list.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
    };

    await page.goto(origin + "/?agent=1&face=automations");
    const row = (id: string) => page.locator(`[data-automation-open="${id}"]`);
    const preview = page.locator('[data-desk-tab="automation-preview"]');
    const automationList = page.locator("[data-automations][data-list-scroll]");
    await expect(automationList.locator("[data-automation-open]")).toHaveCount(9);
    await scrollList(automationList);
    await row(morning.id).click();
    await expect(preview).toContainText("Morning review");
    await row(evening.id).click();
    await expect(preview).toContainText("Evening summary");
    await expect(preview).toHaveCount(1);

    await page.locator('[data-face="changes"]:visible').click();
    const timeline = page.locator("[data-change-timeline-scroll]");
    const search = page.locator("[data-change-search]");
    await search.fill("Scheduled rule");
    const line = (title: string) => timeline.locator("[data-change-line]").filter({ hasText: title }).first();
    await expect(line("Scheduled rule")).toBeVisible();
    await search.fill("review");
    await expect(line("Scheduled rule")).toHaveCount(0);
    const openChange = async (title: string) => {
      await line(title).click();
      await timeline.locator("[data-change-open-target]").click();
    };
    await openChange("Morning review");
    await expect(page.locator(`[data-desk-tab="automation:${morning.id}"]`)).toBeVisible();
    // Going on along the list keeps what is open beside it.
    await page.locator('[data-change-step="above"]').click();
    await expect(timeline).toContainText("Evening");
    await timeline.locator("[data-change-open-target]").click();
    const eveningTab = page.locator(`[data-desk-tab="automation:${evening.id}"]`);
    await expect(eveningTab.getByRole("tab")).toHaveAttribute("aria-selected", "true");
    await page.goBack();
    await expect(page.locator(`[data-desk-tab="automation:${morning.id}"] [role="tab"]`)).toHaveAttribute("aria-selected", "true");
    await page.goForward();
    await expect(eveningTab.getByRole("tab")).toHaveAttribute("aria-selected", "true");
    await expect(timeline).toContainText("Evening");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    const sheet = page.locator("[data-viewer-dock-sheet][data-open]");
    await expect(sheet).toBeVisible();
    await sheet.getByRole("button", { name: "Collapse panel" }).click();
    await expect(sheet).toHaveCount(0);
    // The face pressed again gives the list back, with or without a step to go back to.
    await page.locator("[data-bar-menu-trigger]:visible").click();
    await page.locator('[data-bar-menu] [data-face="changes"]').click();
    await expect(search).toHaveValue("review");
    await page.locator("[data-phone-tabs-reopen]").click();
    await expect(sheet.getByRole("tab")).toContainText("Evening summary");
    await sheet.getByRole("button", { name: "Collapse panel" }).click();
    await openChange("Morning review");
    await expect(sheet.getByRole("tab")).toHaveCount(2);
    await sheet.getByRole("tab", { name: "Evening summary" }).click();
    await expect(sheet.getByRole("tab", { name: "Evening summary" })).toHaveAttribute("aria-selected", "true");
  });

  for (const phone of [false, true]) test(`the header's back and forward walk an automation's pages beside a task${phone ? " on a phone" : ""}`, async ({ page, runtime }) => {
    if (phone) await page.setViewportSize({ width: 390, height: 844 });
    const post = async (path: string, data: object) => {
      const result = await commandPost(page.request, `${runtime.origin}/api/commands/${path}`, { data });
      expect(result.ok(), await result.text()).toBe(true);
      return result.json();
    };
    const { automation: made } = await post("automation/new", { under: "P1", name: "Morning review", reason: "Synthetic setup", files: [{ path: "main.ts", source: `
      export const config = { on: { event: 'schedule', where: { cron: '0 18 * * 5' } }, limits: { perDay: 5 } };
      /** Summarize the weekly work. */
      export const run = async () => ({ summary: 'Synthetic result' });` }] });
    const { automation } = await post("automation/enable", { automation: made.id, expectedHash: made.hash, reason: "Synthetic setup" });
    await post("automation/run/now", { automation: automation.id });

    await page.goto(`${runtime.origin}/?agent=1&task=T111&view=${encodeURIComponent(`automation:${automation.id}`)}`);
    const shown = page.locator("[data-automation-content]:visible");
    const results = shown.locator("[data-result-open]"), run = shown.locator('[data-run-page="1"]'), lines = shown.locator("[data-change-line]");
    const detail = (seq: string) => shown.locator(`[data-change-detail="${seq}"]`);
    await results.first().click();
    await expect(run).toContainText("Synthetic result");
    await back(page).click();
    await expect(results).toHaveCount(1);
    await forward(page).click();
    await expect(run).toBeVisible();
    // From a page over one result, its automation's name leads to all of them.
    await run.locator("[data-run-automation]").click();
    await expect(results).toHaveCount(1);

    const settingsChanges = shown.locator('[data-automation-pane="changes"]');
    await settingsChanges.click();
    await expect(lines).toHaveCount(2);
    const [newer, older] = await lines.evaluateAll(all => all.map(line => line.getAttribute("data-change-line")!));
    await lines.first().click();
    await expect(detail(newer!)).toBeVisible();
    await shown.locator('[data-change-step="below"]').click();
    await expect(detail(older!)).toBeVisible();
    await page.reload();
    await expect(detail(older!)).toBeVisible();
    // However many were read on along the list, one step back is the list.
    await back(page).click();
    await expect(lines).toHaveCount(2);
    await forward(page).click();
    await expect(detail(older!)).toBeVisible();
    // Closed by the tab it was opened under or by Escape, it is no step to come back to, unlike going forward to it.
    for (const close of [() => settingsChanges.click(), () => page.keyboard.press("Escape")]) {
      await close();
      await expect(lines).toHaveCount(2);
      await forward(page).click();
      await expect(detail(older!)).toBeVisible();
    }
    await page.keyboard.press("Escape");
    await expect(lines).toHaveCount(2);
    await back(page).click();
    await expect(run).toBeVisible();

    // Over the list of automations too, and another pane chosen leaves no opened change behind.
    await page.goto(`${runtime.origin}/?agent=1&face=automations&automation=${automation.id}`);
    await expect(results).toHaveCount(1);
    await settingsChanges.click();
    await lines.first().click();
    await expect(detail(newer!)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(lines).toHaveCount(2);
    await forward(page).click();
    await expect(detail(newer!)).toBeVisible();
    await shown.locator('[data-automation-pane="log"]').click();
    await expect(results).toHaveCount(1);
    await back(page).click();
    await expect(detail(newer!)).toHaveCount(0);
  });

  for (const phone of [false, true]) test(`a change opened by a link gives its list back where it is pressed again${phone ? " on a phone" : ""}`, async ({ page, runtime }) => {
    if (phone) await page.setViewportSize({ width: 390, height: 844 });
    const made = await commandPost(page.request, runtime.origin + "/api/commands/automation/new", { data: { under: "P1", name: "Morning review", reason: "Synthetic setup", files: [{ path: "main.ts", source: `
      export const config = { on: { event: 'schedule', where: { cron: '0 18 * * 5' } }, limits: { perDay: 5 } };
      /** Summarize the weekly work. */
      export const run = async () => ({ summary: 'Synthetic result' });` }] } });
    expect(made.ok(), await made.text()).toBe(true);
    const lines = page.locator("[data-change-line]:visible"), detail = page.locator("[data-change-detail]:visible");
    await page.goto(`${runtime.origin}/?agent=1&face=changes`);
    await expect(lines.first()).toBeVisible();
    const seq = await lines.first().getAttribute("data-change-line");
    const linked = async (address: string, press: () => Promise<void>) => {
      await page.goto(`${runtime.origin}/?agent=1&${address}`);
      await expect(detail).toHaveCount(1);
      const steps = await length(page);
      await press();
      await expect(detail).toHaveCount(0);
      await expect(lines.first()).toBeVisible();
      expect(await length(page)).toBe(steps);
      // Opened from the list and closed the same way, it is no step to come back to.
      await lines.first().click();
      await expect(detail).toHaveCount(1);
      await press();
      await expect(detail).toHaveCount(0);
      await expect(forward(page)).toBeEnabled();
    };
    await linked(`face=changes&chSeq=${seq}`, async () => {
      if (phone) await page.locator("[data-bar-menu-trigger]:visible").click();
      await page.locator(phone ? '[data-bar-menu] [data-face="changes"]' : '[data-face="changes"]:visible').click();
    });
    await linked(`task=T111&view=${encodeURIComponent(`changes:T111?chSeq=${seq}`)}`,
      () => page.locator('[data-inbox-tab="app-changes"]:visible [role="tab"][aria-selected="true"]').click());
    await linked(`task=T111&view=${encodeURIComponent(`change-list?chSeq=${seq}`)}`,
      () => page.locator('[data-inbox-tab="change-list"]:visible [role="tab"][aria-selected="true"]').click());
  });
});
