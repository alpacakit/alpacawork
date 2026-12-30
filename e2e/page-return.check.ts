import { commandPost } from './command-post.ts';
import { prepareQuestion } from './question-fixture.ts';
import { seedReview } from './fixture/task-state.ts';
import { test, expect, openCoordinator } from './fixtures.ts';
import { looksOverReturn, returnTo } from './page-return.ts';
import type { Page } from '@playwright/test';
import type { Runtime } from './server.ts';

// Coming back to the page opens the feed again. On every screen, not only in the settings, that moment neither moves nor
// dims anything: what is only opened or written needs no connection, and what is sent waits for it.
test.use({ isolated: true });
test.describe.configure({ mode: 'parallel', timeout: 60_000 });

async function automation(page: Page, runtime: Runtime, on = false) {
  const source = `export const config = { on: { event: 'schedule', where: { cron: '0 9 * * *' } }, timezone: 'UTC', limits: { perDay: 1 } };
/** Morning. */
export async function run() { return { summary: 'ok' }; }`;
  const post = async (command: string, data: object) => {
    const answer = await commandPost(page.request, `${runtime.origin}/api/commands/automation/${command}`, { headers: { Origin: runtime.origin }, data });
    expect(answer.ok(), await answer.text()).toBe(true);
    return (await answer.json()).automation as { id: string; hash: string };
  };
  const made = await post('new', { under: 'P1', name: 'Morning', reason: 'Try it', files: [{ path: 'main.ts', source }] });
  if (on) await post('enable', { automation: made.id, expectedHash: made.hash, reason: 'Try it' });
}

for (const [size, viewport] of Object.entries({ computer: { width: 1280, height: 860 }, phone: { width: 412, height: 860 } })) {
  test(`a return to the page moves and dims nothing on a task, in its forms or on the coordinator (${size})`, async ({ page, runtime }) => {
    await page.setViewportSize(viewport);
    seedReview(runtime.root, 'T113');
    await prepareQuestion(runtime);
    const changed: string[] = [];
    const look = async (name: string) => { if (await looksOverReturn(page, 'body') > 1) changed.push(name); };
    await page.goto(`${runtime.origin}/?agent=1&task=T112`);
    await expect(page.locator('[data-task-state]:visible').first()).toBeEnabled();
    await look('question');
    await page.locator('[data-task-state]:visible').first().click();
    await expect(page.locator('[data-inline-form]')).toBeVisible();
    await look('state form');
    await page.goto(`${runtime.origin}/?agent=1&task=T113`);
    await expect(page.locator('[data-task-done]:visible').first()).toBeEnabled();
    await look('review');
    await page.goto(`${runtime.origin}/?agent=1`);
    await openCoordinator(page);
    await look('coordinator');
    await page.locator('[data-coordinator-status]:visible').click();
    await expect(page.locator('[data-coordinator-reset]')).toBeEnabled();
    await look("coordinator's surface");
    expect(changed).toEqual([]);
  });

  test(`a return to the page moves and dims nothing on an automation (${size})`, async ({ page, runtime }) => {
    await page.setViewportSize(viewport);
    await automation(page, runtime);
    await page.goto(`${runtime.origin}/?agent=1&project=P1&face=automations`);
    await expect(page.locator('[data-automation-row-toggle]')).toBeEnabled();
    expect(await looksOverReturn(page, 'body')).toBe(1);
    await page.getByText('Morning').first().click();
    await page.locator('[data-automation-pane=about]').click();
    await expect(page.locator('[data-automation-delete]')).toBeEnabled();
    expect(await looksOverReturn(page, 'body')).toBe(1);
  });
}

test('a return moves and dims nothing in the forms that choose a parent or who is responsible', async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  seedReview(runtime.root, 'T113');
  // Who is responsible is chosen here only for a task right below its project.
  for (const [task, key, form] of [['T113', 'm', '[data-move-section]'], ['T11', 'a', '[data-responsible-section]']] as const) {
    await page.goto(`${runtime.origin}/?agent=1&task=${task}`);
    await page.locator(`[data-read="${task}"]`).press(key);
    await expect(page.locator(form)).toBeVisible();
    expect(await looksOverReturn(page, 'body'), form).toBe(1);
  }
});

test('a state reported while the feed comes back is sent once, when it is live', async ({ page, runtime }) => {
  seedReview(runtime.root, 'T113');
  await page.goto(`${runtime.origin}/?task=T113`);
  await page.locator('[data-task-state]:visible').first().click();
  const form = page.locator('[data-inline-form]');
  await form.locator('[data-state-choice=hold]').click();
  const sent: string[] = [];
  page.on('request', request => { if (/commands\/task\/(report|decide)$/.test(request.url())) sent.push(request.postData()!); });
  const back = returnTo(page, 700);
  await page.waitForTimeout(100);
  await form.getByRole('button', { name: 'Update', exact: true }).click();
  await page.waitForTimeout(200);
  expect(sent).toHaveLength(0);
  await back;
  await expect(form).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(sent).toHaveLength(1);
  await expect(page.locator('[data-toaster] [role=alert]')).toHaveCount(0);
});

test('an automation switched while the feed comes back is switched once, when it is live', async ({ page, runtime }) => {
  await automation(page, runtime, true);
  await page.goto(`${runtime.origin}/?project=P1&face=automations`);
  const toggle = page.locator('[data-automation-row-toggle]');
  await expect(toggle).toBeEnabled();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  const sent: string[] = [];
  page.on('request', request => { if (/commands\/automation\/(enable|disable)$/.test(request.url())) sent.push(request.url()); });
  const back = returnTo(page, 900);
  await toggle.click();
  const dialog = page.locator('[data-automation-toggle-confirm]');
  await dialog.locator('textarea, input').first().fill('Not now');
  await dialog.locator('[data-automation-toggle-confirm-yes]').click();
  expect(sent).toHaveLength(0);
  await back;
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  expect(sent).toHaveLength(1);
});
