import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect, open } from './fixtures.ts';

// Saves and refusals go through config/set, so each case has a server of its own.
test.use({ isolated: true });

/** Opens the settings where they start, on General, whose Advanced options stand open. */
async function openGeneral(page: Page) {
  await page.keyboard.press('Control+,');
  await expect(page.locator('#limit-attachment_mib')).toBeVisible();
}

/** The save row of the tab shown (here General, while a limit is changed): what is saved, and its two buttons. */
const foot = (page: Page) => page.locator('[data-settings-foot]');

test("the settings' foot says what is saved, and its buttons do what they say: discard, save, and a refused save", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, runtime);
  await openGeneral(page);
  const status = foot(page).getByRole('status');
  const discard = foot(page).getByRole('button', { name: 'Discard changes' }), save = foot(page).getByRole('button', { name: 'Save', exact: true });
  // Most of General applies at once, so its foot stands only while a limit waits to be saved.
  await expect(foot(page)).toHaveCount(0);
  const settings = page.getByRole('region', { name: 'Settings', exact: true });
  const scroll = settings.locator('[data-settings-face-scroll]');
  await scroll.evaluate(element => element.scrollTo({ top: element.scrollHeight }));
  // At the end of a long page the close of its tab and the tabs of the settings are still in reach.
  expect(await scroll.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await expect(page.locator('[data-desk-tab=settings]').getByRole('button')).toBeInViewport();
  await expect(page.getByRole('tab', { name: 'Notifications', exact: true })).toBeInViewport();

  const attachment = page.locator('#limit-attachment_mib');
  const before = await attachment.inputValue();
  await attachment.fill('60');
  await expect(status).toHaveText('Unsaved: Max size per attachment (MiB)');
  // The foot that came up leaves the field being typed in on the screen.
  await expect(attachment).toBeInViewport({ ratio: 1 });
  await expect(discard).toBeEnabled();
  await scroll.evaluate(element => element.scrollTo({ top: element.scrollHeight }));
  await expect(save).toBeInViewport();
  await discard.click();
  await expect(page.locator('[data-toast]')).toHaveCount(0);
  await expect(attachment).toHaveValue(before);
  await expect(foot(page)).toHaveCount(0);

  // A save refused because config.yaml changed elsewhere keeps the draft, says so by the buttons, and reads the latest.
  const file = join(runtime.root, 'config.yaml');
  writeFileSync(file, `${readFileSync(file, 'utf8')}\n# changed elsewhere\n`);
  const limit = page.locator('#limit-attachment_mib');
  const limitBefore = await limit.inputValue();
  await limit.fill('60');
  await page.locator('#server-advanced').evaluate(element => element.scrollIntoView({ block: 'start' }));
  await save.click();
  // Said where the save was pressed, with the fields above still in view.
  const refusal = foot(page).getByRole('button', { name: 'Load the latest' });
  await expect(refusal).toBeInViewport();
  await expect(page.locator('#limit-parallel')).toBeInViewport();
  await expect(limit).toHaveValue('60');
  // The refusal is the one thing said: the waiting change is not reported over its reason.
  await expect(foot(page).getByText('Unsaved:')).toHaveCount(0);
  await scroll.evaluate(element => element.scrollTo({ top: element.scrollHeight }));
  await refusal.click();
  await expect(limit).toHaveValue(limitBefore);
  await expect(foot(page)).toHaveCount(0);

  // A successful save says so and leaves nothing waiting.
  await limit.fill('60');
  await save.click();
  await expect(page.locator('[data-toast]')).toHaveCount(1);
  await expect(foot(page)).toHaveCount(0);
  // With a change waiting, the save row is still in reach even at the top of General on a phone.
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(attachment).toBeVisible();
  await expect(attachment).toHaveValue('60');
  await attachment.fill('70');
  await page.locator('[data-settings-face-scroll]').evaluate(element => element.scrollTo({ top: 0 }));
  await expect(save).toBeInViewport();
  await discard.click();
});

test('departing from a dirty settings editor confirms and only an explicit discard loses the draft', async ({ page, runtime }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await open(page, runtime);
  await openGeneral(page);
  const settings = page.getByRole('region', { name: 'Settings', exact: true });
  const ask = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
  const attachment = page.locator('#limit-attachment_mib');
  const before = await attachment.inputValue();
  const change = before === '60' ? '61' : '60';
  await attachment.fill(change);

  await page.getByRole('tab', { name: 'Notifications' }).click();
  await expect(ask).toBeVisible();
  await ask.getByRole('button', { name: 'Keep editing' }).click();
  await expect(attachment).toHaveValue(change);
  await expect(settings.getByRole('tab', { name: 'General' })).toHaveAttribute('aria-selected', 'true');

  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(ask).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(attachment).toHaveValue(change);
  // Back leaves the settings too, so it asks.
  await page.goBack();
  await expect(ask).toBeVisible();
  await ask.getByRole('button', { name: 'Discard changes' }).click();
  await expect(settings).toHaveCount(0);

  await openGeneral(page);
  await expect(attachment).toHaveValue(before);
  await page.getByRole('tab', { name: 'Snippets' }).click();
  await page.locator('[data-add-snippet]').click();
  const snippet = page.locator('#snippet-text');
  await snippet.fill('Draft snippet');
  await expect(page.locator('[data-snippet-save]').getByRole('button', { name: 'Save', exact: true })).toBeInViewport();
  await page.locator('[data-snippet-back]').click();
  await ask.getByRole('button', { name: 'Keep editing' }).click();
  await expect(snippet).toHaveValue('Draft snippet');
  await page.getByRole('tab', { name: 'Notifications' }).click();
  await ask.getByRole('button', { name: 'Discard changes' }).click();
  await expect(page.getByRole('tab', { name: 'Notifications' })).toHaveAttribute('aria-selected', 'true');
  const notify = page.locator('#setting-push-done');
  const checked = await notify.getAttribute('aria-checked');
  await notify.click();
  await expect(notify).toHaveAttribute('aria-checked', checked === 'true' ? 'false' : 'true');
  await page.getByRole('tab', { name: 'Snippets' }).click();
  await expect(ask).toHaveCount(0);
  await expect(snippet).toHaveCount(0);
  await expect(page.locator('[data-add-snippet]')).toBeVisible();

  await page.getByRole('tab', { name: 'Projects' }).click();
  const project = page.locator('[data-projects-list] button').first();
  await project.click();
  const name = page.locator('#project-name');
  await expect(name).toBeVisible();
  const original = await name.inputValue();
  await name.fill('Draft project name');
  await expect(page.locator('[data-project-save]').getByRole('button', { name: 'Save', exact: true })).toBeInViewport();
  const back = page.locator('[data-dialog-back]');
  await back.click();
  await ask.getByRole('button', { name: 'Keep editing' }).click();
  await expect(name).toHaveValue('Draft project name');
  await back.click();
  await ask.getByRole('button', { name: 'Discard changes' }).click();
  await expect(settings.getByRole('tab', { name: 'Projects' })).toHaveAttribute('aria-selected', 'true');
  await project.click();
  await expect(name).toHaveValue(original);
  await name.fill('Another draft project name');
  await page.keyboard.press('Control+,');
  await expect(ask).toBeVisible();
  await ask.getByRole('button', { name: 'Discard changes' }).click();
  await expect(settings.getByRole('tab', { name: 'General' })).toHaveAttribute('aria-selected', 'true');
});

test('on a wide screen the settings are a tab: read beside another, they keep the draft and the place, and ask only as they close', async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, runtime);
  await openGeneral(page);
  const settings = page.locator('[data-desk-tab=settings]'), changes = page.locator('[data-desk-tab=changes], [data-desk-tab=change-history]');
  const scroll = page.locator('[data-settings-face-scroll]:visible'), attachment = page.locator('#limit-attachment_mib');
  const ask = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
  await page.getByRole('tab', { name: 'Model assignment', exact: true }).click();
  await page.locator('[data-model-change-history]').click();
  await expect(changes.getByRole('tab')).toHaveAttribute('aria-selected', 'true');
  await settings.getByRole('tab').click();
  await expect(page.getByRole('tab', { name: 'Model assignment', exact: true })).toHaveAttribute('aria-selected', 'true');

  await page.getByRole('tab', { name: 'General', exact: true }).click();
  await attachment.fill('60');
  await scroll.hover();
  await page.mouse.wheel(0, 180);
  await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await page.waitForTimeout(200);
  const place = await scroll.evaluate(element => element.scrollTop);
  await changes.getByRole('tab').click();
  await expect(ask).toHaveCount(0);
  await expect(attachment).toBeHidden();
  await settings.getByRole('tab').click();
  await expect(attachment).toHaveValue('60');
  expect(await scroll.evaluate(element => element.scrollTop)).toBe(place);

  await settings.getByRole('button').click();
  await ask.getByRole('button', { name: 'Keep editing' }).click();
  await expect(attachment).toHaveValue('60');
  await settings.getByRole('button').click();
  await ask.getByRole('button', { name: 'Discard changes' }).click();
  await expect(settings).toHaveCount(0);
  await expect(changes).toHaveCount(1);
});

test('the way back to the page the settings were opened from stays through another tab and a reload', async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, runtime);
  await openGeneral(page);
  const settings = page.locator('[data-desk-tab=settings]').getByRole('tab'), back = page.locator('[data-dialog-back]');
  const changes = page.locator('[data-desk-tab=changes], [data-desk-tab=change-history]').getByRole('tab');
  await page.getByRole('tab', { name: 'Model assignment', exact: true }).click();
  await page.locator('[data-model-change-history]').click();
  await settings.click();
  await page.getByRole('tab', { name: 'Projects', exact: true }).click();
  await page.locator('[data-projects-list] button').first().click();
  await expect(back).toBeVisible();
  await changes.click();
  await expect(settings).toHaveAttribute('aria-selected', 'false');
  await page.reload();
  await settings.click();
  await expect(page.locator('#project-name')).toBeVisible();
  await back.click();
  await expect(page.getByRole('tab', { name: 'Projects', exact: true })).toHaveAttribute('aria-selected', 'true');
  // The page gone back to has none behind it: Escape closes the tab.
  await expect(back).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-desk-tab=settings]')).toHaveCount(0);
});
