/**
 * A Working row says how many agents run on it and under it, ■N before its working time, on a server whose Runs really
 * go: the owner, a member, a child, a grandchild and a child no page loads, never one still queued. A Run's start and end
 * change it live. The row keeps its one line at any width and with three digits. A long working time ("100時間") keeps
 * the agents and the speed where a short one has them.
 */
import type { Page } from '@playwright/test';
import { commandPost } from './command-post.ts';
import { expect } from './fixtures.ts';
import { runningRunsTest as test } from './fixture/running-runs.ts';

const mark = (page: Page, id: string) => page.locator(`[data-row="${id}"] [data-row-running-runs]`);

test('the count follows the Runs that really run, live, and only on Working rows', async ({ page, runtime, scene }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(runtime.origin + '/?agent=1');
  await page.locator('[data-section="doing"] button[aria-expanded="false"]').click();
  await expect(mark(page, scene.busy)).toHaveAttribute('data-row-running-runs', '5');
  await expect(mark(page, scene.single)).toHaveAttribute('data-row-running-runs', '1');
  await expect(mark(page, scene.crowded)).toHaveAttribute('data-row-running-runs', '128');
  const earlier = page.locator('[data-inbox-day-line] button[aria-expanded="false"]');
  if (await earlier.isVisible()) await earlier.click();
  await expect(page.locator(`[data-row="${scene.asked}"]`)).toHaveCount(1);
  await expect(mark(page, scene.asked)).toHaveCount(0);

  // The unread dot stands clear of the title, by the same gap in the Working card as in the rows waiting for you.
  const dotGap = (id: string) => page.locator(`[data-row="${id}"] [data-row-label]`).evaluate(label => {
    const dot = document.createElement('i');
    dot.dataset.unread = '';
    label.append(dot);
    const { left, right } = dot.getBoundingClientRect();
    const gap = { before: left - label.getBoundingClientRect().left, after: label.querySelector('[data-inbox-row-title]')!.getBoundingClientRect().left - right };
    dot.remove();
    return gap;
  });
  const [working, waiting] = [await dotGap(scene.busy), await dotGap(scene.asked)];
  expect(working.after).toBeGreaterThanOrEqual(5);
  expect(working.before).toBeGreaterThan(0);
  expect(waiting.after).toBeCloseTo(working.after, 1);

  await scene.end(scene.grandchildRun);
  await expect(mark(page, scene.busy)).toHaveAttribute('data-row-running-runs', '4', { timeout: 15_000 });
  await scene.end(scene.finishingRun);
  await expect(mark(page, scene.busy)).toHaveAttribute('data-row-running-runs', '3', { timeout: 15_000 });
  await scene.start(scene.waitingRun);
  await expect(mark(page, scene.busy)).toHaveAttribute('data-row-running-runs', '4', { timeout: 15_000 });
  await scene.end(scene.busyMember);
  await expect(mark(page, scene.busy)).toHaveAttribute('data-row-running-runs', '3', { timeout: 15_000 });

  await page.locator('[data-inbox-mode-bar] [data-seg="other"]').click();
  await expect(page.locator(`[data-row="${scene.queuedOnly}"]`)).toHaveCount(1);
  await expect(page.locator(`[data-row="${scene.queuedOnly}"] [data-row-status]`)).toHaveAttribute('data-row-status', 'queued');
  await expect(mark(page, scene.queuedOnly)).toHaveCount(0);

  // A working time of three figures in Japanese, the widest a row says, keeps the speed where a few minutes had it.
  const settings = await (await page.request.get(`${runtime.origin}/api/commands/settings/get`)).json();
  expect((await commandPost(page.request, `${runtime.origin}/api/commands/settings/set`, {
    data: { key: 'language', value: 'ja', expectedRevision: settings.revision, timeZone: 'Asia/Tokyo' } })).ok()).toBe(true);
  const speedLeftAt = async (worked: number, said: string) => {
    await page.clock.setFixedTime(scene.startedAt(scene.singleRun) + worked);
    await page.reload();
    await expect(page.locator(`[data-row="${scene.single}"] [data-row-status="running"]`)).toHaveText(said);
    return page.locator(`[data-row="${scene.single}"] [data-token-speed]`).evaluate(el => el.getBoundingClientRect().left);
  };
  expect(await speedLeftAt(100.5 * 60 * 60_000, '100時間')).toBe(await speedLeftAt(5.5 * 60_000, '5分'));
});
