import { test, expect, open, restyledBy, settleMotion, pinOverview } from './fixtures.ts';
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
    const column = page.locator('[data-inbox-right]');
    const surface = column.locator('[data-inbox-right-panel]');
    const panelPin = surface.locator('[data-inbox-right-pin]');
    const strip = (await column.locator('[data-inbox-right-strip]').boundingBox())!;
    await page.mouse.move(strip.x + strip.width / 2, strip.y + 24, { steps: 8 });
    await expect(widget(page)).toBeVisible();
    await settleMotion(page, surface, true);
    // The temporary panel and its strip share one pin: the strip keeps it while the panel peeks.
    await expect(column.locator('[data-inbox-right-pin]')).toHaveCount(1);
    await expect(panelPin).toHaveCount(0);
    const header = (await surface.locator('[data-inbox-right-head]').boundingBox())!;
    const content = (await surface.locator('[data-widget-right]').boundingBox())!;
    const x = header.x + header.width / 2;
    await page.mouse.move(x, header.y + header.height / 2, { steps: 8 });
    await page.mouse.move(x - 12, content.y + 12, { steps: 8 });
    // Observe the result after an erroneous leave would have closed the panel.
    await page.waitForTimeout(350);
    await expect(column).toHaveAttribute('data-inbox-right', 'peek', { timeout: 500 });
    // The strip's pin fixes the panel; the pinned panel's pin releases it back to the strip.
    const stripPin = column.locator('[data-inbox-right-strip] [data-inbox-right-pin]');
    const pinBox = (await stripPin.boundingBox())!;
    const pinAt = pinBox.x;
    expect(pinBox.x - strip.x, 'the pin stands mid-strip').toBeCloseTo(strip.x + strip.width - pinBox.x - pinBox.width, 0);
    await stripPin.click();
    await expect(column).toHaveAttribute('data-inbox-right', 'pinned');
    await expect(panelPin).toHaveAttribute('aria-pressed', 'true');
    // The pin stays under the pointer that pressed it.
    await settleMotion(page, surface, true);
    const pinned = (await panelPin.boundingBox())!;
    expect(pinned.x).toBe(pinAt);
    const card = (await surface.locator('[data-inbox-widget]').first().boundingBox())!;
    expect(pinned.x + pinned.width).toBeCloseTo(card.x + card.width, 0);
    await panelPin.click();
    await expect(column).toHaveAttribute('data-inbox-right', 'closed');
    await expect(column.locator('[data-inbox-right-pin]')).toHaveCount(1);
    await expect(stripPin).toHaveAttribute('aria-pressed', 'false');
  });

  test('the panel opened by hover is resized by its border, as the pinned one is, and both keep one width', async ({ page, runtime }) => {
    await open(page, runtime, '?task=T1142');
    const column = page.locator('[data-inbox-right]'), panel = column.locator('[data-inbox-right-panel]');
    const width = async () => Math.round((await panel.boundingBox())!.width);
    await column.locator('[data-inbox-right-strip]').hover();
    await expect(column).toHaveAttribute('data-inbox-right', 'peek');
    await settleMotion(page, panel, true);
    const before = await width();
    const edge = (await panel.locator('[data-inbox-col-edge]').boundingBox())!;
    const x = edge.x + edge.width / 2, y = edge.y + edge.height / 2;
    await page.mouse.move(x, y, { steps: 8 });
    await page.mouse.down();
    await page.mouse.move(x - 60, y, { steps: 6 });
    // Held longer than a leave takes to close it.
    await page.waitForTimeout(350);
    expect(await width()).toBe(before + 60);
    await page.mouse.up();
    await page.waitForTimeout(350);
    await expect(column).toHaveAttribute('data-inbox-right', 'peek');
    // Letting go does not hold it open: it closes once the pointer leaves.
    await page.mouse.move(300, y);
    await expect(column).toHaveAttribute('data-inbox-right', 'closed');
    await column.locator('[data-inbox-right-strip] [data-inbox-right-pin]').click();
    await expect(column).toHaveAttribute('data-inbox-right', 'pinned');
    expect(await width()).toBe(before + 60);
  });

  test('pressing a mark of the strip scrolls the open panel to its card, passing what lies between', async ({ page, browser, runtime }) => {
    await page.setViewportSize({ width: 1440, height: 520 });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await open(page, runtime, '?task=T1142');
    const column = page.locator('[data-inbox-right]'), marks = column.locator('[data-inbox-strip-card]');
    await marks.first().hover();
    await expect(column).toHaveAttribute('data-inbox-right', 'peek');
    await settleMotion(page, column.locator('[data-inbox-right-panel]'), true);
    const scroll = column.locator('[data-widget-right]');
    await scroll.evaluate((area) => {
      const passed: number[] = [];
      area.addEventListener('scroll', () => { passed.push(area.scrollTop); area.dataset.passed = passed.join(' '); });
    });
    // The last card, with too little under it to come up by itself, still stands under the heading as the first one does.
    const cards = scroll.locator('[data-overview-card]');
    const under = (card: typeof cards) => card.evaluate((each) => Math.round(each.getBoundingClientRect().top - each.closest('[data-widget-right]')!.getBoundingClientRect().top));
    const rest = await under(cards.first());
    expect(rest).toBeGreaterThan(0);
    await marks.last().click();
    await expect.poll(() => under(cards.last())).toBe(rest);
    const passed = (await scroll.getAttribute('data-passed'))!.split(' ').map(Number);
    expect(passed.filter((top) => top > 0 && top < passed.at(-1)!).length).toBeGreaterThan(2);
    // What was lent under it is given back as the hand scrolls up.
    const room = () => scroll.evaluate((area) => area.lastElementChild!.getBoundingClientRect().bottom - area.querySelector('[data-overview-choose]')!.getBoundingClientRect().bottom);
    expect(await room()).toBeGreaterThan(1);
    await cards.last().hover();
    const elements = await scroll.locator('*').count();
    const from = await scroll.evaluate((area) => area.scrollTop);
    // Each step gives a little back: the list takes its new height, the cards in it keep their styles.
    const restyled = await restyledBy(browser, page, async () => {
      for (let step = 1; step <= 8; step++) {
        await page.mouse.wheel(0, -10);
        await expect.poll(() => scroll.evaluate((area) => area.scrollTop)).toBe(from - step * 10);
      }
    });
    expect(restyled).toBeLessThan(elements);
    await page.mouse.wheel(0, -4000);
    await expect.poll(room).toBeLessThan(1);
  });

  test('shows the family from a grandchild, picks task after task with the tree staying visible, and Back returns', async ({ page, runtime }) => {
    await pinOverview(page);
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

    // The family from the root; the task being read marked and in view.
    await expect(row(page, 'T11')).toBeVisible();
    const here = row(page, 'T1142');
    await expect(here).toHaveAttribute('data-family-here', 'true');
    await expect(here.locator('[data-family-go]')).toHaveAttribute('aria-current', 'page');
    await expect(here).toBeInViewport();
    // Trace another branch, then pick task after task there: the reader follows each, the tree stays visible,
    // its selection moves, and the branches seen stay open.
    await row(page, 'T111').locator('[data-family-fold]').click();
    await expect(row(page, 'T1111')).toBeVisible();
    await row(page, 'T1111').locator('[data-family-go]').click();
    await shown(page, 'T1111');
    await expect(panel(page)).toBeVisible();
    await expect(row(page, 'T1111')).toHaveAttribute('data-family-here', 'true');
    await expect(row(page, 'T1142')).toBeVisible();
    await row(page, 'T1112').locator('[data-family-go]').click();
    await shown(page, 'T1112');
    await expect(row(page, 'T1112')).toHaveAttribute('data-family-here', 'true');
    await expect(row(page, 'T1112')).toBeInViewport();

    // The reader's Back, twice: the tree stays visible and its selection follows the reader back to the grandchild.
    await page.locator('[data-history-back]').click();
    await shown(page, 'T1111');
    await expect(row(page, 'T1111')).toHaveAttribute('data-family-here', 'true');
    await page.locator('[data-history-back]').click();
    await shown(page, 'T1142');
    await expect(row(page, 'T1142')).toHaveAttribute('data-family-here', 'true');
    await expect.poll(() => content.evaluate((el) => el.scrollTop)).toBe(reading);
  });
});
