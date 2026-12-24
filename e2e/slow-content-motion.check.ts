import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { ControlStore } from "@alpacawork/db";
import { RunStore } from "@alpacawork/runs";
import { expect, open, openAbout, settleMotion, test } from "./fixtures.ts";
import { patchTask } from "./fixture/task-state.ts";

// A report, a task whose body names a deliverable, and a task reference: what answers late must not move the person
// on, reopen what they closed, or leave a card off the screen.
const REPORT = [
  "The synthetic check passed after the earlier findings were cleared.",
  "",
  "- First finding: the embedded view keeps its own scroll and the version can still be changed.",
  "- Second finding: the phone lays the two previews one below the other and names which is which.",
  "- Third finding: copying an ID selects it and the action stays next to the words that describe it.",
].join("\n");
const DELIVERABLE = {
  latest: 4, deliverable: { id: "D7123", name: "Attributes and version comparison design", note: "" },
  version: { number: 4, based_on: 3, change: "Explains how to open changed items and read a partly saved diff.",
    created_at: "2026-12-19T14:13:00Z", source: "agent", turn: null },
  parts: [], preceding: 3, following: null, verdicts: [], addresses: [], run: null,
};
const LONG_TITLE = "Synthetic long task title that keeps wrapping across many lines to exceed the height of the screen. ".repeat(30);

test.use({
  isolated: true, fixedTime: false,
  runtimePrepare: async ({}, use) => {
    await use(root => {
      const store = new RunStore(root, { busyTimeoutMs: 1000 });
      try { writeFileSync(join(store.prepareFolder("R3"), "stdout.log"), `${REPORT}\n`); } finally { store.close(); }
      const control = new ControlStore(root, { busyTimeoutMs: 1000 });
      try { control.write(db => db.prepare("UPDATE runs SET result = ? WHERE id = 3").run(REPORT)); } finally { control.close(); }
      patchTask(root, "T113", { values: { notes: "See deliverable D7123@4." } });
      patchTask(root, "T111", { values: { notes: "Related tasks: T114, T999 and T998.\n\n" + Array.from({ length: 12 },
        () => "Following notes keep the task reference near the top reachable while the screen scrolls.").join("\n\n") } });
    });
  },
});

async function syntheticTask(page: Page, origin: string, id: string, title: string) {
  const response = await page.request.get(`${origin}/api/task/view?task=T114`);
  expect(response.ok(), "the fixture task view should be readable").toBe(true);
  const view = await response.json();
  view.task.id = id; view.task.path = `tasks/${id}`; view.task.title = title;
  view.row = { ...view.row, id, path: `tasks/${id}`, title };
  return view;
}

test("late answers leave cards on the screen and closed rows closed", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });

  await test.step("a touch opens a deliverable directly without a card while its answer is late", async () => {
    const browser = page.context().browser()!;
    const touchContext = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: "en-US" });
    try {
      const touch = await touchContext.newPage();
      let releaseDeliverable!: () => void;
      const deliverableGate = new Promise<void>(resolve => { releaseDeliverable = resolve; });
      let deliverableRequests = 0;
      await touch.route(url => url.pathname.endsWith("/deliverable/get"), async route => {
        deliverableRequests++;
        await deliverableGate;
        await route.fulfill({ json: DELIVERABLE });
      });
      await touch.goto(`${runtime.origin}/?task=T113&agent=1`);
      await openAbout(touch.locator("aside[data-reader-mode]"));
      const reference = touch.locator("[data-deliverable-reference]").first();
      await expect(reference).toBeVisible();
      await expect(reference).not.toHaveAttribute("aria-haspopup", "dialog");
      await reference.tap();
      await expect.poll(() => deliverableRequests, "the pressed deliverable should read its deliverable once").toBe(1);
      await expect(touch.locator("[data-badge-card]"), "a touch should not show a preview card for a deliverable").toHaveCount(0);
      await expect(touch.locator("[data-deliverable-stage]"), "the deliverable should wait for its answer").toHaveCount(0);
      releaseDeliverable();
      await expect(touch.locator("[data-deliverable-stage]")).toHaveAttribute("data-deliverable-stage", "D7123");
      await expect(touch.locator("[data-badge-card]")).toHaveCount(0);
      expect(deliverableRequests).toBe(1);
    } finally { await touchContext.close(); }
  });
  await test.step("a task reference card keeps the pointer, fits the screen and stays gone after leaving", async () => {
    const taskView = await syntheticTask(page, runtime.origin, "T999", LONG_TITLE);
    let releaseTask!: () => void;
    const taskGate = new Promise<void>(resolve => { releaseTask = resolve; });
    let taskRequests = 0;
    await page.route(url => url.pathname === "/api/task/view" && url.searchParams.get("task") === "T999", async route => {
      taskRequests++;
      await taskGate;
      await route.fulfill({ json: taskView });
    });
    await page.goto(`${runtime.origin}/?task=T111&agent=1`);
    await openAbout(page.locator("aside[data-reader-mode]"));
    const reference = page.locator('[data-task-reference="T999"]').first();
    await expect(reference).toBeVisible();
    const referenceBox = (await reference.boundingBox())!;
    await page.mouse.move(referenceBox.x + referenceBox.width / 2, referenceBox.y + referenceBox.height / 2);
    const card = page.locator("[data-badge-card]");
    await expect(card).toBeVisible();
    const firstCardBox = (await card.boundingBox())!;
    await page.mouse.move(firstCardBox.x + firstCardBox.width / 2, firstCardBox.y + firstCardBox.height / 2, { steps: 12 });
    await page.waitForTimeout(320);
    await expect(card, "the card should stay while the pointer crosses to it").toBeVisible();
    await page.mouse.move(20, 20);
    await expect(card, "the card should close after the pointer leaves").toHaveCount(0);
    releaseTask();
    await page.waitForTimeout(350);
    await expect(card, "a late answer must not reopen a card the pointer left").toHaveCount(0);
    expect(taskRequests, "leaving before the answer should not ask again").toBe(1);

    // The answer is now held, so the card opens at its full height; put the reference near each edge in turn.
    await reference.evaluate(element => {
      const area = element.closest("[data-reader-content]")!, box = area.getBoundingClientRect();
      area.scrollTop += element.getBoundingClientRect().top - box.top - 12;
    });
    await page.waitForTimeout(100);
    const nearTop = (await reference.boundingBox())!;
    await page.mouse.move(nearTop.x + nearTop.width / 2, nearTop.y + nearTop.height / 2);
    await expect(card).toBeVisible();
    await settleMotion(page, card);
    const topBox = (await card.boundingBox())!;
    expect(topBox.x, "card left edge near the top should stay inside the screen").toBeGreaterThanOrEqual(8);
    expect(topBox.y, "card top edge near the top should stay inside the screen").toBeGreaterThanOrEqual(8);
    expect(topBox.x + topBox.width, "card right edge near the top should stay inside the screen").toBeLessThanOrEqual(1440 - 8);
    expect(topBox.y + topBox.height, "card bottom edge near the top should stay inside the screen").toBeLessThanOrEqual(900 - 8);
    await page.mouse.move(20, 20);
    await expect(card).toHaveCount(0);
    await reference.evaluate(element => {
      const area = element.closest("[data-reader-content]")!, box = area.getBoundingClientRect();
      area.scrollTop += element.getBoundingClientRect().bottom - box.bottom + 12;
    });
    await page.waitForTimeout(100);
    const nearBottom = (await reference.boundingBox())!;
    await page.mouse.move(nearBottom.x + nearBottom.width / 2, nearBottom.y + nearBottom.height / 2);
    await expect(card).toBeVisible();
    await settleMotion(page, card);
    const bottomBox = (await card.boundingBox())!;
    expect(bottomBox.x, "card left edge near the bottom should stay inside the screen").toBeGreaterThanOrEqual(8);
    expect(bottomBox.y, "card top edge near the bottom should stay inside the screen").toBeGreaterThanOrEqual(8);
    expect(bottomBox.x + bottomBox.width, "card right edge near the bottom should stay inside the screen").toBeLessThanOrEqual(1440 - 8);
    expect(bottomBox.y + bottomBox.height, "card bottom edge near the bottom should stay inside the screen").toBeLessThanOrEqual(900 - 8);
    await page.mouse.move(20, 20);
    await expect(card).toHaveCount(0);

    // A phone opens the same card by a press; it fits there too.
    const browser = page.context().browser()!;
    const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: "en-US" });
    try {
      const phone = await phoneContext.newPage();
      await phone.goto(`${runtime.origin}/?task=T111&agent=1`);
      await openAbout(phone.locator("aside[data-reader-mode]"));
      const phoneReference = phone.locator('[data-task-reference="T999"]').first();
      await expect(phoneReference).toBeVisible();
      await phoneReference.tap();
      const phoneCard = phone.locator("[data-badge-card]");
      await expect(phoneCard).toBeVisible();
      await settleMotion(phone, phoneCard);
      const phoneBox = (await phoneCard.boundingBox())!;
      expect(phoneBox.x).toBeGreaterThanOrEqual(8);
      expect(phoneBox.y).toBeGreaterThanOrEqual(8);
      expect(phoneBox.x + phoneBox.width).toBeLessThanOrEqual(390 - 8);
      expect(phoneBox.y + phoneBox.height).toBeLessThanOrEqual(844 - 8);
    } finally { await phoneContext.close(); }
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  await test.step("closing a row before its late answer leaves it closed", async () => {
    let releaseRun!: () => void;
    const runGate = new Promise<void>(resolve => { releaseRun = resolve; });
    let runRequests = 0;
    const fresh = await page.context().newPage();
    try {
      await fresh.setViewportSize({ width: 1440, height: 900 });
      await fresh.route(url => url.pathname.endsWith("/run/get") && url.searchParams.get("run") === "R3", async route => {
        runRequests++;
        await runGate;
        await route.continue();
      });
      await open(fresh, runtime, "?task=T111&agent=1");
      const workHead = fresh.locator("[data-turn-work-head]").first();
      if ((await workHead.getAttribute("aria-expanded")) !== "true") await workHead.click();
      await settleMotion(fresh, fresh.locator("aside[data-reader-mode]"));
      const reportRow = fresh.locator('[data-flow-row="report:request-R3"]');
      await reportRow.evaluate(element => {
        const area = element.closest("[data-reader-content]")!, box = area.getBoundingClientRect();
        area.scrollTop += element.getBoundingClientRect().top - box.top - 180;
      });
      await reportRow.locator('[data-turn-open="report"]').click();
      await expect.poll(() => runRequests, "opening the report should ask for its run result").toBe(1);
      await reportRow.locator('[data-turn-open="report"]').click();
      await expect(reportRow.locator('[data-turn-open="report"]')).toHaveAttribute("aria-expanded", "false");
      const answered = fresh.waitForResponse(response => new URL(response.url()).pathname.endsWith("/run/get") && new URL(response.url()).searchParams.get("run") === "R3").catch(() => null);
      releaseRun();
      await answered;
      await settleMotion(fresh, reportRow);
      const closedHeight = (await reportRow.boundingBox())!.height;
      await fresh.waitForTimeout(250);
      await expect(reportRow.locator('[data-turn-open="report"]'), "the row should stay closed after its late answer").toHaveAttribute("aria-expanded", "false");
      await expect(reportRow.locator("[data-turn-whole]"), "a closed row should not show the late result").toHaveCount(0);
      const afterHeight = (await reportRow.boundingBox())!.height;
      expect(Math.abs(afterHeight - closedHeight), `the closed row height changed from ${closedHeight} to ${afterHeight} after the late answer`).toBeLessThan(1);
      expect(runRequests).toBe(1);
    } finally { await fresh.close(); }
  });
});
