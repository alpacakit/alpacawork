/**
 * A Working row says how many agents run on it and under it, ■N before its working time, on a server whose Runs really
 * go: the owner, a member, a child, a grandchild and a child no page loads, never one still queued. A Run's start and end
 * change it live. The row keeps its one line at any width and with three digits. A long working time ("59 min") keeps
 * the speed column where a short one has it.
 */
import type { Page } from '@playwright/test';
import { commandPost } from './command-post.ts';
import { expect } from './fixtures.ts';
import { runningRunsTest as test } from './fixture/running-runs.ts';

const mark = (page: Page, id: string) => page.locator(`[data-row="${id}"] [data-row-running-runs]`);

test('the count follows the Runs that really run, live, and only on Working rows', async ({ page, runtime, scene }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(runtime.origin + '/?agent=1');
  await expect(mark(page, scene.busy)).toHaveAttribute('data-row-running-runs', '5');
  await expect(mark(page, scene.single)).toHaveAttribute('data-row-running-runs', '1');
  await expect(mark(page, scene.crowded)).toHaveAttribute('data-row-running-runs', '128');
  await expect(page.locator(`[data-row="${scene.queuedOnly}"]`)).toHaveCount(1);
  await expect(page.locator(`[data-row="${scene.queuedOnly}"] [data-row-status]`)).toHaveAttribute('data-row-status', 'queued');
  await expect(mark(page, scene.queuedOnly)).toHaveCount(0);
  await expect(page.locator(`[data-row="${scene.asked}"]`)).toHaveCount(1);
  await expect(mark(page, scene.asked)).toHaveCount(0);

  await scene.end(scene.grandchildRun);
  await expect(mark(page, scene.busy)).toHaveAttribute('data-row-running-runs', '4', { timeout: 15_000 });
  await scene.end(scene.finishingRun);
  await expect(mark(page, scene.busy)).toHaveAttribute('data-row-running-runs', '3', { timeout: 15_000 });
  await scene.start(scene.waitingRun);
  await expect(mark(page, scene.busy)).toHaveAttribute('data-row-running-runs', '4', { timeout: 15_000 });
  await scene.end(scene.busyMember);
  await expect(mark(page, scene.busy)).toHaveAttribute('data-row-running-runs', '3', { timeout: 15_000 });

  // The widest working time of two figures in Spanish, the speed column's place unchanged beside a short one ("3 h").
  const settings = await (await page.request.get(`${runtime.origin}/api/commands/settings/get`)).json();
  expect((await commandPost(page.request, `${runtime.origin}/api/commands/settings/set`, {
    data: { key: 'language', value: 'es', expectedRevision: settings.revision, timeZone: 'Asia/Tokyo' } })).ok()).toBe(true);
  await page.clock.setFixedTime(scene.startedAt(scene.singleRun) + 59.5 * 60_000);
  await page.reload();
  await expect(page.locator(`[data-row="${scene.single}"] [data-row-status="running"]`)).toHaveText('59 min');
  const speedLeft = (id: string) => page.locator(`[data-row="${id}"] [data-token-speed]`).evaluate(el => el.getBoundingClientRect().left);
  expect(await speedLeft(scene.single)).toBe(await speedLeft(scene.busy));
});
