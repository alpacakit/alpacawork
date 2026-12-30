import { test, expect, settleMotion } from './fixtures.ts';
import type { Locator, Page } from '@playwright/test';
import { commandPost } from './command-post.ts';

// Coming back to the page opens the feed again. Until it is live nothing can be sent, which is no reason for the settings
// to take anything away or dim it: the draft is the device's own, and a change saved at once waits its moment.
test.use({ isolated: true });
test.describe.configure({ mode: 'parallel', timeout: 60_000 });

/** Shows the page again, with the feed `ms` in coming back. */
async function returnTo(page: Page, ms: number) {
  await page.unroute('**/api/events*');
  await page.route('**/api/events*', async route => {
    await new Promise(done => setTimeout(done, ms));
    await route.continue().catch(() => {}); // Page teardown closes its stream.
  });
  const back = page.waitForResponse('**/api/events*');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  return back;
}

type Watched = Window & { layouts?: Set<string>; watching?: boolean };
const SETTINGS = '[data-settings-column]';
/** Notes, each frame, where everything in the region stands, whether it can be used and how it is dimmed. */
const watch = (page: Page, region: string) => page.evaluate((region) => {
  const view = window as Watched, layouts = view.layouts = new Set<string>();
  view.watching = true;
  const note = () => {
    layouts.add([...document.querySelectorAll<HTMLElement>(`${region} :is(h2, h3, p, li, label, fieldset, a, button, input, select, textarea)`)]
      .filter(each => each.checkVisibility({ visibilityProperty: true })).map(each => {
        const { top, left, height } = each.getBoundingClientRect();
        return `${each.tagName} ${Math.round(top)} ${Math.round(left)} ${Math.round(height)} ${each.matches(':disabled')} ${getComputedStyle(each).opacity}`;
      }).join('\n'));
    if (view.watching) requestAnimationFrame(note);
  };
  note();
}, region);
const layouts = (page: Page) => page.evaluate(() => { const view = window as Watched; view.watching = false; return view.layouts!.size; });
/** How many ways the region looked over a return whose feed is 400 ms in coming: one, where nothing moved or dimmed. */
async function looksOverReturn(page: Page, region: string) {
  await settleMotion(page);
  await watch(page, region);
  await returnTo(page, 400);
  await page.waitForTimeout(300);
  return layouts(page);
}

for (const [size, viewport] of Object.entries({ computer: { width: 1280, height: 800 }, phone: { width: 412, height: 860 } })) {
  test(`a return to the page moves and dims nothing in any settings tab (${size})`, async ({ page, runtime }) => {
    await page.setViewportSize(viewport);
    await page.goto(`${runtime.origin}/?settings=general`);
    const tabs = page.locator('[data-settings-column]').getByRole('tab');
    await expect(tabs.first()).toBeVisible();
    const moved: string[] = [];
    for (const tab of await tabs.all()) {
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('[data-settings-column] [data-skeleton]:visible')).toHaveCount(0);
      if (await looksOverReturn(page, SETTINGS) > 1) moved.push((await tab.textContent())!);
    }
    expect(moved).toEqual([]);
  });
}

test("a return moves and dims nothing in a project's settings, nor where there are no automations", async ({ page, runtime }) => {
  const made = await commandPost(page.request, `${runtime.origin}/api/commands/task/new`, { data: { kind: 'project', color: '#39659b', parent: 'none', title: 'Still one' } });
  const project = (await made.json()).task.id;
  await page.goto(`${runtime.origin}/?project=${project}`);
  await page.locator('[data-project-trigger]').click();
  await page.locator('[data-project-settings]').click();
  await expect(page.locator('[data-project-archive] button')).toBeEnabled();
  expect(await looksOverReturn(page, SETTINGS)).toBe(1);

  await page.goto(`${runtime.origin}/?project=${project}&face=automations`);
  const start = page.locator('[data-automation-docs-entry]').locator('..').locator('[data-automation-guide-start]');
  await expect(start).toBeVisible();
  await page.evaluate(() => document.querySelector('[data-automation-docs-entry]')!.closest('div')!.setAttribute('data-watched', ''));
  expect(await looksOverReturn(page, '[data-watched]')).toBe(1);
});

const value = (control: Locator) => control.evaluate((each) => each instanceof HTMLSelectElement || each instanceof HTMLInputElement ? each.value : each.getAttribute('aria-checked'));

test('first shown while the connection is being opened, a setting is not dimmed, and what is changed then is saved', async ({ page, runtime }) => {
  await page.goto(`${runtime.origin}/?settings=general`);
  await expect(page.locator('#setting-run-minutes')).toBeEnabled();
  await returnTo(page, 900);
  await page.getByRole('tab', { name: 'Notifications', exact: true }).click();
  const review = page.getByRole('switch', { name: 'When a task is awaiting review', exact: true });
  await expect(review).toBeVisible();
  expect(await review.isEnabled()).toBe(true);
  const quiet = page.locator('#setting-push-quiet');
  const was = [await value(review), await value(quiet)];
  await quiet.click();
  await review.click();
  // Leaving them takes nothing back.
  await page.getByRole('tab', { name: 'General', exact: true }).click();
  await page.waitForTimeout(1200);
  await page.reload();
  await page.goto(`${runtime.origin}/?settings=notifications`);
  await expect.poll(() => value(review)).toBe(was[0] === 'true' ? 'false' : 'true');
  await expect.poll(() => value(quiet)).toBe(was[1] === 'true' ? 'false' : 'true');
});

test('changes made while the feed is long in coming back are shown as made and saved, each once', async ({ page, runtime }) => {
  await page.goto(`${runtime.origin}/?settings=general`);
  const limit = page.locator('#setting-run-minutes'), zone = page.locator('#setting-timezone');
  await expect(limit).toBeEnabled();
  const sent: string[] = [];
  page.on('request', request => { if (/settings\/set$/.test(request.url())) sent.push(request.postData()!); });
  const back = returnTo(page, 3000);
  await page.waitForTimeout(100);
  await limit.fill('7');
  await limit.press('Enter');
  await zone.selectOption('Europe/Paris');
  await page.waitForTimeout(1500);
  expect([await value(limit), await value(zone), sent.length]).toEqual(['7', 'Europe/Paris', 0]);
  await back;
  await expect.poll(() => sent.length).toBe(2);
  await page.waitForTimeout(500);
  expect(sent.length).toBe(2);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.goto(`${runtime.origin}/?settings=general`);
  await expect.poll(async () => [await value(limit), await value(zone)]).toEqual(['7', 'Europe/Paris']);
});

test('a change the feed never comes back for is said to be unsaved', async ({ page, runtime }) => {
  await page.goto(`${runtime.origin}/?settings=notifications`);
  const review = page.getByRole('switch', { name: 'When a task is awaiting review', exact: true });
  await expect(review).toBeEnabled();
  const was = await value(review);
  void returnTo(page, 30_000).catch(() => {});
  await page.waitForTimeout(100);
  await review.click();
  await expect(page.locator('[data-toaster] [data-toast]')).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => value(review), { timeout: 15_000 }).toBe(was);
});

test('while the feed comes back, a switch pressed is saved once it is live, and an example goes into the input', async ({ page, runtime }) => {
  await page.goto(`${runtime.origin}/?settings=notifications`);
  const review = page.getByRole('switch', { name: 'When a task is awaiting review', exact: true });
  await expect(review).toBeEnabled();
  const was = await review.getAttribute('aria-checked');
  let sent = 0;
  page.on('request', request => { if (request.url().endsWith('/scoped-settings/set')) sent++; });
  const back = returnTo(page, 700);
  await page.waitForTimeout(100);
  await review.click();
  await page.getByRole('button', { name: 'Action-needed only', exact: true }).click();
  await expect(page.locator('[data-coordinator-input] [contenteditable=true], [contenteditable=true]').first()).not.toBeEmpty();
  expect(sent).toBe(0);
  await back;
  await expect(review).toHaveAttribute('aria-checked', was === 'true' ? 'false' : 'true');
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(sent).toBe(1);
});

test('changes made one after another while the feed comes back all stay as made, wherever the person goes meanwhile, and are all saved', async ({ page, runtime }) => {
  await page.goto(`${runtime.origin}/?settings=notifications`);
  const review = page.locator('#setting-push-review'), question = page.locator('#setting-push-question');
  await expect(review).toBeEnabled();
  const [was, asked] = [await value(review), await value(question)];
  const other = (of: string | null) => of === 'true' ? 'false' : 'true';
  await page.getByRole('tab', { name: 'General', exact: true }).click();
  const minutes = page.locator('#setting-run-minutes'), automatic = page.locator('#setting-automatic-per-placement');
  await expect(minutes).toBeEnabled();
  const back = returnTo(page, 4000);
  await page.waitForTimeout(100);
  await minutes.fill('7');
  await minutes.press('Enter');
  await automatic.fill('9');
  await automatic.press('Enter');
  // The same one again goes over the one still waiting.
  await minutes.fill('8');
  await minutes.press('Enter');
  await page.getByRole('tab', { name: 'Notifications', exact: true }).click();
  await review.click();
  // Longer than a press takes to look refused.
  await page.waitForTimeout(250);
  expect([await question.isEnabled(), await question.evaluate(each => getComputedStyle(each).opacity)]).toEqual([true, '1']);
  await question.click();
  await page.getByRole('tab', { name: 'General', exact: true }).click();
  expect([await value(minutes), await value(automatic)]).toEqual(['8', '9']);
  await page.getByRole('tab', { name: 'Notifications', exact: true }).click();
  expect([await value(review), await value(question)]).toEqual([other(was), other(asked)]);
  await back;
  await page.waitForTimeout(1500);
  await expect(page.locator('[data-toaster] [data-toast]')).toHaveCount(0);
  await page.goto(`${runtime.origin}/?settings=notifications`);
  await expect.poll(async () => [await value(review), await value(question)]).toEqual([other(was), other(asked)]);
  await page.getByRole('tab', { name: 'General', exact: true }).click();
  await expect.poll(async () => [await value(minutes), await value(automatic)]).toEqual(['8', '9']);
});

test('automatic updates switched while the feed comes back show the choice at once, undimmed, and save the last one', async ({ page, runtime }) => {
  const status = (automatic: boolean) => ({ kind: 'managed', automatic, phase: { kind: 'current' }, checkOverdue: false, checkedAt: null, completion: null });
  const sent: unknown[] = [];
  await page.route('**/api/update/status', route => route.fulfill({ json: status(false) }));
  await page.route('**/api/update/automatic', route => { sent.push(route.request().postDataJSON()); return route.fulfill({ json: status(true) }); });
  await page.goto(`${runtime.origin}/?settings=update`);
  const automatic = page.locator('#automatic-update');
  await expect(automatic).toBeEnabled();
  const back = returnTo(page, 900);
  await page.waitForTimeout(100);
  for (const shown of ['true', 'false', 'true']) {
    await automatic.click();
    expect([await value(automatic), await automatic.isEnabled()]).toEqual([shown, true]);
  }
  expect(sent).toEqual([]);
  await back;
  await expect.poll(() => sent).toEqual([{ enabled: true }]);
  await page.waitForTimeout(300);
  expect([await value(automatic), await automatic.isEnabled(), sent.length]).toEqual(['true', true, 1]);
});

test('a snippet written on a page opened while the feed comes back is saved', async ({ page, runtime }) => {
  await page.goto(`${runtime.origin}/?settings=snippets`);
  const add = page.locator('[data-add-snippet]').first();
  await expect(add).toBeVisible();
  const back = returnTo(page, 900);
  await page.waitForTimeout(100);
  await add.click();
  const save = page.locator('[data-settings-column]').getByRole('button', { name: 'Save', exact: true });
  await expect(save).toBeVisible();
  expect(await save.isEnabled()).toBe(true);
  await page.locator('#snippet-text').fill('Say it in one line');
  await save.click();
  await back;
  await expect(page.locator('[data-snippet]', { hasText: 'Say it in one line' })).toBeVisible();
});

test('a limit typed twice while the feed never comes back stays as typed, is not said to be changed elsewhere, and can be sent again', async ({ page, runtime }) => {
  await page.goto(`${runtime.origin}/?settings=general`);
  const minutes = page.locator('#setting-run-minutes');
  await expect(minutes).toBeEnabled();
  void returnTo(page, 13_000).catch(() => {});
  await page.waitForTimeout(100);
  for (const typed of ['7', '9']) {
    await minutes.fill(typed);
    await minutes.press('Enter');
  }
  await expect(minutes).toHaveAttribute('aria-invalid', 'true', { timeout: 15_000 });
  await page.waitForTimeout(300);
  expect(await value(minutes)).toBe('9');
  await expect(page.locator('[data-settings-column]').getByRole('button', { name: 'Load the latest', exact: true })).toHaveCount(0);
  const saved = page.waitForResponse('**/scoped-settings/set', { timeout: 20_000 });
  await page.waitForTimeout(3000);
  await minutes.press('Enter');
  expect((await saved).ok()).toBe(true);
  await expect(minutes).toHaveAttribute('aria-invalid', 'false');
  expect(await value(minutes)).toBe('9');
});
