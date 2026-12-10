import { test, expect, settleMotion } from './fixtures.ts';
import { commandPost } from './command-post.ts';
import { seedReview } from './fixture/task-state.ts';
import { placeResponsible } from './fixture/responsible.ts';

// The row a person completes from the list fades where it stood. Its time closes up as it goes, and a list whose box is
// scrolled while it fades (or a browser that holds the picture in that box) must not carry it sideways: the strip keeps
// the place it stood at, and the title keeps the place the list's own sticky column gives it.
test.use({ isolated: true });

const TITLE = 'A row that goes';
const SHIFT = 200;

for (const contained of [false, true]) test(`a row completed in the list fades where it stood${contained ? ', in a list that holds the picture' : ''}`, async ({ page, runtime }) => {
  const post = async (path: string, data: object) => {
    const response = await commandPost(page.request, runtime.origin + '/api/' + path, { data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const { task: project } = await post('commands/task/new', { kind: 'project', color: '#39659b', parent: 'none', title: 'Row fade proof' });
  const { task } = await post('commands/task/new', { parent: project.id, title: TITLE });
  await placeResponsible(page.request, runtime.origin, task);
  seedReview(runtime.root, task.id, { title: 'Review result', description: 'Ready to confirm' });
  // A row below it, so the list closes up under the one that goes (and draws it fading where it stood).
  const { task: after } = await post('commands/task/new', { parent: project.id, title: 'Another row' });
  await placeResponsible(page.request, runtime.origin, after);
  seedReview(runtime.root, after.id, { title: 'Another result', description: 'Ready too' });

  // Where the picture of the gone row is drawn: the row's box and its title as painted. As soon as it appears the list is
  // scrolled under it, as it is when the time closes up as the row goes; the pictures that follow are read after paint.
  await page.addInitScript(({ title, shift }) => {
    const seen: { box: number[]; title: number[] }[] = [];
    const state = { scrolled: 0 };
    (window as Window & { __rowFade?: typeof seen; __rowScroll?: typeof state }).__rowFade = seen;
    (window as Window & { __rowScroll?: typeof state }).__rowScroll = state;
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
        if (!state.scrolled) {
          // The place it was drawn at, then the scroll under it: both before this frame is painted.
          record(el, label);
          const list = document.querySelector<HTMLElement>('[data-time-tree]');
          if (list) {
            const was = list.scrollLeft;
            list.scrollLeft = Math.max(0, was - shift);
            state.scrolled = was - list.scrollLeft;
          }
        }
        setTimeout(() => { if (el.isConnected) record(el, label); }, 0);
      }
      requestAnimationFrame(scan);
    };
    requestAnimationFrame(scan);
  }, { title: TITLE, shift: SHIFT });

  await page.goto(runtime.origin + `/?agent=1&project=${project.id}`);
  const row = page.locator(`li[data-row="${task.id}"]`);
  await expect(row).toBeVisible({ timeout: 20_000 });
  await page.locator('[data-span]').selectOption('600000').catch(() => {});
  await settleMotion(page);
  const list = page.locator('[data-time-tree]');
  // Read the time away from its start, as a person does after a while: the title stays while the strip moves under it.
  await list.evaluate(el => { el.scrollLeft = Math.min(600, el.scrollWidth - el.clientWidth); });
  await page.waitForTimeout(300);

  // A browser (or a box around the list) that holds a fixed picture: what leaves must still stand where it stood.
  if (contained) await list.evaluate(el => { el.style.transform = 'translateZ(0)'; });
  await row.locator('[data-read]').first().click();
  await settleMotion(page);
  // Past the list's own settling after the reader opened: what changes from here is drawn moving.
  await page.waitForTimeout(1200);
  const stood = (await row.locator('[data-row-label]').boundingBox())!;
  const done = page.locator('[data-task-done]:visible').first();
  await expect(done).toBeVisible();
  await done.click();
  const read = await page.evaluate(() => new Promise<{ box: number[]; title: number[]; scrolled: number } | null>(resolve => {
    const start = performance.now();
    const wait = () => {
      const seen = (window as Window & { __rowFade?: { box: number[]; title: number[] }[] }).__rowFade;
      const scroll = (window as Window & { __rowScroll?: { scrolled: number } }).__rowScroll;
      if (seen?.[0]?.box.length && scroll?.scrolled) return void setTimeout(() => resolve({ ...seen[0]!, scrolled: scroll.scrolled }), 250);
      if (performance.now() - start > 20_000) return void resolve(null);
      requestAnimationFrame(wait);
    };
    wait();
  }));

  expect(read, 'the completed row was drawn fading, with the list scrolled under it').not.toBeNull();
  const picture = read!;
  expect(picture.scrolled, 'the list scrolled under the fading row').toBeGreaterThan(0);
  // The first place is the one it was drawn at; every place painted after the scroll is the same.
  for (const x of picture.box) expect(Math.abs(x - picture.box[0]!), `the fading row moved from ${picture.box[0]} to ${x}`).toBeLessThanOrEqual(1);
  for (const x of picture.title) expect(Math.abs(x - Math.round(stood.x)), `the fading title at ${x} stood at ${stood.x}`).toBeLessThanOrEqual(1);
});
