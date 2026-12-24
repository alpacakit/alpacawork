import { projectRows } from './fixture/list-rows.ts';
import { test, expect, open, openCoordinator, openReference, settleMotion } from './fixtures.ts';
import { configureCoordinator, readyCoordinator } from './coordinator-fixture.ts';
import { commandPost } from './command-post.ts';

test.use({ isolated: true, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
  runtimePrepare: async ({}, use) => { await use(root => { configureCoordinator(root); projectRows(root, ['T111']); }); } });

test('sending and live updates preserve the closed reader and a visible task body', async ({ page, runtime }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await open(page, runtime, '?agent=1&task=T111');
  const reader = page.locator('aside[data-reader-mode]');
  await expect(reader.locator('[data-report-feed]')).toBeVisible();
  await settleMotion(page, undefined, true);
  await reader.getByRole('button', { name: 'Close details' }).tap();
  await expect(reader).toHaveCount(0);
  await openCoordinator(page);
  // The answers counted are the sends' own; the background warm-up they would otherwise wait behind has its own lifetime.
  await readyCoordinator(page, runtime);
  const field = page.locator('[data-coordinator-card] [data-one-input]');
  for (let n = 0; n < 3; n++) {
    await field.fill('T111 markdown-answer');
    await page.locator('[data-coordinator-card] [data-ask-send]').tap();
    await expect(page.locator('[data-coordinator-turn=succeeded]')).toHaveCount(n + 1);
    const { task } = await (await page.request.get(`${runtime.origin}/api/task/view?task=T111`)).json();
    const changed = await commandPost(page.request, `${runtime.origin}/api/commands/task/update`, {
      data: { task: 'T111', title: `Updated ${n}`, expectedTaskHash: task.hash },
    });
    expect(changed.ok(), await changed.text()).toBe(true);
    await expect(page.locator('[data-row=T111]')).toContainText(`Updated ${n}`);
    await expect(reader).toHaveCount(0);
  }
  await page.screenshot({ path: info.outputPath('after-send.png') });
  await openReference(page.locator('[data-coordinator-panel] [data-sent-message] button[data-label=task]').last(), { tap: true });
  await expect(reader.locator('[data-report-feed]')).toBeVisible();
  await page.screenshot({ path: info.outputPath('body.png') });
  expect(errors).toEqual([]);
});

test.describe('with the clock running', () => {
  // Under a fixed clock an open History is not read again.
  test.use({ fixedTime: false });
  test('a failed History requalification offers recovery instead of an empty body', async ({ page, runtime }) => {
    await open(page, runtime, '?agent=1&task=T111');
    const reader = page.locator('aside[data-reader-mode]');
    await expect(reader.locator('[data-report-feed]')).toBeVisible();
    await page.route('**/api/task/history?task=T111&*', route => route.fulfill({ status: 503,
      json: { error: { code: 'busy', message: 'History is temporarily unavailable', retry: 'later' } } }));
    // A record added to the Task's History has the open History read again.
    const { task } = await (await page.request.get(`${runtime.origin}/api/task/view?task=T111`)).json();
    const changed = await commandPost(page.request, `${runtime.origin}/api/commands/task/comment`, {
      data: { task: 'T111', title: 'Scope recorded', description: 'Recorded while the History is open.', expectedTaskHash: task.hash },
    });
    expect(changed.ok(), await changed.text()).toBe(true);
    await expect(reader.locator('[data-read-failure]')).toBeVisible();
    await page.unroute('**/api/task/history?task=T111&*');
    await reader.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(reader.locator('[data-report-feed]')).toBeVisible();
  });
});
