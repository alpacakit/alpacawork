import { commandPost } from "./command-post.ts";
import { expect, test } from "./fixtures.ts";

test.use({ isolated: true, reducedMotion: "reduce" });

async function createEnabledAutomation(page: Parameters<Parameters<typeof test>[2]>[0]["page"], origin: string, name: string) {
  const saved = await commandPost(page.request, `${origin}/api/commands/automation/new`, {
    headers: { Origin: origin },
    data: {
      under: "P1",
      name,
      reason: "Create automation for approval check",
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
    data: { automation: draft.id, expectedHash: draft.hash, reason: "Enable automation for approval check" },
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
    data: { automation: id, expectedHash: current.hash, reason: "Save updated version for approval check", files: [{ path: "main.ts", source }] },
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

  // 1. Check the band checkbox, enter a reason, and switch: sets this automation to no review and applies v2.
  const switchButton = band.locator("[data-automation-band-act]");
  await expect(switchButton).toBeEnabled();
  await band.locator(`#automation-switch-reason-${created.id}`).fill("Allow future edits without review");
  const alwaysCheckbox = band.locator('[data-automation-always] input[type="checkbox"]');
  await alwaysCheckbox.check();
  await expect(switchButton).toBeEnabled();
  await switchButton.click();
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

  // 3. Restore inheriting the global review setting from the single row via the reason dialog; next edit waits again.
  await select.selectOption("inherit");
  const reasonDialog = page.locator('[data-automation-approval-confirm="inherit"]');
  await expect(reasonDialog).toBeVisible();
  const confirmButton = reasonDialog.locator("[data-automation-approval-confirm-yes]");
  await expect(confirmButton).toBeEnabled();
  await reasonDialog.locator("[data-change-reason-input]").fill("Restore inherited review policy");
  await expect(confirmButton).toBeEnabled();
  await confirmButton.click();
  await expect(reasonDialog).toBeHidden();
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

test("the version diff keeps the change reason visible as it opens on a phone", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const created = await createEnabledAutomation(page, runtime.origin, "Morning review flow");
  await saveVersion(page, runtime.origin, created.id, `
    export const config = { on: { event: 'schedule', where: { cron: '0 9 * * *' } }, timezone: 'UTC', limits: { perDay: 1 } };
    /** Summarize the morning tasks v2. */
    export async function run() { return { summary: 'ok' }; }
  `);

  await page.goto(`${runtime.origin}/?face=automations&agent=1`);
  await page.locator(`[data-automation-open="${created.id}"]`).click();
  const band = page.locator('[data-automation-band="awaiting"]');
  const head = band.locator("[data-automation-band-head]");
  const headingHeight = () => head.evaluate((element: HTMLElement) => element.offsetHeight);
  await expect(head).toBeVisible();
  const before = await headingHeight();
  const diff = band.locator("[data-automation-diff]");
  const reason = band.locator("[data-change-reason-input]");
  const isUncovered = () => band.locator("[data-change-reason-field]").evaluate(field => {
    const { top, bottom, left, width } = field.getBoundingClientRect();
    return [top + 2, bottom - 2].every(y => field.contains(document.elementFromPoint(left + width / 2, y)));
  });
  // Start with the heading scrolled away and the reason and the diff button in view.
  await reason.evaluate(element => {
    const field = element.closest("[data-change-reason-field]")!;
    const reader = element.closest<HTMLElement>("[data-automation-content]")!;
    reader.scrollTop += field.getBoundingClientRect().top - reader.getBoundingClientRect().top - 12;
  });
  await expect(diff).toBeInViewport();
  expect(await isUncovered()).toBe(true);
  await diff.click();
  expect(await isUncovered()).toBe(true);
  await expect(band.locator('[data-automation-source-diff] [data-line="add"]').first()).toBeVisible();
  expect(await isUncovered()).toBe(true);
  expect(await headingHeight()).toBe(before);
  await expect(diff).toBeFocused();

  await reason.click();
  await reason.pressSequentially("Review the change");
  await expect(reason).toHaveValue("Review the change");

  await diff.click();
  await expect(diff).toHaveAttribute("aria-expanded", "false");
  await expect(reason).toHaveValue("Review the change");
});
