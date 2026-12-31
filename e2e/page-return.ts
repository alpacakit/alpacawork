import { settleMotion } from './fixtures.ts';
import type { Page } from '@playwright/test';

/** Shows the page again, with the feed `ms` in coming back. */
export async function returnTo(page: Page, ms: number) {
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
export async function looksOverReturn(page: Page, region: string) {
  await settleMotion(page);
  await watch(page, region);
  await returnTo(page, 400);
  await page.waitForTimeout(300);
  return layouts(page);
}
