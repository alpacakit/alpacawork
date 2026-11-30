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
  // Enter in a one-line field saves, as in any form.
  await page.locator('#snippet-key').press('Enter');
  await expect(page.locator('[data-snippet=review]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-settings-snippets]')).toHaveCount(0);

  await field.click();
  await page.keyboard.type('終わり；');
  // Right after a word the mark is punctuation: it offers the snippet and chooses nothing.
  await expect(page.getByRole('option', { name: /review/ })).toHaveAttribute('aria-selected', 'false');
  await page.keyboard.type('re');
  await expect(page.getByRole('option', { name: /review/ })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(field).toHaveText(/終わりCheck it\.\s*Then merge\./);
});
