import { test, expect, settleMotion } from './fixtures.ts';
import type { Page } from '@playwright/test';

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
/** Notes, each frame, where everything in the settings stands, whether it can be used and how it is dimmed. */
const watch = (page: Page) => page.evaluate(() => {
  const view = window as Watched, layouts = view.layouts = new Set<string>();
  view.watching = true;
  const note = () => {
    layouts.add([...document.querySelectorAll<HTMLElement>('[data-settings-column] :is(h2, h3, p, li, label, fieldset, button, input, select, textarea)')]
      .filter(each => each.checkVisibility({ visibilityProperty: true })).map(each => {
        const { top, height } = each.getBoundingClientRect();
        return `${each.tagName} ${Math.round(top)} ${Math.round(height)} ${each.matches(':disabled')} ${getComputedStyle(each).opacity}`;
      }).join('\n'));
    if (view.watching) requestAnimationFrame(note);
  };
  note();
});
const layouts = (page: Page) => page.evaluate(() => { const view = window as Watched; view.watching = false; return view.layouts!.size; });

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
      await settleMotion(page);
      await watch(page);
      await returnTo(page, 400);
      await page.waitForTimeout(300);
      if (await layouts(page) > 1) moved.push((await tab.textContent())!);
    }
    expect(moved).toEqual([]);
  });
}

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
