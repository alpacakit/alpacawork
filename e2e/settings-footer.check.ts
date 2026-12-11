import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect, open } from './fixtures.ts';
import { settingsEntry } from './perf/bar-entries.ts';

// Saves and refusals go through config/set, so each case has a server of its own.
test.use({ isolated: true });

test('desktop reload asks before discarding edits', async ({ page, runtime }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'alpacaworkDesktop', { value: { openConnectionSettings: async () => {} } });
  });
  await open(page, runtime);
  await openAdvancedOptions(page);
  const attachment = page.locator('#limit-attachment_mib');
  const before = await attachment.inputValue();
  const edited = before === '60' ? '61' : '60';
  await attachment.fill(edited);
  await expect(foot(page).getByRole('button', { name: 'Save', exact: true })).toBeEnabled();

  const requestReload = () => page.evaluate(() => {
    setTimeout(() => window.dispatchEvent(new Event('alpacawork:reload', { cancelable: true })), 0);
  });
  const first = page.waitForEvent('dialog');
  await requestReload();
  const canceled = await first;
  expect(canceled.type()).toBe('confirm');
  await canceled.dismiss();
  await expect(attachment).toHaveValue(edited);

  const second = page.waitForEvent('dialog');
  await requestReload();
  const navigation = page.waitForEvent('framenavigated');
  await (await second).accept();
  await navigation;
  await openAdvancedOptions(page);
  await expect(attachment).toHaveValue(before);
});

async function openAdvancedOptions(page: Page) {
  await (await settingsEntry(page)).click();
  await page.getByRole('tab', { name: 'General', exact: true }).click();
  await page.locator('#server-advanced > summary').click();
  await expect(page.locator('#limit-attachment_mib')).toBeVisible();
}

/** The save row of the tab shown (here General's Advanced options): what is saved, and its two buttons. */
const foot = (page: Page) => page.locator('[data-settings-foot]:visible');

test("the settings' foot says what is saved, and its buttons do what they say: discard, save, and a refused save", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, runtime);
  await openAdvancedOptions(page);
  const status = foot(page).getByRole('status');
  const discard = foot(page).getByRole('button', { name: 'Discard changes' }), save = foot(page).getByRole('button', { name: 'Save', exact: true });
  // On a PC the save row stays in view while the fields above it are read.
  await page.locator('#server-advanced').evaluate(element => element.scrollIntoView({ block: 'start' }));
  await expect(status).toBeInViewport();
  await expect(save).toBeInViewport();
  await expect(status).toHaveText('Saved');
  await expect(discard).toBeDisabled();
  await expect(save).toBeDisabled();
  await page.locator('[data-slot="dialog-body"]').evaluate(element => element.scrollTo({ top: element.scrollHeight }));
  // Only the body scrolls: at the end of a long tab the head's close button and the tabs are still in reach.
  expect(await page.locator('[data-slot="dialog-body"]').evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true })).toBeInViewport();
  await expect(page.getByRole('tab', { name: 'Notifications', exact: true })).toBeInViewport();

  const attachment = page.locator('#limit-attachment_mib');
  const before = await attachment.inputValue();
  await attachment.fill('60');
  await expect(status).toHaveText('Unsaved changes (General → Advanced options)');
  await expect(discard).toBeEnabled();
  await page.locator('[data-slot="dialog-body"]').evaluate(element => element.scrollTo({ top: element.scrollHeight }));
  await discard.click();
  await expect(page.locator('[data-toast]')).toHaveCount(0);
  await expect(attachment).toHaveValue(before);
  await expect(status).toHaveText('Saved');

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
  await expect(page.locator('#server-advanced > summary')).toBeInViewport();
  await expect(limit).toHaveValue('60');
  await expect(status).toHaveText('Unsaved changes (General → Advanced options)');
  await page.locator('[data-slot="dialog-body"]').evaluate(element => element.scrollTo({ top: element.scrollHeight }));
  await refusal.click();
  await expect(limit).toHaveValue(limitBefore);
  await expect(refusal).toHaveCount(0);
  await expect(status).toHaveText('Saved');
  await expect(discard).toBeDisabled();

  // A save that goes through leaves nothing unsaved.
  await limit.fill('60');
  await save.click();
  await expect(status).toHaveText('Saved');
  await expect(save).toBeDisabled();
  // The save row is still in reach even at the top of General on a phone.
  await page.setViewportSize({ width: 390, height: 800 });
  await page.locator('[data-slot="dialog-body"]').evaluate(element => element.scrollTo({ top: 0 }));
  await expect(save).toBeInViewport();
  // Up/Down moves focus in the desktop sidebar. Enter selects the focused tab.
  await page.setViewportSize({ width: 1280, height: 720 });
  const generalTab = page.getByRole('tab', { name: 'General' });
  const projectsTab = page.getByRole('tab', { name: 'Projects' });
  await expect(generalTab).toHaveAttribute('data-orientation', 'vertical');
  await generalTab.focus();
  await page.keyboard.press('ArrowUp');
  await expect(projectsTab).toBeFocused();
  await expect(generalTab).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(projectsTab).toHaveAttribute('aria-selected', 'true');
});

test('departing from a dirty settings editor confirms and only an explicit discard loses the draft', async ({ page, runtime }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await open(page, runtime);
  await openAdvancedOptions(page);
  // Back to another entry in this document asks before closing settings on a phone.
  await page.evaluate(() => history.pushState(history.state, ''));
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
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
  await page.goBack();
  await expect(ask).toBeVisible();
  await ask.getByRole('button', { name: 'Discard changes' }).click();
  await expect(settings).toHaveCount(0);

  await openAdvancedOptions(page);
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
  await expect(settings.getByRole('tab', { name: 'Projects' })).toHaveAttribute('aria-selected', 'true');
});
