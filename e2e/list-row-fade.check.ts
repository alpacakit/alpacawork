import { test, expect, settleMotion } from './fixtures.ts';
import { commandPost } from './command-post.ts';
import { seedReview } from './fixture/task-state.ts';
import { placeResponsible } from './fixture/responsible.ts';

// The row a person completes fades where it stood while the row underneath moves up.
// A containing block around the list must not displace the fading row or its title.
test.use({ isolated: true });

const TITLE = 'A row that goes';

const variants = [
  { suffix: '', contained: false, phone: false },
  { suffix: ', in a list that holds the picture', contained: true, phone: false },
  { suffix: ', on a phone', contained: false, phone: true },
];
for (const { suffix, contained, phone } of variants) test(`a row completed in the list fades where it stood${suffix}`, async ({ page, runtime }) => {
  if (phone) await page.setViewportSize({ width: 390, height: 900 });
  const post = async (path: string, data: object) => {
    const response = await commandPost(page.request, runtime.origin + '/api/' + path, { data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const { task: project } = await post('commands/task/new', { kind: 'project', color: '#39659b', parent: 'none', title: 'Row fade proof' });
  const { task: after } = await post('commands/task/new', { parent: project.id, title: 'Another row' });
  await placeResponsible(page.request, runtime.origin, after);
  seedReview(runtime.root, after.id, { title: 'Another result', description: 'Ready too' });
  // The latest review is listed first, so another row can move into its place as it fades.
  const { task } = await post('commands/task/new', { parent: project.id, title: TITLE });
  await placeResponsible(page.request, runtime.origin, task);
  seedReview(runtime.root, task.id, { title: 'Review result', description: 'Ready to confirm' });

  // Where the picture of the gone row is drawn, as painted, frame by frame: the row's box and its title.
  await page.addInitScript((title) => {
    const seen: { box: number[]; title: number[] }[] = [];
    (window as Window & { __rowFade?: typeof seen }).__rowFade = seen;
    const record = (el: HTMLElement, label: HTMLElement) => {
      const picture = seen[0] ?? { box: [], title: [] };
      if (!seen.length) seen.push(picture);
      picture.box.push(Math.round(el.getBoundingClientRect().x));
      picture.title.push(Math.round(label.getBoundingClientRect().x));
    };
    const scan = () => {
      for (const el of document.querySelectorAll<HTMLElement>('[aria-hidden="true"]')) {
        if (el.style.position !== 'fixed' || !el.textContent?.includes(title)) continue;
        const label = el.querySelector<HTMLElement>('[data-row-label]');
        if (!label) continue;
        setTimeout(() => { if (el.isConnected) record(el, label); }, 0);
      }
      requestAnimationFrame(scan);
    };
    requestAnimationFrame(scan);
  }, TITLE);

  await page.goto(runtime.origin + `/?agent=1&project=${project.id}`);
  const row = page.locator(`li[data-row="${task.id}"]`);
  await expect(row).toBeVisible({ timeout: 20_000 });
  await settleMotion(page);
  const list = page.locator('[data-inbox-list-scroll]');

  // A browser (or a box around the list) that holds a fixed picture: what leaves must still stand where it stood.
  if (contained) await list.evaluate(el => { el.style.transform = 'translateZ(0)'; });
  await row.locator('[data-read]').first().click();
  await settleMotion(page);
  // Past the list's own settling after the reader opened: what changes from here is drawn moving.
  await page.waitForTimeout(1200);
  const head = (await row.boundingBox())!;
  const stood = (await row.locator('[data-row-label]').boundingBox())!;
  const next = page.locator(`li[data-row="${after.id}"]`);
  const nextBefore = (await next.boundingBox())!;
  expect(nextBefore.y).toBeGreaterThan(head.y);
  const done = page.locator('[data-task-done]:visible').first();
  await expect(done).toBeVisible();
  await done.click();
  const read = await page.evaluate(() => new Promise<{ box: number[]; title: number[] } | null>(resolve => {
    const start = performance.now();
    const wait = () => {
      const seen = (window as Window & { __rowFade?: { box: number[]; title: number[] }[] }).__rowFade;
      if (seen?.[0]?.box.length) return void setTimeout(() => resolve(seen[0]!), 250);
      if (performance.now() - start > 20_000) return void resolve(null);
      requestAnimationFrame(wait);
    };
    wait();
  }));

  expect(read, 'the completed row was drawn fading').not.toBeNull();
  const picture = read!;
  await expect(row).toHaveCount(0);
  await expect.poll(async () => (await next.boundingBox())!.y).toBeLessThan(nextBefore.y);
  // It starts where the row was before it was completed, and every place it is painted is that same place.
  for (const x of picture.box) expect(Math.abs(x - Math.round(head.x)), `the fading row's box at ${x} stood at ${head.x}`).toBeLessThanOrEqual(1);
  for (const x of picture.title) expect(Math.abs(x - Math.round(stood.x)), `the fading title at ${x} stood at ${stood.x}`).toBeLessThanOrEqual(1);
});
