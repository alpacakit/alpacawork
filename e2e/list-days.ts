import type { Page } from '@playwright/test';

/** Opens every folded day of the home list's Awaiting review, as a person does, so all of its rows are drawn. */
export async function openDays(page: Page) {
  const folded = page.locator('[data-list-day][aria-expanded="false"]').first();
  while (await folded.count()) await folded.click();
}
/** Folds every open day. */
export async function foldDays(page: Page) {
  const open = page.locator('[data-list-day][aria-expanded="true"]').first();
  while (await open.count()) await open.click();
}
