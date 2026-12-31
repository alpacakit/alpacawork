/**
 * A row in Awaiting review waits on the reader, so it says neither when its work is expected to report (the flag and
 * its time, "?", "over", or the time on a computer's strip) nor how long it has been in its state, whether its Run has
 * ended or still goes. It keeps only the work time that a working row says, at its right end, whether its Run has
 * ended or still goes, in the working colour only while it goes. A task at work beside them keeps its expected report and work time before and after its
 * estimate has passed; no row says how old its last output is. A row in Idle waits on others' work, so it says no
 * expected report either.
 */
import type { Page } from '@playwright/test';
import { expect } from './fixtures.ts';
import { reviewTimes, reviewTimesTest as times } from './fixture/review-times.ts';

type Times = Awaited<ReturnType<typeof reviewTimes>>;

const row = (page: Page, id: string) => page.locator(`[data-row="${id}"]`);

const section = (page: Page, kind: string) => page.locator(`[data-inbox-section="${kind}"]`);

async function says(page: Page, scene: Times, over: boolean) {
  const workingSection = section(page, 'doing');
  const working = workingSection.locator(`[data-row="${scene.working}"]`);
  const toggle = workingSection.getByRole('button', { name: /^In progress/ });
  await expect(toggle).toBeVisible();
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  await expect(working).toBeVisible();
  for (const id of [scene.asked, scene.askedRunning, scene.pending, scene.review]) {
    await expect(section(page, 'review').locator(`[data-row="${id}"]`)).toBeVisible();
    await expect(row(page, id).locator('[data-row-report]')).toHaveCount(0);
    await expect(row(page, id).locator('[data-row-note]')).toHaveCount(0);
    // Its right end keeps the work time (and its split), never a state age or Run status word.
    const time = row(page, id).locator('[data-row-status]');
    await expect(time).toHaveAttribute('data-row-status', 'running');
    await expect(time).toHaveAccessibleName(/^Total agent working time: /);
    // In the working colour only while its Run still goes.
    if (id === scene.askedRunning) await expect(time).toHaveClass(/\btext-working\b/);
    else await expect(time).not.toHaveClass(/\btext-working\b/);
  }
  await expect(row(page, scene.working).locator('[data-row-status]')).toHaveAttribute('data-row-status', 'running');
  // Even two hours after its last output, a running row keeps its time without an output-age note.
  await expect(row(page, scene.working).locator('[data-row-note]')).toHaveCount(0);
  await expect(page.locator('[data-inbox-task-list]')).not.toContainText(/No output|出力なし/);
  await expect(working.locator('[data-row-report]')).toHaveAttribute('data-row-report', over ? 'over' : 'estimate');
}

for (const width of [1440]) times(`at ${width}px an Awaiting review row says no expected report and no run state; a task at work keeps both`, async ({ page, runtime, scene }) => {
  await page.setViewportSize({ width, height: 900 });
  await page.clock.setFixedTime(Date.now());
  await page.goto(runtime.origin + '/?agent=1');
  await says(page, scene, false);
  // Past the 30 minutes estimated: the task at work says so, the asked one still says nothing.
  await page.clock.setFixedTime(Date.now() + 2 * 3_600_000);
  await page.reload();
  await says(page, scene, true);

  await page.locator('[data-inbox-mode-bar] [data-seg="other"]').click();
  const idle = section(page, 'awaited').locator(`[data-row="${scene.idle}"]`);
  await expect(idle).toBeVisible();
  await expect(idle.locator('[data-row-report]')).toHaveCount(0);
});
