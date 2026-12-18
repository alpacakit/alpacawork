import type { Page } from "@playwright/test";
import { commandPost } from "./command-post.ts";
import { questionRow } from "./fixture/list-rows.ts";
import { expect, open, test } from "./fixtures.ts";

test.use({ isolated: true, runtimePrepare: async ({}, use) => {
  await use(root => questionRow(root, "T112"));
} });

const back = (page: Page) => page.locator("[data-history-back]");
const forward = (page: Page) => page.locator("[data-history-forward]");
const opening = (page: Page) => page.locator('[data-deliverable-stage]:visible');
const length = (page: Page) => page.evaluate(() => history.length);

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
    await expect(back(direct)).toBeDisabled();
    await expect(forward(direct)).toBeDisabled();
    await direct.close();

    await open(page, runtime, "?agent=1");
    await expect(page.locator('[data-inbox-task-list="inbox"]')).toBeVisible();
    await expect(back(page)).toBeDisabled();
    const position = await back(page).boundingBox();
    const inbox = await screen(page);
    await page.locator("[data-inbox-open-other]").click();
    await expect(page.locator('[data-inbox-task-list="other"]')).toBeVisible();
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
    }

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
    } else {
      const deliverable = page.locator('[data-desk-tab^="deliverable:"]');
      const bar = deliverable.locator('xpath=ancestor::*[@data-inbox-tabbar]');
      const overviewTab = bar.locator('[data-desk-tab="overview"] [role=tab]');
      await overviewTab.click();
      await expect(overviewTab).toHaveAttribute("aria-selected", "true");
      await sameStep(page, item);
      await deliverable.getByRole("tab").click({ button: "right" });
      const beforeSplit = await length(page);
      await page.getByRole("menuitem", { name: "Split below" }).click();
      await expect(page.locator('[data-desk-slot="right.bottom"]')).toBeVisible();
      expect(await length(page)).toBe(beforeSplit);
      expect(await back(page).boundingBox()).toEqual(position);
      await page.locator('[data-desk-tab^="deliverable:"] [data-inbox-tab-close]').click();
      await expect(opening(page)).toHaveCount(0);
      expect(await length(page)).toBe(beforeSplit);
    }
  });
});
