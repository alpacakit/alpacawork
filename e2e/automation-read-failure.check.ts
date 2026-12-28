import automations from "../packages/i18n/src/locales/en/automations.json" with { type: "json" };
import { expect, pinOverview, test } from "./fixtures.ts";

test("an unreadable automation leaves room around both messages and keeps retry below the reason", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await pinOverview(page);
  await page.route("**/api/commands/automation/get?*", route => route.fulfill({
    status: 503, json: { error: { code: "unavailable", message: "Invalid data", retry: "check", reason: { kind: "validation_error" },
      issues: [{ path: "name", code: "invalid_type", message: "Missing name" }] } },
  }));
  await page.goto(`${runtime.origin}/?agent=1&task=T111&view=automation:A1&summary=1`);
  for (const pane of ["[data-automation-content]", "[data-automation-overview]"]) {
    const alert = page.locator(pane).getByRole("alert");
    await expect(alert.getByRole("button")).toBeVisible();
    await expect(alert).toContainText(automations.window.invalidData);
    const fits = await alert.evaluate((box, selector) => {
      const text = document.createRange();
      text.selectNodeContents(box);
      text.setEndBefore(box.querySelector("[data-message-actions]")!);
      const words = text.getBoundingClientRect();
      const retry = box.querySelector("button")!.getBoundingClientRect();
      const area = box.getBoundingClientRect();
      const panel = box.closest(selector)!.getBoundingClientRect();
      return words.left > panel.left && words.right < panel.right && words.top > area.top && retry.top > words.bottom && retry.bottom < area.bottom;
    }, pane);
    expect(fits).toBe(true);
  }
});
