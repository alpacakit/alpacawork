import { commandPost } from "./command-post.ts";
import { expect, test } from "./fixtures.ts";

test.use({ isolated: true, reducedMotion: "reduce" });

async function createEnabledAutomation(page: Parameters<Parameters<typeof test>[2]>[0]["page"], origin: string, name: string) {
  const saved = await commandPost(page.request, `${origin}/api/commands/automation/new`, {
    headers: { Origin: origin },
    data: {
      under: "P1",
      name,
      files: [{
        path: "main.ts",
        source: `
          export const config = { on: { event: 'schedule', where: { cron: '0 9 * * *' } }, timezone: 'UTC', limits: { perDay: 1 } };
          /** Summarize the morning tasks. */
          export async function run() { return { summary: 'Checked morning tasks v1' }; }
        `,
      }],
    },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  const draft = (await saved.json()).automation as { id: string; hash: string };
  const enabled = await commandPost(page.request, `${origin}/api/commands/automation/enable`, {
    headers: { Origin: origin },
    data: { automation: draft.id, expectedHash: draft.hash },
  });
  expect(enabled.ok(), await enabled.text()).toBe(true);
  return (await enabled.json()).automation as { id: string; hash: string };
}

async function saveVersion(page: Parameters<Parameters<typeof test>[2]>[0]["page"], origin: string, id: string, source: string) {
  const currentRes = await page.request.get(`${origin}/api/commands/automation/get?automation=${id}`);
  expect(currentRes.ok()).toBe(true);
  const current = (await currentRes.json()).automation as { hash: string };
  const saved = await commandPost(page.request, `${origin}/api/commands/automation/save`, {
    headers: { Origin: origin },
    data: { automation: id, expectedHash: current.hash, files: [{ path: "main.ts", source }] },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  return (await saved.json()).automation as { id: string; hash: string };
}

test("new version band checkbox skips future review, auto-switches next edit, and the row restores review", async ({ page, runtime }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(`pageerror: ${error.message}`));
  page.on("console", msg => {
    if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
  });

  await page.setViewportSize({ width: 1440, height: 900 });

  const created = await createEnabledAutomation(page, runtime.origin, "Morning review flow");
  await saveVersion(page, runtime.origin, created.id, `
    export const config = { on: { event: 'schedule', where: { cron: '0 9 * * *' } }, timezone: 'UTC', limits: { perDay: 1 } };
    /** Summarize the morning tasks v2. */
    export async function run() { return { summary: 'ok' }; }
  `);

  await page.goto(`${runtime.origin}/?face=automations&agent=1`);
  await page.locator(`[data-automation-open="${created.id}"]`).click();
  const detail = page.locator(`[data-automation-window="${created.id}"]`);
  await expect(detail).toBeVisible();

  const band = detail.locator('[data-automation-band="awaiting"]');
  await expect(band).toBeVisible();
  const approvalRow = detail.locator("[data-automation-approval]");
  const select = approvalRow.locator("select");
  await expect(approvalRow).toHaveAttribute("data-edit-approval-setting", "inherit");
  await expect(approvalRow).toHaveAttribute("data-edit-approval", "manual");
  await expect(select).toHaveValue("inherit");

  // 1. Check the band checkbox and switch: sets this automation to no review and applies v2.
  const alwaysCheckbox = band.locator('[data-automation-always] input[type="checkbox"]');
  await alwaysCheckbox.check();
  await band.locator("[data-automation-band-act]").click();
  await expect(band).toBeHidden();
  await expect(detail).toContainText("Summarize the morning tasks v2.");
  await expect(approvalRow).toHaveAttribute("data-edit-approval-setting", "auto");
  await expect(approvalRow).toHaveAttribute("data-edit-approval", "auto");
  await expect(select).toHaveValue("auto");

  // 2. Next edit without extra permissions switches automatically without showing the band.
  await saveVersion(page, runtime.origin, created.id, `
    export const config = { on: { event: 'schedule', where: { cron: '0 9 * * *' } }, timezone: 'UTC', limits: { perDay: 1 } };
    /** Summarize the morning tasks v3. */
    export async function run() { return { summary: 'ok' }; }
  `);
  await expect(detail).toContainText("Summarize the morning tasks v3.");
  await expect(band).toBeHidden();

  // 3. Restore inheriting the global review setting from the single row; next edit waits again.
  await select.selectOption("inherit");
  await expect(approvalRow).toHaveAttribute("data-edit-approval-setting", "inherit");
  await expect(approvalRow).toHaveAttribute("data-edit-approval", "manual");

  await saveVersion(page, runtime.origin, created.id, `
    export const config = { on: { event: 'schedule', where: { cron: '0 9 * * *' } }, timezone: 'UTC', limits: { perDay: 1 } };
    /** Summarize the morning tasks v4. */
    export async function run() { return { summary: 'ok' }; }
  `);
  await expect(band).toBeVisible();
  await expect(band.locator('[data-automation-always] input[type="checkbox"]')).toBeVisible();

  expect(errors).toEqual([]);
});
