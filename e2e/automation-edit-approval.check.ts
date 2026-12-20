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

async function createEnabledAutomation(page: Page, runtime: { origin: string }, name: string) {
  const saved = await commandPost(page.request, `${runtime.origin}/api/commands/automation/new`, {
    headers: { Origin: runtime.origin },
    data: { under: "P1", name, files: [{ path: "main.ts", source: `
      export const config = { on: { event: 'schedule', where: { cron: '0 9 * * *' } }, timezone: 'UTC', limits: { perDay: 1 } };
      /** Summarize the morning tasks. */
      export async function run() { return { summary: 'Checked the morning tasks' }; }
    ` }] },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  const draft = (await saved.json()).automation as { id: string; hash: string };
  const enabled = await commandPost(page.request, `${runtime.origin}/api/commands/automation/enable`, {
    headers: { Origin: runtime.origin },
    data: { automation: draft.id, expectedHash: draft.hash },
  });
  expect(enabled.ok(), await enabled.text()).toBe(true);
  return (await enabled.json()).automation as { id: string; hash: string };
}

async function openSettings(page: Page, label: "pc" | "phone") {
  if (label === "pc") {
    await page.locator("[data-inbox-rail]").hover();
    await page.locator("[data-inbox-settings]").click();
    await page.getByRole("button", { name: "All settings…" }).click();
  } else {
    await page.locator("[data-bar-menu-trigger]").click();
    await page.locator("[data-bar-menu]").getByRole("menuitem", { name: /^Settings/i }).click();
  }
}

test("global, project, and individual edit approval settings work and auto-apply updates live edits", async ({ page, runtime }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(`pageerror: ${error.message}`));
  page.on("console", msg => {
    if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
  });

  for (const [label, width, height] of [["pc", 1440, 900], ["phone", 390, 844]] as const) {
    await page.setViewportSize({ width, height });

    // 1. Settings → General: global edit approval toggle (2-way Seg, immediate save).
    await page.goto(`${runtime.origin}/?agent=1`);
    await openSettings(page, label);
    await page.getByRole("tab", { name: "General", exact: true }).click();
    const globalApproval = page.locator("[data-global-automation-approval]");
    await expect(globalApproval).toBeVisible();
    await expect(globalApproval).toHaveAttribute("data-global-automation-approval", label === "pc" ? "manual" : "auto");
    if (label === "phone") {
      await globalApproval.locator('[data-seg="manual"]').click();
      await expect(globalApproval).toHaveAttribute("data-global-automation-approval", "manual");
    }
    await globalApproval.locator('[data-seg="auto"]').click();
    await expect(globalApproval).toHaveAttribute("data-global-automation-approval", "auto");
    await globalApproval.scrollIntoViewIfNeeded();
    await shoot(page, `${label}-settings-general`);

    // 2. Settings → Projects: project 3-way Seg + Save button.
    await page.getByRole("tab", { name: "Projects", exact: true }).click();
    await page.locator('[data-project-row="P1"] button').click();
    const projectApproval = page.locator("[data-project-automation-approval]");
    await expect(projectApproval).toBeVisible();
    const saveProject = page.getByRole("button", { name: "Save", exact: true });
    if (label === "phone") {
      await expect(projectApproval).toHaveAttribute("data-project-automation-approval", "manual");
      await projectApproval.locator('[data-seg="inherit"]').click();
      await saveProject.click();
      await expect(saveProject).toBeHidden();
      await expect(projectApproval).toHaveAttribute("data-project-automation-approval", "inherit");
    }
    await projectApproval.locator('[data-seg="manual"]').click();
    await saveProject.click();
    await expect(saveProject).toBeHidden();
    await expect(projectApproval).toHaveAttribute("data-project-automation-approval", "manual");
    await projectApproval.scrollIntoViewIfNeeded();
    await shoot(page, `${label}-settings-project`);

    // 3. Automation detail: inherits project manual, overrides to auto, auto-applies edit, holds permission-added edit.
    const created = await createEnabledAutomation(page, runtime, `Edit approval fixture ${label}`);
    await page.goto(`${runtime.origin}/?face=automations&agent=1`);
    await page.locator(`[data-automation-open="${created.id}"]`).click();
    const window = page.locator(`[data-automation-window="${created.id}"]`);
    await expect(window).toBeVisible();
    const approval = window.locator("[data-automation-approval]");
    await expect(approval).toBeVisible();
    await expect(approval).toHaveAttribute("data-edit-approval-setting", "inherit");
    await expect(approval).toHaveAttribute("data-edit-approval", "manual");
    await expect(page.locator("[data-automation-edit-status-text]"))
      .toHaveText("The latest version was applied with a person's approval.");
    await approval.scrollIntoViewIfNeeded();
    await shoot(page, `${label}-automation-inherit`);

    await approval.locator('[data-seg="auto"]').click();
    await approval.locator("[data-automation-approval-save]").click();
    await expect(approval).toHaveAttribute("data-edit-approval-setting", "auto");
    await expect(approval).toHaveAttribute("data-edit-approval", "auto");
    await expect(approval.locator("[data-automation-approval-save]")).toBeDisabled();
    await shoot(page, `${label}-automation-auto`);

    // Edit without adding permissions → applies automatically.
    const latestRes = await page.request.get(`${runtime.origin}/api/commands/automation/get?automation=${created.id}`);
    expect(latestRes.ok()).toBe(true);
    const latest = (await latestRes.json()).automation as { hash: string };
    const autoSaved = await commandPost(page.request, `${runtime.origin}/api/commands/automation/save`, {
      headers: { Origin: runtime.origin },
      data: { automation: created.id, expectedHash: latest.hash, files: [{ path: "main.ts", source: `
        export const config = { on: { event: 'schedule', where: { cron: '0 9 * * *' } }, timezone: 'UTC', limits: { perDay: 1 } };
        /** Summarize the morning tasks. */
        export async function run() { return { summary: 'Checked morning tasks v2' }; }
      ` }] },
    });
    expect(autoSaved.ok(), await autoSaved.text()).toBe(true);
    await expect(approval).toHaveAttribute("data-edit-status", "applied");
    await expect(approval).toHaveAttribute("data-edit-by", "auto");
    await expect(page.locator("[data-automation-edit-status-text]"))
      .toHaveText("The latest version was applied automatically.");

    // Edit adding coordinator permission → waits for person's confirmation.
    const afterAuto = (await autoSaved.json()).automation as { hash: string };
    const permSaved = await commandPost(page.request, `${runtime.origin}/api/commands/automation/save`, {
      headers: { Origin: runtime.origin },
      data: { automation: created.id, expectedHash: afterAuto.hash, files: [{ path: "main.ts", source: `
        export const config = { on: { event: 'schedule', where: { cron: '0 9 * * *' } }, timezone: 'UTC', limits: { perDay: 1 }, uses: { coordinator: true } };
        /** Summarize the morning tasks. */
        export async function run() { return { summary: 'Checked morning tasks v3' }; }
      ` }] },
    });
    expect(permSaved.ok(), await permSaved.text()).toBe(true);
    await expect(approval).toHaveAttribute("data-edit-status", "awaiting");
    await expect(page.locator("[data-automation-edit-status-text]"))
      .toHaveText("The edit adds permissions or destinations, so a person must approve it.");
    await shoot(page, `${label}-automation-permission-wait`);
  }

  expect(errors).toEqual([]);
});
