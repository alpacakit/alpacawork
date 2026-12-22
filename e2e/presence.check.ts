import { test, expect, open, settleMotion } from './fixtures.ts';

test.use({ isolated: true });

test('status button and menu switch away, pause, and resume', async ({ page, runtime }) => {
  await page.clock.setFixedTime(new Date());
  await open(page, runtime);
  const trigger = page.locator('[data-inbox-settings]');
  await expect(trigger).toHaveAttribute('aria-label', /away/);
  await page.locator('[data-inbox-rail]').hover();
  await trigger.click();
  await expect(page.getByRole('dialog', { name: 'Notification status' })).toBeVisible();
  await expect(trigger).toHaveAttribute('aria-label', /present/);
  await expect(page.getByRole('button', { name: /^Present/ })).toHaveRole('button');
  await expect(page.getByRole('button', { name: /^Away/ })).toHaveRole('button');
  await expect(page.getByRole('button', { name: /^Present/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(trigger.locator('[data-inbox-presence-dot]')).toHaveAttribute('data-inbox-presence-dot', 'present');
  await page.getByRole('button', { name: /^Away/ }).click();
  await expect(trigger).toHaveAttribute('aria-label', /away/);
  await expect(trigger.locator('[data-inbox-presence-dot]')).toHaveAttribute('data-inbox-presence-dot', 'away');
  await trigger.click();
  await page.getByRole('button', { name: /^Pause for 1 hour/ }).click();
  await expect(trigger).toHaveAttribute('aria-label', /Notifications paused until \d{1,2}:\d\d/);
  await expect(trigger.locator('[data-inbox-presence-dot]')).toHaveAttribute('data-inbox-presence-dot', 'muted');
  // The bar shows the mark alone; when it resumes is read inside.
  await expect(trigger).toHaveText('');
  await trigger.click();
  const status = page.getByRole('dialog', { name: 'Notification status' });
  await expect(status).toContainText(/Notifications paused until \d{1,2}:\d\d/);
  await expect(status.getByText(/^until \d{1,2}:\d\d (today|tomorrow)$/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Resume/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Present/ })).toHaveCount(0);
  await page.getByRole('button', { name: /^Resume/ }).click();
  await expect(trigger).toHaveAttribute('aria-label', /away/);
});

test('opening Roles from the rail keeps its card open and returns keyboard focus to the gear', async ({ page, runtime }) => {
  await open(page, runtime);
  await page.locator('[data-inbox-rail]').hover();
  const gear = page.locator('[data-inbox-settings]');
  await gear.click();
  await page.getByRole('button', { name: 'Roles', exact: true }).press('Enter');
  const card = page.locator('[data-how-it-works-card]');
  await expect(page.locator('[data-inbox-popover]')).toHaveCount(0);
  await settleMotion(page);
  await expect(card.getByRole('button')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await expect(gear).toBeFocused();
});
