import type { Page } from '@playwright/test';
import { test, expect, open, openCoordinator, settleMotion, writeCoordinator } from './fixtures.ts';
import { configureCoordinator } from './coordinator-fixture.ts';

test.use({ isolated: true, viewport: { width: 1280, height: 800 } });
const panel = (page: Page) => page.locator('[data-coordinator-panel]');
const box = async (page: Page, selector: string) => (await page.locator(selector).first().boundingBox())!;

// The phone keeps room for the sheet's resting height throughout a drag and updates it on release.
const dock = (page: Page) => page.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--coordinator-dock')));
const covered = (page: Page) => panel(page).evaluate(el => Math.round(innerHeight - el.getBoundingClientRect().top));
test.describe('a phone sheet', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('opened over the list, the conversation leaves the list as it is laid out: it is drawn as far down, and no row or last line moves (phone)', async ({ page, runtime }) => {
    configureCoordinator(runtime.root);
    await open(page, runtime, '?agent=1');
    await expect(page.locator('[data-inbox-mode-bar]')).toBeVisible();
    // The input is up in both states compared: the list keeps room for the input, and none for the conversation over it.
    await writeCoordinator(page); await settleMotion(page, undefined, true);
    const laidOut = () => page.locator('[data-inbox-list-scroll]').evaluate(list => {
      const top = (selector: string) => Math.round(list.querySelector(selector)!.getBoundingClientRect().top);
      const rows = list.querySelectorAll('[data-inbox-section="review"] [data-row]');
      const lastRow = rows[rows.length - 1] ?? list.querySelector('[data-inbox-mode-bar]')!;
      return { clipPath: getComputedStyle(list).clipPath, drawnTo: Math.round(list.getBoundingClientRect().bottom), scrolled: list.scrollTop,
        waiting: top('[data-inbox-mode-bar]'), last: Math.round(lastRow.getBoundingClientRect().top) };
    });
    const before = await laidOut();
    expect(before.clipPath).toBe('none');
    await openCoordinator(page); await settleMotion(page, undefined, true);
    expect(await laidOut()).toEqual(before);
  });
  test("held by the hand, the conversation's height moves no room behind it; let go, the room is the height it rests at (phone)", async ({ page, runtime }) => {
    configureCoordinator(runtime.root);
    await open(page, runtime, '?agent=1');
    // Opening it starts the background warm-up, whose "Starting the coordinator" pulse lasts as long as that runs: what
    // is measured here is the frame's own finite motion, so the wait is for that (finiteOnly), the pulse ambient.
    await openCoordinator(page); await settleMotion(page, undefined, true);
    const rested = await dock(page), tall = (await panel(page).boundingBox())!.height;
    expect(Math.abs(rested - await covered(page))).toBeLessThanOrEqual(1);
    const at = await box(page, '[data-coordinator-panel] [data-sheet-grip]');
    const x = at.x + at.width / 2, y = at.y + at.height / 2;
    const cdp = await page.context().newCDPSession(page);
    const press = (type: 'touchStart' | 'touchMove' | 'touchEnd', to: number) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: to }] });
    await press('touchStart', y);
    await press('touchMove', y + 20);
    await expect.poll(async () => Math.round(tall - (await panel(page).boundingBox())!.height)).toBe(20);
    for (let by = 40; by <= 100; by += 20) await press('touchMove', y + by);
    // Held: it is drawn shorter, and the room behind it is still the one it rested at.
    await expect.poll(async () => Math.round(tall - (await panel(page).boundingBox())!.height)).toBe(100);
    expect(await dock(page)).toBe(rested);
    expect(await page.locator('[data-inbox-list-scroll]').evaluate(el => getComputedStyle(el).clipPath)).toBe('none');
    // Let go where it is held (still, so no flick): it rests at that height, and the room follows it once.
    await page.waitForTimeout(200);
    await press('touchEnd', y + 100);
    await settleMotion(page, undefined, true);
    await expect.poll(async () => Math.abs(await dock(page) - await covered(page))).toBeLessThanOrEqual(1);
    expect(Math.round(rested - await dock(page))).toBe(100);
  });
  // On a phone the foot stays under the finger, so held there the sheet grows twice the finger's way (the grip at
  // the top carries its edge, once).
  test('from the foot the sheet sizes twice the finger\'s way (phone)', async ({ page, runtime }) => {
    configureCoordinator(runtime.root);
    await open(page, runtime, '?agent=1');
    await openCoordinator(page); await settleMotion(page, undefined, true);
    const tall = (await panel(page).boundingBox())!.height, area = page.locator('[data-coordinator-size-area]');
    const at = (await area.boundingBox())!, x = at.x + at.width / 2, y = at.y + at.height / 2;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let by = 10; by <= 50; by += 10) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - by }] });
    await expect.poll(async () => Math.round((await panel(page).boundingBox())!.height - tall)).toBe(100);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  });
});
