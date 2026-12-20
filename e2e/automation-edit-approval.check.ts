import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { commandPost } from "./command-post.ts";
import { expect, test } from "./fixtures.ts";

test.use({ isolated: true, reducedMotion: "reduce" });

const shotsDir = process.env.ALPACAWORK_EDIT_APPROVAL_SHOTS;
async function shoot(page: Page, name: string) {
  if (!shotsDir) return;
  mkdirSync(shotsDir, { recursive: true });
  await page.screenshot({ path: join(shotsDir, `${name}.png`), animations: "disabled" });
}

async function createEnabledAutomation(page: Page, runtime: { origin: string }) {
  const saved = await commandPost(page.request, `${runtime.origin}/api/commands/automation/new`, {
    headers: { Origin: runtime.origin },
    data: { under: "P1", name: "Edit approval fixture", files: [{ path: "main.ts", source: `
      export const config = { on: { event: 'schedule', where: { cron: '0 9 * * *' } }, timezone: 'UTC', limits: { perDay: 1 } };
      /** Summarize the morning tasks. */
      export async function run() { return { summary: 'Checked the morning tasks' }; }
    ` }] },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  const draft = (await saved.json()).automation as { id: string; hash: string };
  const enabled = await commandPost(page.request, `${runtime.origin}/api/commands/automation/enable`, {
    headers: { Origin: runtime.origin },
    data: { automation: draft.id, expectedHash: draft.hash, acknowledgeReview: true },
  });
  expect(enabled.ok(), await enabled.text()).toBe(true);
  return draft.id;
}

test("automation detail with a synthetic edit approval fixture", async ({ page, runtime }) => {
  for (const [label, width, height] of [["pc", 1440, 900], ["phone", 390, 844]] as const) {
    const id = await createEnabledAutomation(page, runtime);
    await page.setViewportSize({ width, height });
    await page.goto(`${runtime.origin}/?face=automations&automation=${id}&agent=1`);
    const window = page.locator(`[data-automation-window="${id}"]`);
    await expect(window).toBeVisible();
    await expect(page.locator("[data-automation-about]")).toBeVisible();
    const approval = window.locator("[data-automation-approval]");
    await expect(approval).toBeVisible();
    await expect(approval).toHaveAttribute("data-edit-approval", "manual");
    await expect(page.locator("[data-automation-edit-status-text]"))
      .toHaveText("The latest version was applied with a person's approval.");
    await approval.scrollIntoViewIfNeeded();
    await shoot(page, `${label}-after-manual`);
    await approval.locator('[data-seg="auto"]').click();
    await approval.locator("[data-automation-approval-save]").click();
    await expect(approval).toHaveAttribute("data-edit-approval", "auto");
    await expect(approval.locator("[data-automation-approval-save]")).toBeDisabled();
    await shoot(page, `${label}-after-auto`);
    await page.reload();
    await expect(window).toBeVisible();
    await expect(window.locator("[data-automation-approval]")).toHaveAttribute("data-edit-approval", "auto");
    await expect(page.locator("[data-automation-edit-status-text]"))
      .toHaveText("The latest version was applied with a person's approval.");
  }
});
