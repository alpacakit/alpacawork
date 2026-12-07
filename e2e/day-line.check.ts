import { test, expect, open } from './fixtures.ts';

test.use({ locale: 'ja-JP', viewport: { width: 900, height: 700 } });

/**
 * With a task open beside the list at the widest the window docks, the title column is at its narrowest. A day's line
 * there keeps its name on one line and grows downward, so its words never spill over the line above.
 */
test("a day's line in the narrowest title column keeps its name on one line and its words inside the line", async ({ page, runtime }) => {
  await page.addInitScript(() => localStorage.setItem('alpacawork.screen.width', '5000'));
  await open(page, runtime, '?task=T11');
  const lines = page.locator('[data-list-day], [data-none-line]');
  await expect(lines.getByText('確認待ちのタスクはありません')).toBeVisible();
  const drawn = await lines.evaluateAll((all) => all.map((line) => {
    const text = line.firstElementChild!.firstElementChild!;
    const words = document.createRange();
    words.selectNodeContents(text);
    const name = text.querySelector('span > span');
    const nameRange = document.createRange();
    if (name) nameRange.selectNodeContents(name);
    return { text: (line as HTMLElement).innerText, top: words.getBoundingClientRect().top, lineTop: line.getBoundingClientRect().top,
      nameLines: name ? new Set([...nameRange.getClientRects()].map((rect) => Math.round(rect.top))).size : 1 };
  }));
  for (const line of drawn) {
    expect(line.top, line.text).toBeGreaterThanOrEqual(line.lineTop);
    expect(line.nameLines, line.text).toBe(1);
  }
});
