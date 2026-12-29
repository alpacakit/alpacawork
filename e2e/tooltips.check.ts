import type { AgentLimits } from "@alpacawork/contract/agent-limits";
import type { Page } from "@playwright/test";
import { SAMPLE_NOW } from "./fixture/sample.ts";
import { expect, test } from "./fixtures.ts";

// The browser draws a box of its own for the nearest `title` round the pointer, and no page can see it. What can be
// read is what it would be drawn from: nothing while the app's own layer holds the title of what the pointer is on.
const browserTip = (page: Page, at: { x: number; y: number }) => page.evaluate(({ x, y }) =>
  document.elementFromPoint(x, y)?.closest("[title]")?.getAttribute("title") || null, at);

const agents: AgentLimits[] = (["opencode", "claude"] as const).map(adapter => ({
  adapter, state: "ok", account: null, failedAt: null, observedAt: SAMPLE_NOW,
  windows: [{ kind: "weekly", minutes: 10_080, model: null, usedPercent: 30, resetsAt: null }],
}));

test.beforeEach(async ({ page, runtime }) => {
  await page.route("**/api/limits*", route => route.fulfill({ json: {
    agents, stack: agents.map(({ adapter }) => ({ adapter, model: null })),
  } }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(runtime.origin);
});

test("pressing what the pointer rests on leaves the browser no title of its own to show", async ({ page }) => {
  const trigger = page.locator("[data-inbox-left-head] [data-limits-trigger]");
  await expect(trigger.locator("[data-limits-agent]")).toHaveCount(2);
  const label = await trigger.getAttribute("aria-label");
  const box = (await trigger.boundingBox())!, at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(at.x, at.y);
  await expect(page.locator("[data-inbox-title-tip]")).toHaveText(label!);
  expect(await browserTip(page, at)).toBeNull();

  // The panel it opens takes the focus from under the pointer.
  await page.mouse.down();
  await page.mouse.up();
  const panel = page.getByRole("dialog");
  await expect(panel).toBeVisible();
  await expect(page.locator("[data-inbox-title-tip]")).toHaveCount(0);
  await expect(trigger).not.toBeFocused();
  expect(await browserTip(page, at)).toBeNull();

  // So does another window, or a page framed in this one.
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  expect(await browserTip(page, at)).toBeNull();

  // Once the pointer is elsewhere, the button has its title again.
  await page.keyboard.press("Escape");
  await page.mouse.move(700, 450);
  await expect(trigger).toHaveAttribute("title", label!);
});
