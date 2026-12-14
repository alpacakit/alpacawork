import { seedTask } from './fixture/tasks.ts';
import { placeResponsible } from './fixture/responsible.ts';
import { coordinatorPanel, expect, open, openCoordinator, settleMotion, test } from "./fixtures.ts";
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
  await expect(askedRow.locator('[data-icon="question"]')).toHaveClass(/text-turn/);
  await expect(askedRow.locator('[data-icon="error"]')).toHaveCount(0);
  await expect(askedRow.locator('[data-row-kind]')).toHaveCount(0);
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

// The waiting count has one place at a time: its heading while that can be read in the list, the header's list button otherwise.
test('on the analysis face, the header shows the waiting count only while its heading cannot be read in the list', async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, runtime, '?agent=1');
  const count = page.locator('[data-face="inbox"] [data-inbox-view-count]');
  await expect(page.locator('[data-inbox-section="review"] [data-section]')).toBeVisible();
  await page.locator('[data-face="analysis"]').click();
  await expect(page.locator('[data-face="analysis"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(count).toHaveCount(0);
  // The list of the other tasks draws no waiting heading.
  await page.locator('[data-inbox-open-other]').click();
  await expect(count).toBeVisible();
});

// The same while the conversation stands over the list: the heading while that can be read, the conversation's head once it covers it.
test('pulled up to the waiting heading, the conversation says the waiting count only once it covers the heading', async ({ page, runtime }) => {
  configureCoordinator(runtime.root);
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, runtime, '?agent=1');
  const heading = page.locator('[data-inbox-section="review"] [data-section]');
  await expect(heading).toBeVisible();
  await openCoordinator(page); await settleMotion(page);
  const row = (await heading.boundingBox())!, said = page.locator('[data-list-counts] [data-list-count="waiting"]');
  // The conversation's top edge, taken by its handle to `over` px above the heading's foot.
  const pullOver = async (over: number) => {
    const edge = (await page.locator('[data-inbox-chat-edge]').boundingBox())!, x = edge.x + edge.width / 2;
    await page.mouse.move(x, edge.y + edge.height / 2); await page.mouse.down();
    await page.mouse.move(x, row.y + row.height - over, { steps: 4 }); await page.mouse.up();
    await expect.poll(async () => Math.abs((await coordinatorPanel(page).boundingBox())!.y - (row.y + row.height - over))).toBeLessThanOrEqual(1);
  };
  await pullOver(row.height);
  await expect(said).toBeVisible();
  // Three quarters of the heading stand clear again: the count is read there, and nowhere else.
  await pullOver(Math.round(row.height / 4));
  await expect(said).toBeHidden();
});
