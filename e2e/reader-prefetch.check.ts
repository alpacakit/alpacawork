import { commandPost } from './command-post.ts';
import { configureCoordinator } from './coordinator-fixture.ts';
import { projectRows } from './fixture/list-rows.ts';
import { test, expect, open, openAbout } from './fixtures.ts';

test.use({ isolated: true, viewport: { width: 1440, height: 900 }, runtimePrepare: async ({}, use) => {
  await use(root => { configureCoordinator(root); projectRows(root, ['T111', 'T113']); });
} });

test('an unopened review stays unread and opening it fetches the latest detail', async ({ page, runtime }) => {
  const taskId = 'T113';
  const reads: string[] = [];
  const detailPaths = new Set(['/api/task/view', '/api/task/files', '/api/task/history']);
  page.on('request', request => {
    const url = new URL(request.url());
    if (detailPaths.has(url.pathname) && url.searchParams.get('task') === taskId) reads.push(url.pathname);
  });
  await open(page, runtime, '?agent=1');
  const row = page.locator(`[data-row=${taskId}]`).first();
  await expect(row).toBeVisible();
  const notices = await (await page.request.get(`${runtime.origin}/api/person/notices`)).json();
  const { task } = await (await page.request.get(`${runtime.origin}/api/task/view?task=${taskId}`)).json();
  const changed = await commandPost(page.request, `${runtime.origin}/api/commands/task/update`, {
    data: { task: taskId, values: { notes: 'Latest detail body.' }, title: 'Updated review task', expectedTaskHash: task.hash },
  });
  expect(changed.ok(), await changed.text()).toBe(true);
  const latest = (await changed.json()).task;
  const commented = await commandPost(page.request, `${runtime.origin}/api/commands/task/comment`, {
    data: { task: taskId, title: 'Latest review history', description: 'A response recorded while closed.', expectedTaskHash: latest.hash },
  });
  expect(commented.ok(), await commented.text()).toBe(true);
  await expect(row).toContainText('Updated review task');
  expect(reads).toEqual([]);

  await row.click();
  const reader = page.locator('aside[data-reader-mode]:visible');
  await expect(reader.locator('[data-reader-task-id]')).toHaveText(taskId);
  await expect(reader).toContainText('Latest review history');
  await openAbout(reader);
  await expect(page.locator('[data-task-about]:visible')).toContainText('Latest detail body.');
  expect(await (await page.request.get(`${runtime.origin}/api/person/notices`)).json()).toEqual(notices);
  expect([...reads].sort()).toEqual([...detailPaths].sort());
});
