import { commandPost } from './command-post.ts';
import { test, expect, open, saveInboxWidths, settleMotion } from './fixtures.ts';

test.use({ locale: 'ja-JP', isolated: true, viewport: { width: 900, height: 700 } });

test("a day's line in the narrowest title column keeps its name on one line and its words inside the line", async ({ page, runtime }) => {
  await page.addInitScript(saveInboxWidths, { left: 240 });
  await page.addInitScript(() => {
    localStorage.setItem('alpacawork.homeSections', '{"review/earlier":true}');
  });
  const settings = `${runtime.origin}/api/commands/settings`;
  const { revision } = await (await page.request.get(`${settings}/get`)).json();
  const language = await commandPost(page.request, `${settings}/set`, {
    data: { key: 'language', value: 'ja', expectedRevision: revision },
  });
  expect(language.ok(), await language.text()).toBe(true);
  await open(page, runtime, '?agent=1');
  const list = page.locator('[data-inbox-left]');
  const lines = list.locator('[data-inbox-day-line]');
  await expect(lines.first()).toBeVisible();
  await settleMotion(page, list, true);
  expect(Math.round((await list.boundingBox())!.width)).toBe(240);
  const drawn = await lines.evaluateAll(all => all.map(line => {
    const name = document.createRange();
    name.selectNodeContents(line.querySelector('[data-disclosure-name]')!);
    const bounds = line.getBoundingClientRect();
    const labels = [...line.querySelectorAll('span')].filter(label => label.childElementCount === 0 && label.textContent?.trim());
    const inside = labels.every(label => {
      const words = label.getBoundingClientRect();
      return words.top >= bounds.top && words.bottom <= bounds.bottom && words.left >= bounds.left && words.right <= bounds.right;
    });
    return { text: name.toString(), inside,
      nameLines: new Set([...name.getClientRects()].map(rect => Math.round(rect.top))).size };
  }));
  expect(drawn.length).toBeGreaterThan(0);
  for (const line of drawn) {
    expect(line.inside, line.text).toBe(true);
    expect(line.nameLines, line.text).toBe(1);
  }
});
