
import type { Page } from '@playwright/test';
import { test, expect, open } from './fixtures.ts';
test.use({ isolated: true });
const reader = (page: Page) => page.getByRole('complementary', { name: 'Full text of the task' });
const task = (page: Page) => new URL(page.url()).searchParams.get('task');
const stored = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('alpacawork.navigation.v2')!));

for (const width of [1440]) {
  test(`root startup restores the last committed task and list, explicit links and notifications win (${width}px)`, async ({ page, context, runtime }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page, runtime, '?task=T111&tab=files');
    await expect(reader(page)).toBeVisible();
    await expect.poll(async () => (await stored(page))?.search).toContain('task=T111');
    // A new page has no session/history from the old page, just the same origin's localStorage.
    await page.close();
    const next = await context.newPage();
    await next.setViewportSize({ width, height: 900 });
    await open(next, runtime);
    await expect.poll(() => task(next)).toBe('T111');
    await expect(reader(next)).toBeVisible();
    expect(new URL(next.url()).searchParams.get('tab')).toBe('files');
    await reader(next).getByRole('button', { name: 'Close details' }).click();
    await expect(reader(next)).toHaveCount(0);
    await expect.poll(async () => new URLSearchParams((await stored(next)).search).has('task')).toBe(false);
    await next.close();
    const list = await context.newPage();
    await list.setViewportSize({ width, height: 900 });
    await open(list, runtime);
    await expect(reader(list)).toHaveCount(0);
    expect(task(list)).toBeNull();
    // A link to a task or an explicit list/search takes priority over another saved task.
    await open(list, runtime, '?task=T111');
    await open(list, runtime, '?task=T113');
    await expect.poll(() => task(list)).toBe('T113');
    await expect(reader(list)).toContainText('T113');
    await list.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'open-task', task: 'T111' } })));
    await expect.poll(() => task(list)).toBe('T111');
    await list.goto(`${runtime.origin}/?q=UI`);
    await expect.poll(() => new URL(list.url()).searchParams.get('q')).toBe('UI');
    await expect(reader(list)).toHaveCount(0);
    expect(task(list)).toBeNull();
    expect(new URL(list.url()).searchParams.get('q')).toBe('UI');
    await list.close();
  });
}
