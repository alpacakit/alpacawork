/**
 * A question to you that the work going on asked stands above that work's card in History, from the first frame the
 * panel draws until History is read and after: the card does not start at the top and drop under the question when
 * its turn is drawn.
 */
import type { Page } from '@playwright/test';
import { expect } from './fixtures.ts';
import { runningRunsTest as test } from './fixture/running-runs.ts';

/** The question's and the card's tops in the panel, in the order they stand. */
const order = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-reader-content] li[data-working-row], [data-reader-content] li[data-report-key]')]
  .map(row => ({ card: row.hasAttribute('data-working-row'), top: Math.round(row.getBoundingClientRect().top) })));

for (const [name, size] of [['computer', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]] as const)
  test(`a question the work going on asked stands above its card, before History is read and after (${name})`, async ({ page, runtime, scene }) => {
    await page.setViewportSize(size);
    let release!: () => void;
    const held = new Promise<void>(done => { release = done; });
    await page.route(url => new URL(url).pathname.endsWith('/api/task/history'), async route => { await held; await route.continue(); });
    await page.goto(`${runtime.origin}/?agent=1&task=${scene.asked}`);
    const card = page.locator('[data-reader-content] li[data-working-row]');
    await expect(card).toHaveCount(1);
    const before = await order(page);
    expect(before.map(row => row.card)).toEqual([false, true]);
    release();
    await expect(page.locator('[data-reader-content] li[data-report-key]')).toHaveCount(2);
    const after = await order(page);
    expect(after.map(row => row.card)).toEqual([false, true, false]);
    // The question and the card stand where they stood (the panel itself may still be settling on a phone).
    expect(after[1]!.top - after[0]!.top).toBe(before[1]!.top - before[0]!.top);
  });
