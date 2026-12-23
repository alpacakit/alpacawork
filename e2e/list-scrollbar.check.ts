import { expect, open, readOnlyTest } from './fixtures.ts';
import { seedListScroll } from './fixture/list-scroll.ts';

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
    const dayLine = (await page.locator('[data-inbox-day-line]').first().boundingBox())!;
    const row = (await page.locator('[data-inbox-task-list="inbox"] [data-row-label]').first().boundingBox())!;
    expect(dayLine.x + dayLine.width).toBeLessThan(row.x + row.width);
    expect(row.x + row.width - (dayLine.x + dayLine.width)).toBeLessThan(16);
    await page.locator('[data-inbox-mode-bar] [data-seg="other"]').click();
    const otherSection = (await page.locator('[data-inbox-other-sections] [data-section]').first().boundingBox())!;
    const otherRow = (await page.locator('[data-inbox-task-list="other"] [data-row-label]').first().boundingBox())!;
    expect(Math.abs((otherSection.x + otherSection.width) - (otherRow.x + otherRow.width))).toBeLessThanOrEqual(1);
  });
});

test('the analysis’s charts end before the scrollbar drawn over them', async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 700 });
  await open(page, runtime, '?agent=1&face=analysis');
  const face = page.locator('[data-list-scroll]');
  await expect(face.locator('[data-answer] [data-row]').first()).toBeVisible();
  // The bar in a colour nothing on the face has, so what is painted of it can be found.
  await face.evaluate(el => { el.style.scrollbarColor = 'rgb(255 0 0) transparent'; });
  await face.hover({ position: { x: 100, y: 300 } });
  // Where the painted bar starts on the screen: it shows while the face is scrolled, and fades after.
  let bar: number | null = null;
  await expect.poll(async () => {
    await page.mouse.wheel(0, 60);
    const box = (await face.boundingBox())!, width = 24;
    const shot = await page.screenshot({ clip: { x: box.x + box.width - width, y: box.y, width, height: box.height }, scale: 'css' });
    const column = await page.evaluate(async png => {
      const image = new Image(); image.src = `data:image/png;base64,${png}`; await image.decode();
      const paint = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }).getContext('2d')!;
      paint.drawImage(image, 0, 0);
      const { data } = paint.getImageData(0, 0, image.width, image.height);
      const red = (at: number) => data[at]! > 180 && data[at + 1]! < 120 && data[at + 2]! < 120;
      for (let x = 0; x < image.width; x++) for (let y = 0; y < image.height; y++) if (red((y * image.width + x) * 4)) return x;
      return null;
    }, shot.toString('base64'));
    bar = column === null ? null : box.x + box.width - width + column;
    return bar;
  }).not.toBeNull();
  const charts = await face.evaluate(el => Math.max(...[...el.querySelectorAll('[data-answer] *')].map(node => node.getBoundingClientRect().right)));
  expect(charts).toBeLessThanOrEqual(bar!);
});
