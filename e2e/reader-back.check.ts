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
  await page.setViewportSize({ width: 1440, height: 900 });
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
  const right = page.locator("[data-desk-right]");
  const tab = page.getByRole("tab", { name: "Synthetic preview" });
  await right.locator(`[data-deliverable-row="${id}"]`).click();
  await tab.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to right" }).click();
  await expect(right.getByRole("tab", { name: "Synthetic preview" })).toBeVisible();
  await right.locator("[data-inbox-right-panel] [data-inbox-right-pin]").click();
  await page.mouse.move(600, 100);
  await expect(right).toHaveAttribute("data-inbox-right", "closed");
  await expect(right.getByRole("button", { name: "Synthetic preview" })).toBeVisible();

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
  test.use({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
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
      await expect(restart).toHaveCSS("border-top-style", "solid");
      await expect(restart).toHaveCSS("height", "28px");
      await expect(latest).toHaveCSS("height", "28px");
      await expect(latest).toHaveCSS("text-decoration-line", "underline");
      await latest.click();
      await expect(restart).toHaveCount(0);

      await direct.setViewportSize({ width: 390, height: 844 });
      await direct.goto(`${runtime.origin}/?agent=1&task=T112&view=deliverable:${id}@1`);
      await expect(restart).toBeVisible();
      await expect.poll(() => restart.evaluate(button => {
        const toolbar = button.closest("[data-deliverable-modebar]")!;
        const { left, right } = toolbar.getBoundingClientRect();
        const style = getComputedStyle(toolbar);
        const box = button.getBoundingClientRect();
        return {
          startGap: box.left - left - parseFloat(style.paddingLeft) - parseFloat(style.borderLeftWidth),
          endGap: right - box.right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth),
        };
      })).toEqual({ startGap: 0, endGap: 0 });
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

    await page.locator("[data-deliverable-earlier]").getByRole("button", { name: /Deliverables before these turns/ }).click();
    const overview = await screen(page);
    await page.locator(`[data-deliverable-row="${id}"]:visible`).click();
    await expect(opening(page)).toBeVisible();
    await sameStep(page, overview);
    const item = await screen(page);
    await page.reload();
    await expect(opening(page)).toBeVisible();
    await expect.poll(() => screen(page)).toEqual(item);
    await sameStep(page, overview);
    expect(await back(page).boundingBox()).toEqual(position);

    if (phone) {
      await page.locator("[data-phone-panel-close]").click();
      await expect(opening(page)).toHaveCount(0);
      await expect.poll(() => screen(page)).toEqual(overview);
      await forward(page).click();
      await expect(opening(page)).toBeVisible();
      for (const previous of [overview, task, inbox]) {
        await back(page).click();
        await expect.poll(() => screen(page)).toEqual(previous);
      }
    } else {
      const deliverable = page.locator('[data-desk-tab^="deliverable:"]');
      const historyTab = page.locator('[data-desk-slot="center.top"] [data-desk-tab="history"] [role=tab]');
      await historyTab.click();
      await expect(historyTab).toHaveAttribute("aria-selected", "true");
      await sameStep(page, item);
      await back(page).click();
      await expect.poll(() => screen(page)).toEqual(item);
      await deliverable.getByRole("tab").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Move to right" }).click();
      await expect(page.locator('[data-desk-slot="right.top"]').getByRole("tab", { name: "Synthetic preview" })).toBeVisible();
      await deliverable.getByRole("tab").click({ button: "right" });
      const beforeSplit = await length(page);
      await page.getByRole("menuitem", { name: "Split below" }).click();
      await expect(page.locator('[data-desk-slot="right.bottom"]')).toBeVisible();
      expect(await length(page)).toBe(beforeSplit);
      expect(await back(page).boundingBox()).toEqual(position);

      const rail = page.locator("[data-inbox-rail-body]");
      const pin = rail.locator("[data-inbox-rail-pin]");
      const historyReceivesPresses = () => page.locator("[data-history-buttons]").evaluate(group =>
        [...group.querySelectorAll("button")].every(button => {
          const { x, y, width, height } = button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
        }),
      );
      await page.mouse.move(2, 40);
      await expect.poll(async () => (await rail.boundingBox())?.x).toBe(0);
      await expect.poll(historyReceivesPresses).toBe(true);
      expect(await back(page).boundingBox()).toEqual(position);
      await pin.click();
      await expect(pin).toHaveAttribute("aria-pressed", "true");
      await expect.poll(historyReceivesPresses).toBe(true);
      await pin.click();
      await expect(pin).toHaveAttribute("aria-pressed", "false");
      await expect.poll(() => back(page).boundingBox()).toEqual(position);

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
  test.use({ viewport: { width: 1440, height: 680 }, reducedMotion: "reduce" });

  test("reuse the automation preview and keep linked changes beside the timeline", async ({ page, runtime }) => {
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
    const newest = timeline.getByRole("button", { name: /Scheduled rule.*Created/ }).first();
    await expect(newest).toBeVisible();
    if (await newest.getAttribute("aria-expanded") !== "true") await newest.click();
    await scrollList(timeline);
    await search.fill("review");
    const openChange = async (title: string) => {
      const entry = timeline.locator('[data-change-kind="automation"]')
        .filter({ has: page.getByRole("button", { name: new RegExp(title) }) }).first();
      const toggle = entry.locator("[data-change-row-toggle]");
      if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
      await entry.locator("[data-change-open-target]").click();
    };
    await openChange("Morning review");
    await expect(page.locator(`[data-desk-tab="automation:${morning.id}"]`)).toBeVisible();
    await openChange("Evening");
    const eveningTab = page.locator(`[data-desk-tab="automation:${evening.id}"]`);
    await expect(eveningTab.getByRole("tab")).toHaveAttribute("aria-selected", "true");
    await page.goBack();
    await expect(page.locator(`[data-desk-tab="automation:${morning.id}"] [role="tab"]`)).toHaveAttribute("aria-selected", "true");
    await page.goForward();
    await expect(eveningTab.getByRole("tab")).toHaveAttribute("aria-selected", "true");
    await expect(search).toHaveValue("review");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    const sheet = page.locator("[data-viewer-dock-sheet][data-open]");
    await expect(sheet).toBeVisible();
    await sheet.getByRole("button", { name: "Back to changes" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(search).toHaveValue("review");
    await page.locator("[data-phone-tabs-reopen]").click();
    await expect(sheet.getByRole("tab")).toContainText("Evening summary");
    await sheet.getByRole("button", { name: "Back to changes" }).click();
    await openChange("Morning review");
    await expect(sheet.getByRole("tab")).toHaveCount(2);
    await sheet.getByRole("tab", { name: "Evening summary" }).click();
    await expect(sheet.getByRole("tab", { name: "Evening summary" })).toHaveAttribute("aria-selected", "true");
  });
});
