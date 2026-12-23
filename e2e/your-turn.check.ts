import { seedTask } from './fixture/tasks.ts';
import { placeResponsible } from './fixture/responsible.ts';
import { expect, open, openCoordinator, settleMotion, test } from "./fixtures.ts";
import { configureCoordinator } from './coordinator-fixture.ts';
import { patchTask } from "./fixture/task-state.ts";
import { decideValues } from '../tests/helpers/task-values.ts';

test.use({ isolated: true });

// The list owns classification; retained questions remain readable after the run fails. It has no width of its own, and the phone's sheet is the tighter place.
for (const width of [1440]) test(`a failed question keeps the question mark, word and actions at ${width}px`, async ({ page, runtime }) => {
  const { seedQuestion } = await import('./fixture/task-state.ts');
  const asking = await placeResponsible(page.request, runtime.origin, seedTask(runtime.root, 'P1', 'Failed work with a user question'));
  const failed = await placeResponsible(page.request, runtime.origin, seedTask(runtime.root, 'P1', 'Failed work without a question'));
  const baseline = await (await page.request.get(`${runtime.origin}/api/workspace/live`)).json();
  patchTask(runtime.root, asking.id, { state: 'doing', values: decideValues(['Keep the unanswered question', ['Keep Continue', 'Keep the work'], ['Stop Pause', 'Pause the work']]) });
  const question = seedQuestion(runtime.root, asking.id, { to: 'user', title: 'Keep the unanswered question' });
  for (const id of [asking.id, failed.id]) patchTask(runtime.root, id, { state: 'error',
    logs: [{ id: crypto.randomUUID(), kind: 'linked', at: new Date().toISOString(), title: null, description: null,
      actor: { kind: 'human' }, fromState: 'doing', toState: 'error' }] });
  await page.setViewportSize({ width, height: 900 });
  await open(page, runtime, '?agent=1');
  const inbox = page.locator('[data-inbox-section="review"]');
  await expect(inbox.locator(`[data-row="${asking.id}"][data-row-section="review"]`)).toBeVisible();
  await expect(inbox.locator(`[data-row="${failed.id}"][data-row-section="error"]`)).toBeVisible();
  await expect(page.locator(`[data-row="${failed.id}"][data-row-section="review"]`)).toHaveCount(0);
  const askedRow = page.locator(`[data-row="${asking.id}"]`);
  await expect(askedRow.locator('[data-inbox-status-word="turn"]')).toHaveClass(/text-turn/);
  await expect(askedRow.locator('[data-row-kind="question"]')).toBeVisible();
  await expect(askedRow.locator('[data-icon="question"], [data-icon="error"]')).toHaveCount(0);
  const index = await (await page.request.get(`${runtime.origin}/api/workspace/live`)).json();
  expect(index.counts.home.root.error).toBe(baseline.counts.home.root.error + 1);
  expect(index.counts.home.root.review).toBe(baseline.counts.home.root.review + 1);
  expect(index.home.find((row: { taskId: string }) => row.taskId === asking.id)?.section).toBe('review');
  expect(index.home.find((row: { taskId: string }) => row.taskId === failed.id)?.section).toBe('error');
  const { keepShot } = await import('./fixtures.ts');
  await keepShot(page, `your-turn-error-${width}`);
  await page.locator(`[data-read="${asking.id}"]`).click();
  const reader = page.locator('aside[data-reader-mode=embedded]');
  await expect(reader.getByText('Keep the unanswered question', { exact: true }).first()).toBeVisible();
  // The question stays the user's turn, yet the failure is still said under the title with its continue and Stop actions.
  const failure = reader.locator('[data-turn-reason="failed"]');
  await expect(failure).toBeVisible();
  await expect(failure.locator('[data-turn-action]')).toHaveText(['Continue with the same AI', 'Continue with another AI', 'Stop']);
  const detail = await (await page.request.get(`${runtime.origin}/api/task/view?task=${asking.id}`)).json();
  expect(detail.questions.some((item: { id: string }) => item.id === question)).toBe(true);
  await keepShot(page, `your-turn-question-${width}`);
});

// The unread waiting count stays on the inbox header button across scroll, open conversation, and other faces; pressing it folds the conversation and returns to the top.
test('inbox badge stays on the header button across scroll and views, and pressing it folds the conversation to the list top', async ({ browser, runtime }) => {
  configureCoordinator(runtime.root);
  let seeded = false;
  for (const [phone, viewport] of [[false, { width: 1440, height: 900 }], [true, { width: 390, height: 844 }]] as const) {
    const context = await browser.newContext({ viewport, ...(phone ? { hasTouch: true, isMobile: true } : {}) });
    const page = await context.newPage();
    await open(page, runtime, '?agent=1');
    if (!seeded) {
      // The old sample waits are already in the first baseline; the 18 new failures are unread news.
      await expect.poll(async () =>
        (await (await page.request.get(`${runtime.origin}/api/person/notices`)).json()).revision).not.toBeNull();
      for (let i = 0; i < 18; i++) {
        const task = seedTask(runtime.root, 'P1', `Waiting task ${i + 1}`);
        patchTask(runtime.root, task.id, { state: 'error', logs: [{ id: crypto.randomUUID(), kind: 'linked', at: new Date().toISOString(),
          title: null, description: null, actor: { kind: 'human' }, fromState: 'doing', toState: 'error' }] });
      }
      seeded = true;
    }
    const inboxButton = page.locator('header [data-face="inbox"]');
    const dot = inboxButton.locator('[data-inbox-view-dot]');
    const scroller = page.locator('[data-inbox-list-scroll]').first();
    await expect(page.locator('[data-inbox-section="review"] [data-row]').first()).toBeVisible();
    await expect(dot).toBeVisible();
    await expect(inboxButton.locator('[data-inbox-view-count]')).toHaveCount(0);
    await expect(inboxButton).toHaveAttribute('aria-label', /19 unread to review/);
    const atTop = (await inboxButton.boundingBox())!;

    await scroller.evaluate(el => el.scrollTo({ top: el.scrollHeight }));
    expect(await scroller.evaluate(el => el.scrollTop)).toBeGreaterThan(100);
    await expect(dot).toBeVisible();
    expect(Math.abs((await inboxButton.boundingBox())!.x - atTop.x)).toBeLessThanOrEqual(1);
    if (phone) {
      // The shade under the phone's header leaves with the header instead of staying over the words of the list.
      await scroller.evaluate(el => el.scrollTo({ top: 0 }));
      await expect.poll(async () => {
        await scroller.evaluate(el => el.scrollBy(0, 24));
        return page.locator('[data-inbox]').getAttribute('data-bar-away');
      }).toBe('hidden');
      await expect.poll(() => page.locator('[data-scroll-fade]', { has: scroller }).evaluate(el => getComputedStyle(el, '::before').opacity)).toBe('0');
      await scroller.evaluate(el => el.scrollTo({ top: el.scrollHeight }));
    }

    if (phone) await page.locator('[data-coordinator-expand], [data-one-input]').first().click();
    else await openCoordinator(page);
    await settleMotion(page);
    await expect(page.locator('[data-coordinator-fold]').first()).toBeVisible();
    await expect(dot).toBeVisible();

    await inboxButton.click();
    await settleMotion(page);
    await expect(page.locator('[data-coordinator-fold]')).toHaveCount(0);
    await expect.poll(() => scroller.evaluate(el => el.scrollTop)).toBeLessThanOrEqual(2);

    if (phone) {
      await page.locator('[data-bar-menu-trigger]').click();
      await page.locator('[data-bar-menu] [data-face="analysis"]').click();
    } else {
      await page.locator('header [data-face="analysis"]').click();
    }
    await settleMotion(page);
    await expect(dot).toBeVisible();
    expect(Math.abs((await inboxButton.boundingBox())!.x - atTop.x)).toBeLessThanOrEqual(1);
    await inboxButton.click();
    await settleMotion(page);
    await expect(page.locator('[data-inbox-section="review"] [data-row]').first()).toBeVisible();

    if (phone) {
      await page.locator('[data-read]').first().click();
      await settleMotion(page);
      await expect(page).toHaveURL(/task=/);
      await inboxButton.click();
      await settleMotion(page);
      await expect(page).not.toHaveURL(/task=/);
      await page.goBack();
      await expect(page).toHaveURL(/face=analysis/);
    }
    await context.close();
  }
});
