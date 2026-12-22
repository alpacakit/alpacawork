import { test, expect, open, settleMotion } from './fixtures.ts';

test.use({ isolated: true });

test('the project menu switches the notification status away, pauses, and resumes', async ({ page, runtime }) => {
  await page.clock.setFixedTime(new Date());
  await open(page, runtime);
  const trigger = page.locator('[data-project-trigger]');
  const row = page.locator('[data-bar-menu-presence]');
  const status = page.getByRole('dialog', { name: 'Notification status' });
  /** Opens the project menu, checks what its row says, and goes on to the status it opens. */
  const openStatus = async (says: RegExp) => {
    await trigger.click();
    await expect(row).toContainText(says);
    await row.click();
    await expect(status).toBeVisible();
  };
  await openStatus(/Present/);
  await expect(status.getByRole('menuitemradio', { name: /^Present/ })).toHaveAttribute('aria-checked', 'true');
  await status.getByRole('menuitemradio', { name: /^Away/ }).click();
  await expect(status).toHaveCount(0);
  await openStatus(/Away/);
  await status.getByRole('menuitem', { name: 'Pause for 1 hour' }).click();
  await expect(status).toHaveCount(0);
  await openStatus(/until \d{1,2}:\d\d (today|tomorrow)/);
  await expect(status).toContainText(/Notifications paused until \d{1,2}:\d\d/);
  await expect(status.getByRole('menuitemradio', { name: /^Present/ })).toHaveCount(0);
  await status.getByRole('menuitem', { name: 'Resume' }).click();
  await expect(status).toHaveCount(0);
  await trigger.click();
  await expect(row).toContainText('Away');
});

test('opening Roles from the project menu keeps its card open and returns keyboard focus to the name', async ({ page, runtime }) => {
  await open(page, runtime);
  const trigger = page.locator('[data-project-trigger]');
  await trigger.click();
  await page.locator('[data-bar-menu-how-it-works]').press('Enter');
  const card = page.locator('[data-how-it-works-card]');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await settleMotion(page);
  await expect(card.getByRole('button')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await expect(trigger).toBeFocused();
});
