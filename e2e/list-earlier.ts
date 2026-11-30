import type { Page } from '@playwright/test';

const press = async (page: Page, open: boolean) => {
  const folds = page.locator(`[data-list-earlier][aria-expanded="${!open}"]`);
  while (await folds.count()) await folds.first().click();
};
/** Opens the home list's rows from before yesterday, as a person does, so all of them are drawn. */
export const openEarlier = (page: Page) => press(page, true);
/** Folds them. */
export const foldEarlier = (page: Page) => press(page, false);
