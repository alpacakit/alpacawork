import { test, expect, open, writeCoordinator } from './fixtures.ts';
import { commandPost } from './command-post.ts';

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
  // A saved snippet opened again can be saved only while it is changed.
  await page.locator('[data-snippet]').filter({ hasText: 'Reply in three lines' }).click();
  await expect(page.locator('#snippet-text')).toHaveValue('Reply in three lines');
  await expect(page.locator('[data-snippet-save] [type=submit]')).toBeDisabled();
  await page.locator('#snippet-text').fill('Reply in four lines');
  await expect(page.locator('[data-snippet-save] [type=submit]')).toBeEnabled();
  await page.locator('#snippet-text').fill('Reply in three lines');
  await expect(page.locator('[data-snippet-save] [type=submit]')).toBeDisabled();
  await page.locator('[data-snippet-back]').click();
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

test('a snippet an AI added is marked new until a list shows it, and what was added in the last three days leads the most used', async ({ page, runtime }) => {
  const add = async (text: string, ai: boolean) => {
    const { revision } = await (await page.request.get(runtime.origin + '/api/commands/snippet/get')).json() as { revision: string };
    const saved = await commandPost(page.request, runtime.origin + '/api/commands/snippet/set', { data: { text, expectedRevision: revision },
      headers: ai ? { 'x-alpacawork-provider': 'claude', 'x-alpacawork-conversation': 'outside' } : {} });
    expect(saved.ok()).toBe(true);
  };
  await add('Mine, used once', false);
  await add('Mine, newer', false);
  await add('Added by an AI', true);
  const mark = page.locator('[data-snippets-new]'), rows = page.getByRole('listbox').getByRole('option');
  // An agent checking the screen sees nothing for the person.
  await open(page, runtime, '?agent=1');
  await writeCoordinator(page);
  await page.keyboard.type(';');
  await expect(rows.first().locator('[data-snippet-new]')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Backspace');
  // A new row counts as seen after a moment in sight; the clock moves that moment on.
  await page.clock.install();
  await open(page, runtime);
  await writeCoordinator(page);
  await expect(page.locator('[data-one-input]')).toHaveText('');
  await expect(mark).toBeVisible();
  await page.getByRole('button', { name: /new/i }).filter({ has: page.locator('[data-snippets-new]') }).click();
  await expect(rows).toHaveText(['Added by an AI New', 'Mine, newer', 'Mine, used once']);
  await expect(rows.first().locator('[data-snippet-new]')).toBeVisible();
  // A row in sight for a moment is seen; put in, the list closes and writes that, and the one put in is counted.
  await page.clock.runFor(1500);
  await rows.nth(2).click();
  await expect(mark).toHaveCount(0);
  await page.keyboard.type(' ;');
  // Seen and used, the three stay new for three days; then the one put in leads.
  await expect(rows).toHaveText(['Added by an AI', 'Mine, newer', 'Mine, used once']);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Backspace');
  await page.clock.fastForward(73 * 3_600_000);
  await page.keyboard.type(';');
  await expect(rows).toHaveText(['Mine, used once', 'Added by an AI', 'Mine, newer']);
  await expect(page.locator('[data-snippet-new]')).toHaveCount(0);
  // Seen in the list on the way to Settings, a new one stays new there, where it can be changed or removed.
  await page.keyboard.press('Escape');
  await add('Added later by an AI', true);
  await expect(mark).toBeVisible();
  await page.keyboard.type(' ;');
  await expect(rows.first()).toHaveText('Added later by an AI New');
  await page.clock.runFor(1500);
  await page.locator('[data-manage-snippets]').click();
  await expect(page.locator('[data-snippet]').filter({ hasText: 'Added later by an AI' }).locator('[data-snippet-new]')).toBeVisible();
});
