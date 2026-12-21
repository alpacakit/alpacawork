import type { Page } from '@playwright/test';
import { test, expect, open, openCoordinator, settleMotion, writeCoordinator } from './fixtures.ts';
import { configureCoordinator } from './coordinator-fixture.ts';

test.use({ isolated: true, viewport: { width: 1280, height: 800 } });
const panel = (page: Page) => page.locator('[data-coordinator-panel]');
const box = async (page: Page, selector: string) => (await page.locator(selector).first().boundingBox())!;

test('a wrapped input leaves the actions above it visible in the frame where it grows', async ({ page, runtime }) => {
  configureCoordinator(runtime.root);
  await open(page, runtime, '?agent=1&task=T2');
  await writeCoordinator(page);
  await settleMotion(page, undefined, true);
  await expect(page.locator('[data-coordinator-fold-row]')).toBeVisible();

  const sample = await page.locator('[data-coordinator-card]').evaluateHandle(card => {
    const row = document.querySelector('[data-coordinator-fold-row]')!;
    const height = card.getBoundingClientRect().height;
    return { gap: new Promise<number>(resolve => {
      const observer = new ResizeObserver(() => {
        if (card.getBoundingClientRect().height <= height) return;
        observer.disconnect();
        // Sample after this frame's resize observers and before the next animation frame.
        const channel = new MessageChannel();
        channel.port1.onmessage = () => {
          channel.port1.close();
          channel.port2.close();
          resolve(card.getBoundingClientRect().top - row.getBoundingClientRect().bottom);
        };
        channel.port2.postMessage(null);
      });
      observer.observe(card);
    }) };
  });
  await page.keyboard.insertText('One more line expands the input. '.repeat(6));
  expect(await sample.evaluate(({ gap }) => gap)).toBeGreaterThanOrEqual(0);
  await sample.dispose();
});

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
    // Once taken, a move changes nothing in the sheet but its own style (the height the hand holds it at).
    const writes = await panel(page).evaluateHandle(sheet => {
      const seen: string[] = [];
      new MutationObserver(records => { for (const record of records) if (record.target !== sheet || record.attributeName !== 'style') seen.push(`${record.type} ${record.attributeName ?? ''} ${(record.target as Element).outerHTML?.slice(0, 80) ?? record.target.nodeName}`); })
        .observe(sheet, { subtree: true, attributes: true, childList: true, characterData: true });
      return seen;
    });
    for (let by = 40; by <= 100; by += 20) await press('touchMove', y + by);
    // Held: it is drawn shorter, and the room behind it is still the one it rested at.
    await expect.poll(async () => Math.round(tall - (await panel(page).boundingBox())!.height)).toBe(100);
    expect(await dock(page)).toBe(rested);
    expect(await page.locator('[data-inbox-list-scroll]').evaluate(el => getComputedStyle(el).clipPath)).toBe('none');
    expect(await writes.evaluate(seen => seen)).toEqual([]);
    // Let go where it is held (still, so no flick): it rests at that height, and the room follows it once.
    await page.waitForTimeout(200);
    await press('touchEnd', y + 100);
    await settleMotion(page, undefined, true);
    await expect.poll(async () => Math.abs(await dock(page) - await covered(page))).toBeLessThanOrEqual(1);
    expect(Math.round(rested - await dock(page))).toBe(100);
    // The room changes under the page alone: the conversation does not carry it, so it is not restyled each time.
    expect(await panel(page).locator('[data-card-scroll]').evaluate(el => getComputedStyle(el).getPropertyValue('--coordinator-dock'))).toBe('0px');
  });
  // On a phone the foot stays under the finger, so held there the sheet grows twice the finger's way (the grip at
  // the top carries its edge, once); held, the sizing area takes the pressed step, and gives it back when let go.
  test('from the foot the sheet sizes twice the finger\'s way, and its area shows it is held (phone)', async ({ page, runtime }) => {
    configureCoordinator(runtime.root);
    await open(page, runtime, '?agent=1');
    await openCoordinator(page); await settleMotion(page, undefined, true);
    const tall = (await panel(page).boundingBox())!.height, area = page.locator('[data-coordinator-size-area]');
    const at = (await area.boundingBox())!, x = at.x + at.width / 2, y = at.y + at.height / 2;
    const rest = await area.evaluate(element => getComputedStyle(element).backgroundColor);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let by = 10; by <= 50; by += 10) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - by }] });
    await expect.poll(async () => Math.round((await panel(page).boundingBox())!.height - tall)).toBe(100);
    expect(await area.evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe(rest);
    await page.waitForTimeout(200);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(() => area.evaluate(element => getComputedStyle(element).backgroundColor)).toBe(rest);
  });
  // On a phone a press on the foot's sizing area that does not move says how it is sized, and sizes nothing; a tap on
  // the grip at the top says nothing.
  test('a tap on the sizing area says how, over where it was tapped, and sizes nothing; the top grip stays quiet (phone)', async ({ page, runtime }) => {
    configureCoordinator(runtime.root);
    await open(page, runtime, '?agent=1');
    await openCoordinator(page); await settleMotion(page, undefined, true);
    const tall = (await panel(page).boundingBox())!.height;
    const hint = page.locator('[data-sheet-hint]');
    const grip = await box(page, '[data-coordinator-panel] [data-sheet-grip]');
    await page.touchscreen.tap(grip.x + grip.width / 2, grip.y + grip.height / 2);
    // The tip would show within a frame or two and leave on its own after seconds, so it is counted at once, not waited out.
    await page.waitForTimeout(300);
    expect(await hint.count()).toBe(0);
    const area = await box(page, '[data-coordinator-size-area]');
    await page.touchscreen.tap(area.x + area.width / 2, area.y + area.height / 2);
    await expect(hint).toHaveText('Drag to resize\nSwipe up for full screen, down to close');
    // Just over where it was tapped, not over the sheet as it would be drawn while the hand still held it.
    const over = area.y + area.height / 2 - (await hint.boundingBox())!.y - (await hint.boundingBox())!.height;
    expect(over).toBeGreaterThanOrEqual(0);
    expect(over).toBeLessThanOrEqual(40);
    expect((await panel(page).boundingBox())!.height).toBe(tall);
  });
  // Opened from its line, the conversation rises and the line becomes the input reshaped, as when only the input is opened.
  test('opened from its line, the line reshapes into the input (phone)', async ({ page, runtime }) => {
    configureCoordinator(runtime.root);
    await open(page, runtime, '?agent=1');
    const reshaped = await page.evaluateHandle(() => {
      const seen = { reshaped: false };
      new MutationObserver(records => { for (const record of records) if ((record.target as Element).matches('[data-composer-frame][data-reshaping]')) seen.reshaped = true; })
        .observe(document.body, { subtree: true, attributeFilter: ['data-reshaping'] });
      return seen;
    });
    await openCoordinator(page);
    await expect.poll(() => reshaped.evaluate(seen => seen.reshaped)).toBe(true);
  });
});
