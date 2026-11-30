import { test, expect, open, writeCoordinator } from './fixtures.ts';

test.use({ isolated: true });

test('a snippet saved in Settings is called in the input by its key', async ({ page, runtime }) => {
  await open(page, runtime, '?agent=1');
  await writeCoordinator(page);
  const field = page.locator('[data-one-input]');
  await field.press('End');
  await page.keyboard.type(';');
  await page.locator('[data-manage-snippets]').click();
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.locator('#snippet-key').fill('review');
  await page.locator('#snippet-text').fill('Check it.\nThen merge.');
  await page.locator('[data-snippet-form] [type=submit]').click();
  await expect(page.locator('[data-snippet=review]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-settings-snippets]')).toHaveCount(0);

  await writeCoordinator(page);
  // Alone, the mark is punctuation: Enter does not put a snippet in.
  await field.press('End');
  await page.keyboard.type(';');
  await expect(page.getByRole('option', { name: /review/ })).toHaveAttribute('aria-selected', 'false');
  await page.keyboard.type('re');
  await expect(page.getByRole('option', { name: /review/ })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(field).toHaveText(/Check it\.\s*Then merge\./);
  await expect(field).not.toContainText(';');
});
