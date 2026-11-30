import type { Page } from '@playwright/test';

const press = async (page: Page, open: boolean) => {
  const folds = page.locator(`[data-list-fold][aria-expanded="${!open}"]`);
  while (await folds.count()) await folds.first().click();
};
/** Opens the home list's day folds, as a person does, so all of their rows are drawn. */
export const openFolds = (page: Page) => press(page, true);
/** Closes them. */
export const closeFolds = (page: Page) => press(page, false);
