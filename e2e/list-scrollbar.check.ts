import { expect, open, readOnlyTest } from './fixtures.ts';
import { seedListScroll } from './fixture/list-scroll.ts';
import { openFolds } from './list-folds.ts';

const test = readOnlyTest(seedListScroll);
test.use({
  channel: 'chromium',
  launchOptions: { args: ['--enable-features=OverlayScrollbar'], ignoreDefaultArgs: ['--hide-scrollbars'] },
});

test('scrolling leaves the task list’s right edge readable and clickable', async ({ page, runtime }) => {
  for (const width of [1440, 390]) {
    await test.step(`${width}px`, async () => {
      await page.setViewportSize({ width, height: 900 });
      await open(page, runtime, '?agent=1');
      await openFolds(page);

      const list = page.locator('[data-inbox-task-list] [data-inbox-list-scroll]');
      const row = list.locator('li[data-row="T2063"] [data-row-label]');
      await expect(row).toBeVisible();
      await list.hover({ position: { x: 80, y: 250 } });
      await page.mouse.wheel(0, 120);
      await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(0);

      const clearance = await row.evaluate(el => {
        const scroller = el.closest<HTMLElement>('[data-inbox-list-scroll]')!;
        return scroller.getBoundingClientRect().right - el.getBoundingClientRect().right;
      });
      // The overlay thumb has its own space beyond the row's full-width hit target.
      expect(clearance).toBeGreaterThanOrEqual(8);
      const box = (await row.boundingBox())!;
      if (width === 390) expect(width - (box.x + box.width)).toBeCloseTo(box.x, 0);
      await row.click({ position: { x: box.width - 2, y: box.height / 2 } });
      await expect(page).toHaveURL(/[?&]task=T2063(?:&|$)/);
    });
  }

  await test.step('the desktop day line stays on the list’s trailing text line', async () => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, runtime, '?agent=1');
    const dayLine = (await page.locator('[data-inbox-day-line]:not([data-day-fold])').first().boundingBox())!;
    const textEnd = await page.locator('[data-inbox-task-list="inbox"] [data-inbox-section="review"] [data-row-label]').first()
      .evaluate(el => el.getBoundingClientRect().right - parseFloat(getComputedStyle(el).paddingInlineEnd));
    expect(dayLine.x + dayLine.width).toBeCloseTo(textEnd, 0);
    await page.locator('[data-inbox-mode-bar] [data-seg="other"]').click();
    const otherSection = (await page.locator('[data-inbox-other-sections] [data-section]').first().boundingBox())!;
    const otherRow = (await page.locator('[data-inbox-task-list="other"] [data-row-label]').first().boundingBox())!;
    expect(Math.abs((otherSection.x + otherSection.width) - (otherRow.x + otherRow.width))).toBeLessThanOrEqual(1);
  });
});
