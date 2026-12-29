import { createHash } from 'node:crypto';
import { coordinatorMessageDigest } from '@alpacawork/contract/coordinator';
import { test, expect, open, openCoordinator, settleMotion } from './fixtures.ts';

/** A conversation 400 older messages long behind its 20 recent ones, served by the page as serve does, 50 a page. */
const older = 400;
const ask = (i: number) => `Request ${i}: how is T2 going?`;
const turn = (i: number) => ({ id: `turn-${i}`, at: new Date(Date.UTC(2026, 9, 1) + i * 60_000).toISOString(), ask: ask(i),
  inputDigest: coordinatorMessageDigest({ conversationId: 'history', id: `turn-${i}`, text: ask(i), attachments: [] }),
  attachments: [], status: 'succeeded', waiting: false, seen: true, error: null, result: null,
  answer: `Answer ${i}. T2 is waiting for its review.\n\n- One point\n- Another point`, answeredAt: new Date(Date.UTC(2026, 9, 1) + i * 60_000 + 30_000).toISOString() });
// The latest answer is long: the screen is then sized so that the thread is a little taller than its area, where a
// reading a little short of its end is still taken for following the end.
const latest = { ...turn(older + 19), answer: Array.from({ length: 30 }, (_, n) => `Line ${n + 1} of the latest answer.`).join('\n\n') };
const conversation = { id: 'history', nextLaunch: { agent: 'claude', values: {} }, busy: false, takesInput: false, resets: [], context: null,
  autoReset: { tokens: 200_000, percent: 50, floorTokens: 200_000, floorPercent: 80 }, earlier: { count: older, before: `turn-${older}` },
  turns: [...Array.from({ length: 19 }, (_, n) => turn(older + n)), latest] };

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
test('the history opens in place of its entrance and is read back a page at a time as the reader nears its top, up to the limit', async ({ page, runtime }) => {
  test.setTimeout(120_000);
  const pages: string[] = [];
  await page.route('**/api/coordinator', async route => {
    const reply = await route.fetch();
    await route.fulfill({ response: reply, json: { ...await reply.json(), conversation, revision: createHash('sha256').update(JSON.stringify(conversation)).digest('hex') } });
  });
  await page.route('**/api/coordinator/turns?*', async route => {
    const before = new URL(route.request().url()).searchParams.get('before')!, end = Number(before.slice('turn-'.length)), start = Math.max(0, end - 50);
    pages.push(before);
    await route.fulfill({ json: { turns: Array.from({ length: end - start }, (_, n) => turn(start + n)), resets: [], more: start > 0 ? `turn-${start}` : null } });
  });
  // Every glide of the reading, as it starts.
  await page.addInitScript(() => {
    const animate = Element.prototype.animate;
    (window as any).glides = 0;
    Element.prototype.animate = function (...args: Parameters<typeof animate>) {
      if ((args[1] as KeyframeAnimationOptions | undefined)?.id === 'reading-glide') (window as any).glides++;
      return animate.apply(this, args);
    };
  });
  await open(page, runtime);
  await openCoordinator(page); await settleMotion(page);
  const entrance = page.locator('[data-earlier]'), area = page.locator('[data-coordinator-panel] [data-card-scroll]');
  await expect(entrance).toHaveAttribute('data-earlier', 'folded');
  // Taller than its area by about 20px.
  const over = () => area.evaluate(el => el.scrollHeight - el.clientHeight);
  for (let tries = 0; tries < 6 && Math.abs(await over() - 20) > 5; tries++) {
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: size.width, height: size.height + await over() - 20 });
    await settleMotion(page);
  }
  expect(await over()).toBeGreaterThan(0);
  expect(await over()).toBeLessThan(48);
  // Brought up to show the entrance, a little short of the end.
  await area.evaluate(el => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')); });
  await settleMotion(page);
  const latestRow = page.locator(`[data-coordinator-message="turn-${older + 19}"]`);
  const where = async () => (await latestRow.boundingBox())!.y;
  const at = await where();
  // It counts what opens (the thread keeps 300 with the latest), and its help says why without opening it.
  await expect(entrance).toContainText('299');
  await entrance.locator('[data-earlier-help]').tap();
  await expect(page.locator('[data-earlier-note]')).toBeVisible();
  await page.keyboard.press('Escape');
  expect(pages).toEqual([]);
  expect(await where()).toBeCloseTo(at, 0);
  await entrance.locator('[data-earlier-open]').tap();
  // The entrance leaves and one page comes in above the latest exchange, which stays where it was, with nothing gliding
  // past: the end of the history shows where the entrance was.
  await expect(page.locator('[data-coordinator-message]')).toHaveCount(70);
  await settleMotion(page);
  await expect(entrance).toHaveCount(0);
  // Subpixel folded-row heights can leave the integer scrollTop target 0.5px off at DPR 1.
  expect(Math.abs(await where() - at)).toBeLessThanOrEqual(1);
  await expect(page.locator(`[data-coordinator-message="turn-${older + 18}"]`)).toBeInViewport();
  expect(await page.evaluate(() => (window as any).glides)).toBe(0);
  expect(pages).toEqual([`turn-${older}`]);
  // Each page comes as the reader nears the top of what is read, and reading back stops at the limit.
  for (let read = 2; read <= 6; read++) {
    await area.evaluate(el => { el.scrollTop = 0; });
    await expect.poll(() => pages.length).toBe(read);
    await expect(page.locator('[data-coordinator-message]')).toHaveCount(Math.min(20 + 50 * read, 300));
  }
  await area.evaluate(el => { el.scrollTop = 0; });
  await expect(page.locator('[data-earlier-more]')).toHaveAttribute('data-earlier-more', 'full');
  await page.waitForTimeout(500);
  expect(pages).toHaveLength(6);
});

/** An answer that changed automations: a line that opens for each. */
const renamed = (count: number) => Array.from({ length: count }, (_, n) => ({ automationId: `A${n + 7}`, name: `Renamed ${n + 7}`, deleted: false, kind: 'renamed', revision: 2, seq: n + 1, badgeMatch: 'match' }));
const receipts = (count: number) => ({ ...turn(1), result: { writes: [], refused: [], automations: renamed(count) } });
// In the middle, more receipts than the screen shows. At the end, an exchange shorter than the screen, where what grows is
// followed: without motion the height changes at once, as an answer coming in does.
for (const [place, reducedMotion, turns, pressed] of [
  ['in the middle', 'no-preference', [turn(0), receipts(9), { ...latest, id: 'turn-2' }], 6],
  ['at the end', 'reduce', [{ ...latest, id: 'turn-0' }, receipts(3)], 1],
] as const) {
  test(`a receipt pressed ${place} of the conversation stays under the finger as it opens`, async ({ page, runtime }) => {
    await page.emulateMedia({ reducedMotion });
    const shown = { ...conversation, earlier: null, turns };
    await page.route('**/api/coordinator', async route => {
      const reply = await route.fetch();
      await route.fulfill({ response: reply, json: { ...await reply.json(), conversation: shown, revision: createHash('sha256').update(JSON.stringify(shown)).digest('hex') } });
    });
    await open(page, runtime);
    await openCoordinator(page); await settleMotion(page);
    // Whole, an earlier exchange ends in its answer's signature, under the receipts.
    for (const folded of ['[data-earlier-open]', '[data-coordinator-message="turn-1"][data-exchange=folded] [data-exchange-toggle]'])
      if (await page.locator(folded).count()) { await page.locator(folded).tap(); await settleMotion(page); }
    const slips = page.locator('[data-handoff=handed] > button[aria-expanded]');
    // The reader scrolls to where only receipts are read above the pressed one, or to the end.
    await page.locator('[data-coordinator-panel] [data-card-scroll]').evaluate((el, end) => {
      const first = el.querySelectorAll('[data-handoff=handed]')[2]!;
      el.scrollTop = end ? el.scrollHeight : el.scrollTop + first.getBoundingClientRect().top - el.getBoundingClientRect().top;
    }, place === 'at the end');
    await page.waitForTimeout(500);
    /** How far the pressed receipt strays from where it stood, over every frame. Pressed by script: a tap may scroll to it first. */
    const strayed = () => slips.nth(pressed).evaluate(async button => {
      const from = button.getBoundingClientRect().top, until = performance.now() + 600;
      let most = 0;
      (button as HTMLElement).click();
      while (performance.now() < until) {
        await new Promise(requestAnimationFrame);
        most = Math.max(most, Math.abs(button.getBoundingClientRect().top - from));
      }
      return most;
    });
    expect(await strayed(), 'opened').toBeLessThan(1.5);
    await expect(slips.nth(pressed)).toHaveAttribute('aria-expanded', 'true');
    // Closed at the end, there is nothing left under it to stand on: there it comes down with the thread.
    if (place === 'in the middle') expect(await strayed(), 'closed').toBeLessThan(1.5);
  });
}
