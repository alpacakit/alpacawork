import { test, expect, open, writeCoordinator } from './fixtures.ts';

test.use({ isolated: true });

test('a snippet saved in Settings is called in the input by its key, and one without a key by its text', async ({ page, runtime }) => {
  await open(page, runtime, '?agent=1');
  await writeCoordinator(page);
  const field = page.locator('[data-one-input]');
  await field.press('End');
  // With none saved, punctuation stays punctuation; called, the list shows one example, which Settings can save.
  await page.keyboard.type('終わり；');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await page.keyboard.type(' ;');
  await expect(page.locator('[data-snippet-example]')).toBeVisible();
  await page.locator('[data-manage-snippets]').click();
  await page.locator('[data-snippet=example]').click();
  await page.locator('#snippet-text').fill('Check it.\nThen merge.');
  // Enter in a one-line field saves, as in any form.
  await page.locator('#snippet-key').press('Enter');
  await expect(page.locator('[data-snippet]')).toHaveCount(1);
  await expect(page.locator('[data-snippet=example]')).toHaveCount(0);
  await page.locator('[data-add-snippet]').click();
  await page.locator('#snippet-text').fill('Reply in three lines');
  await page.locator('[data-snippet-save] [type=submit]').click();
  await expect(page.locator('[data-snippet]')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-settings-snippets]')).toHaveCount(0);

  await field.click();
  await page.keyboard.press('End');
  await page.keyboard.type('次に；');
  // Right after a word the mark is punctuation: it offers the snippets and chooses nothing.
  await expect(page.getByRole('listbox').getByRole('option')).toHaveCount(2);
  await expect(page.getByRole('listbox').locator('[aria-selected=true]')).toHaveCount(0);
  await page.keyboard.type('reply in');
  await expect(page.getByRole('listbox').locator('[aria-selected=true]')).toHaveText('Reply in three lines');
  await page.keyboard.press('Enter');
  await page.keyboard.type('。 ;)；rev');
  await expect(page.getByRole('listbox').locator('[aria-selected=true]')).toContainText('review');
  await page.keyboard.press('Enter');
  await expect(field).toHaveText(/Reply in three lines。 ;\)Check it\.\s*Then merge\./);

  // A placeholder is selected as the snippet goes in and typed over; past the last one, Tab goes to the snippet's end.
  await page.keyboard.type(' ;');
  await page.locator('[data-manage-snippets]').click();
  await page.locator('[data-add-snippet]').click();
  await page.locator('#snippet-text').fill('Compare {{A}} with {{B}} now');
  await page.locator('#snippet-key').fill('cmp');
  await page.locator('#snippet-key').press('Enter');
  await expect(page.locator('[data-snippet]')).toHaveCount(3);
  await page.keyboard.press('Escape');
  await field.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(';cmp');
  await expect(page.getByRole('listbox').locator('[aria-selected=true]')).toContainText('cmp');
  await page.keyboard.press('Tab');
  await page.keyboard.type('x');
  await page.keyboard.press('Tab');
  await page.keyboard.type('y');
  await page.keyboard.press('Tab');
  await page.keyboard.type('!');
  await expect(field).toHaveText('Compare x with y now!');
});
