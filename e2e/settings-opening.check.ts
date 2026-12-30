import { test, expect } from './fixtures.ts';
import type { Page } from '@playwright/test';
import { commandPost } from './command-post.ts';

// A page of the settings is made of several reads. It comes as one piece once they are in (OpenedPlace): drawn as each
// arrives, what is already being read would move down under the reader.
test.use({ isolated: true, reducedMotion: 'reduce' });
test.describe.configure({ mode: 'parallel', timeout: 60_000 });

type Watched = Window & { moves?: string[] };
/** Notes each word of the settings that moves once it is shown, and answers the page's reads one by one. */
async function watchOpening(page: Page) {
  await page.route('**/api/**', async route => {
    const url = route.request().url();
    if (url.includes('/api/events')) return route.continue();
    // Always the same for one read, between 60 and 330 ms.
    const place = [...new URL(url).pathname].reduce((sum, each) => (sum * 31 + each.charCodeAt(0)) >>> 0, 7) % 4;
    await new Promise(done => setTimeout(done, 60 + place * 90));
    await route.continue().catch(() => {}); // Page teardown closes it.
  });
  await page.addInitScript(() => {
    const moves: string[] = (window as Watched).moves = [];
    let before = new Map<string, number>();
    const note = () => {
      const now = new Map<string, number>(), body = document.querySelector('[data-settings-column] [data-slot=settings-body]');
      const top = body?.closest('[data-settings-column]')!.getBoundingClientRect().top ?? 0;
      // A page's head stands outside its panel, and the same words head every page: they are told apart by the panel shown.
      const shown = [...body?.querySelectorAll('[role=tabpanel]') ?? []].find(panel => panel.checkVisibility({ visibilityProperty: true }));
      for (const each of body?.querySelectorAll<HTMLElement>('h2, h3, p, label, button, [id$="-label"], [id$="-hint"]') ?? []) {
        const words = each.textContent!.slice(0, 40);
        if (!words || !each.checkVisibility({ visibilityProperty: true })) continue;
        let key = `${(each.closest('[role=tabpanel]') ?? shown)?.id} ${each.tagName} ${words}`;
        while (now.has(key)) key += '+';
        now.set(key, Math.round(each.getBoundingClientRect().top - top));
      }
      for (const [key, at] of now) if (Math.abs((before.get(key) ?? at) - at) > 1) moves.push(`${key}: ${before.get(key)} to ${at}`);
      before = now;
      requestAnimationFrame(note);
    };
    requestAnimationFrame(note);
  });
}
/** The opened tab's own words are on screen and nothing in it is waited for. */
async function opened(page: Page) {
  await expect(page.locator('[data-settings-column] [role=tabpanel]:visible').locator('h2, h3, p, label, button').first()).toBeVisible();
  await expect(page.locator('[data-settings-column] [data-skeleton]:visible')).toHaveCount(0);
  await page.waitForTimeout(700);
}
const moves = (page: Page) => page.evaluate(() => (window as Watched).moves);

for (const [size, viewport] of Object.entries({ computer: { width: 1280, height: 900 }, phone: { width: 360, height: 780 } })) {
  for (const tabs of [['general', 'models', 'policy', 'ai'], ['notifications', 'update', 'host', 'checks'], ['skills', 'snippets', 'projects', 'apps']])
    test(`nothing shown moves as the settings open at ${tabs.join(', ')} (${size})`, async ({ page, runtime }) => {
      await page.setViewportSize(viewport);
      const saved = await commandPost(page.request, `${runtime.origin}/api/commands/policy/set`, { data: { expectedRevision: 0, text: 'One line of it.\n'.repeat(14), reason: 'Fill the box' } });
      expect(saved.ok()).toBe(true);
      await watchOpening(page);
      for (const tab of tabs) {
        await page.goto(`${runtime.origin}/?settings=${tab}`);
        await opened(page);
        expect.soft(await moves(page), tab).toEqual([]);
      }
    });

  test(`nothing shown moves as each tab is gone on to, in the settings and in a project's (${size})`, async ({ page, runtime }) => {
    await page.setViewportSize(viewport);
    const made = await commandPost(page.request, `${runtime.origin}/api/commands/task/new`, { data: { kind: 'project', color: '#39659b', parent: 'none', title: 'Still one' } });
    await watchOpening(page);
    const tabs = page.locator('[data-settings-column]').getByRole('tab');
    const through = async () => {
      for (const tab of await tabs.all()) {
        await tab.click();
        await expect(tab).toHaveAttribute('aria-selected', 'true');
        await opened(page);
      }
      return moves(page);
    };
    await page.goto(`${runtime.origin}/?settings=apps`);
    await expect(tabs.first()).toBeVisible();
    expect.soft(await through()).toEqual([]);
    await page.goto(`${runtime.origin}/?project=${(await made.json()).task.id}`);
    await page.locator('[data-project-trigger]').click();
    await page.locator('[data-project-settings]').first().click();
    await expect(tabs.first()).toBeVisible();
    await opened(page);
    expect.soft(await through()).toEqual([]);
  });
}
