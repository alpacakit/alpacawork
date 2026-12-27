import { commandPost } from "./command-post.ts";
import { expect, test } from "./fixtures.ts";

test.use({ isolated: true, viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });

test("a draft's destination can be saved or cancelled above the phone's composer", async ({ page, runtime }) => {
  const saved = await commandPost(page.request, `${runtime.origin}/api/commands/automation/new`, {
    headers: { Origin: runtime.origin },
    data: { under: "P1", name: "Weekly count", reason: "Synthetic setup", files: [{ path: "main.ts", source: `
      import type { Config, RunHandler } from 'alpacawork';
      export const config = {
        on: { event: 'schedule', where: { cron: '0 18 * * 5' } },
        timezone: 'Asia/Tokyo',
        limits: { perDay: 1 },
        uses: { destinations: ['sheet'] },
      } satisfies Config;
      /** Send the weekly count. */
      export const run: RunHandler<typeof config> = async (_event, context) => {
        await context.destinations.send({ to: 'sheet', body: { count: 3 } });
        return { summary: 'Sent the count' };
      };
    ` }] },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  const { automation: { id } } = await saved.json();
  await page.goto(`${runtime.origin}/?face=automations&automation=${id}&agent=1`);

  // With no run yet, the results lead to the settings, where turning on waits for the destination.
  await page.locator("[data-automation-turn-on]").click();
  const band = page.locator('[data-automation-band="before-on"]');
  const enable = band.locator("[data-automation-band-act]");
  await expect(enable).toBeDisabled();
  await band.locator("[data-automation-destination-edit]").click();
  const form = band.locator("form");
  await expect(form.locator("[data-automation-destination-url]")).toBeFocused();
  // Checking the hit target without clicking avoids Playwright scrolling a covered control into view.
  await expect.poll(() => form.locator("button").evaluateAll(buttons => buttons.filter(button => {
    const { x, y, width, height } = button.getBoundingClientRect();
    return width > 0 && height > 0 && button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  }).length)).toBe(2);
  await form.locator('button[type="button"]').click();
  await expect(form).toHaveCount(0);
  await expect(enable).toBeVisible();
  await expect(enable).toBeDisabled();
});
