import { test, expect, open, keepShot, settleMotion } from './fixtures.ts';
import type { Page } from '@playwright/test';

// The task tree standing in the inbox screen's right column beside the reader. The sample's T1142 is a grandchild of T11,
// the work right under project P1 (T11 → T114 → T1142); the family of T11 holds 13 tasks.
const reader = (page: Page) => page.locator('aside[data-reader-mode]:visible');
const widget = (page: Page) => page.locator('[data-inbox-widget="family"]');
const panel = (page: Page) => widget(page).locator('[data-family-panel]');
const row = (page: Page, id: string) => panel(page).locator(`[data-family-row="${id}"]`);
const shown = async (page: Page, id: string) => {
  await expect(reader(page).locator('[data-reader-task-id]')).toHaveText(id);
  await expect.poll(() => new URL(page.url()).searchParams.get('task')).toBe(id);
  // The reader's live run marker keeps pulsing through navigation.
  await settleMotion(page, undefined, true);
};

/** The right column's tree stands beside the reader and never overlaps its reading column. */
const clear = (page: Page) => page.evaluate(() => {
  const tree = document.querySelector('[data-inbox-widget="family"]')!.getBoundingClientRect();
  const reader = document.querySelector('aside[data-reader-mode]:not([hidden])')!.getBoundingClientRect();
  const column = document.querySelector('aside[data-reader-mode] [data-reading-column]')!.getBoundingClientRect();
  return tree.left >= reader.right || tree.left >= column.right;
});

test.describe('pc', () => {
  test.use({ viewport: { width: 1440, height: 1000 }, isMobile: false, hasTouch: false });

  test('keeps the right panel open when the mouse moves from its header into Overview', async ({ page, runtime }) => {
    await open(page, runtime, '?task=T1142');
    const column = page.locator('[data-desk-right]');
    const surface = column.locator('[data-inbox-right-panel]');
    const panelPin = surface.locator('[data-inbox-right-pin]');
    await panelPin.click();
    await page.mouse.move(720, 80);
    const strip = (await column.locator('[data-inbox-right-strip]').boundingBox())!;
    await page.mouse.move(strip.x + strip.width / 2, strip.y + 24, { steps: 8 });
    await expect(widget(page)).toBeVisible();
    await settleMotion(page, surface, true);
    // The temporary panel and its strip share one pin: the strip keeps it while the panel peeks.
    await expect(column.locator('[data-inbox-right-pin]')).toHaveCount(1);
    await expect(panelPin).toHaveCount(0);
    const header = (await surface.locator('[data-desk-tab-actions]').boundingBox())!;
    const content = (await surface.locator('[data-widget-right]').boundingBox())!;
    const x = header.x + header.width / 2;
    await page.mouse.move(x, header.y + header.height / 2, { steps: 8 });
    await page.mouse.move(x - 12, content.y + 12, { steps: 8 });
    // Observe the result after an erroneous leave would have closed the panel.
    await page.waitForTimeout(350);
    await expect(column).toHaveAttribute('data-inbox-right', 'peek', { timeout: 500 });
    // The strip's pin fixes the panel; the pinned panel's pin releases it back to the strip.
    const stripPin = column.locator('[data-inbox-right-strip] [data-inbox-right-pin]');
    await stripPin.click();
    await expect(column).toHaveAttribute('data-inbox-right', 'pinned');
    await expect(panelPin).toHaveAttribute('aria-pressed', 'true');
    await panelPin.click();
    await expect(column).toHaveAttribute('data-inbox-right', 'closed');
    await expect(column.locator('[data-inbox-right-pin]')).toHaveCount(1);
    await expect(stripPin).toHaveAttribute('aria-pressed', 'false');
  });

  test('keeps the Overview and its neighboring controls reachable while it closes', async ({ page, runtime }) => {
    await open(page, runtime, '?task=T1142');
    const column = page.locator('[data-desk-right]');
    const surface = column.locator('[data-inbox-right-panel]');
    const strip = column.locator('[data-inbox-right-strip]');
    const family = surface.locator('[data-inbox-widget="family"]');
    await surface.locator('[data-inbox-right-pin]').click();
    await page.mouse.move(720, 80);
    await strip.hover();
    await expect(family).toBeVisible();
    await settleMotion(page, surface, true);

    const overview = await surface.locator('[data-widget-right]').elementHandle();
    const box = (await surface.boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + 80];
    // Hold the exit partway through so even a slow worker acts while it is visible.
    const holdExit = () => surface.evaluate(el => {
      const closing = new MutationObserver(() => {
        if (el.dataset.state !== 'closed') return;
        closing.disconnect();
        for (const motion of el.getAnimations()) {
          motion.pause();
          motion.currentTime = Number(motion.effect?.getComputedTiming().endTime ?? 0) / 2;
        }
      });
      closing.observe(el, { attributes: true, attributeFilter: ['data-state'] });
    });
    const leave = async () => {
      await holdExit();
      await page.mouse.move(box.x - 20, y);
      await expect(column).toHaveAttribute('data-inbox-right', 'closed');
    };
    await page.mouse.move(x, y);
    await leave();
    expect(await family.isVisible()).toBe(true);

    await page.mouse.move(x, y);
    await expect(column).toHaveAttribute('data-inbox-right', 'peek');
    await expect(family).toBeVisible();
    expect(await overview.evaluate(el => !!el.closest('[data-inbox-right-panel]'))).toBe(true);

    const treeButton = strip.getByRole('button', { name: /^Task tree/ });
    const tree = (await treeButton.boundingBox())!;
    await settleMotion(page, surface, true);
    await leave();
    await page.mouse.click(tree.x + 2, tree.y + tree.height / 2);
    await expect(treeButton).toBeFocused();
    await expect(column).toHaveAttribute('data-inbox-right', 'peek');

    const overviewButton = strip.getByRole('button', { name: 'Overview', exact: true });
    await page.keyboard.press('Escape');
    await expect(column).toHaveAttribute('data-inbox-right', 'closed');
    await overviewButton.press('Enter');
    await expect(column).toHaveAttribute('data-inbox-right', 'peek');
    await settleMotion(page, surface, true);
    await holdExit();
    await page.keyboard.press('Escape');
    await expect(column).toHaveAttribute('data-inbox-right', 'closed');
    await page.mouse.click(x, y);
    await expect(column).toHaveAttribute('data-inbox-right', 'closed');
    expect(await page.evaluate(({ x, y }) =>
      document.elementFromPoint(x, y)?.closest('[data-inbox-right-panel]') === null, { x, y })).toBe(true);
  });

  test('shows the family from a grandchild, picks task after task with the tree staying visible, and Back returns', async ({ page, runtime }) => {
    await open(page, runtime, '?task=T1142');
    await shown(page, 'T1142');
    await expect(widget(page)).toHaveAccessibleName(/\S/);
    await expect(panel(page)).toBeVisible();
    // Beside the reader, never over what it shows.
    expect(await clear(page)).toBe(true);

    // Read a little down first, so Back has a position to bring back.
    const content = reader(page).locator('[data-reader-content]');
    await content.evaluate((el) => { el.scrollTop = 24; });
    const reading = await content.evaluate((el) => el.scrollTop);
    if (await content.evaluate((el) => el.scrollHeight > el.clientHeight)) expect(reading).toBeGreaterThan(0);

    // The family from the root; the task being read marked and in view; rows carry no counts.
    await expect(row(page, 'T11')).toBeVisible();
    const here = row(page, 'T1142');
    await expect(here).toHaveAttribute('data-family-here', 'true');
    await expect(here.locator('[data-family-go]')).toHaveAttribute('aria-current', 'page');
    await expect(here).toBeInViewport();
    // No counts beside the rows: a fold mark is only the mark.
    expect(await panel(page).locator('[data-family-fold]').evaluateAll((folds) => folds.map((f) => (f.textContent ?? '').trim()).filter(Boolean))).toEqual([]);
    // Rows tall enough to press comfortably on a computer.
    const heights = await panel(page).locator('[data-family-go]').evaluateAll((all) => all.map((el) => el.getBoundingClientRect().height));
    for (const h of heights) expect(h).toBeGreaterThanOrEqual(30);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await keepShot(page, 'family-panel-pc-1-open');

    // Trace another branch, then pick task after task there: the reader follows each, the tree stays visible,
    // its selection moves, and the branches seen stay open.
    await row(page, 'T111').locator('[data-family-fold]').click();
    await expect(row(page, 'T1111')).toBeVisible();
    await keepShot(page, 'family-panel-pc-2-trace');
    await row(page, 'T1111').locator('[data-family-go]').click();
    await shown(page, 'T1111');
    await expect(panel(page)).toBeVisible();
    await expect(row(page, 'T1111')).toHaveAttribute('data-family-here', 'true');
    await expect(row(page, 'T1142')).toBeVisible();
    await keepShot(page, 'family-panel-pc-3-picked');
    await row(page, 'T1112').locator('[data-family-go]').click();
    await shown(page, 'T1112');
    await expect(row(page, 'T1112')).toHaveAttribute('data-family-here', 'true');
    await expect(row(page, 'T1112')).toBeInViewport();
    await keepShot(page, 'family-panel-pc-4-picked-again');

    // The reader's Back, twice: the tree stays visible and its selection follows the reader back to the grandchild.
    await page.locator('[data-history-back]').click();
    await shown(page, 'T1111');
    await expect(row(page, 'T1111')).toHaveAttribute('data-family-here', 'true');
    await page.locator('[data-history-back]').click();
    await shown(page, 'T1142');
    await expect(row(page, 'T1142')).toHaveAttribute('data-family-here', 'true');
    await expect.poll(() => content.evaluate((el) => el.scrollTop)).toBe(reading);
    await keepShot(page, 'family-panel-pc-5-back');
  });
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('the folded tree unfolds from any point of its card, and unfolded its heading leaves the first row whole', async ({ page, runtime }) => {
    await open(page, runtime, '?task=T1142');
    await shown(page, 'T1142');
    await reader(page).locator('[data-phone-switch]').tap();
    const tree = page.locator('[data-phone-details] [data-inbox-widget="family"]');
    const head = tree.locator('[data-widget-fold-head]');
    await expect(head).toHaveAttribute('aria-expanded', 'false');
    await tree.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await settleMotion(page);
    // Folded, the card's very edges are the heading's: a finger there unfolds it as anywhere else on it.
    const edges = await tree.evaluate((section) => {
      const box = section.getBoundingClientRect(), x = box.left + box.width / 2, button = section.querySelector('[data-widget-fold-head]')!;
      return [box.top + 1, box.bottom - 1].map((y) => button.contains(document.elementFromPoint(x, y)));
    });
    expect(edges).toEqual([true, true]);
    await head.tap();
    await expect(head).toHaveAttribute('aria-expanded', 'true');
    await settleMotion(page);
    // Unfolded, the heading answers only over its own box: the first row's top is that row's.
    const firstRowTop = await tree.evaluate((section) => {
      const go = section.querySelector('[data-family-go]')!, box = go.getBoundingClientRect();
      return go.contains(document.elementFromPoint(box.left + box.width / 2, box.top + 1));
    });
    expect(firstRowTop).toBe(true);
  });
});
