import { writeFileSync } from 'node:fs';
import { commandPost } from './command-post.ts';
import { seedReview } from './fixture/task-state.ts';
import { test, expect, open, openCoordinator, settleMotion, writeCoordinator } from './fixtures.ts';
import { configureCoordinator, foldConversation } from './coordinator-fixture.ts';

// Done here really finishes T112: every test has a workspace of its own.
test.use({ isolated: true });
test.beforeEach(async ({ runtime }) => { seedReview(runtime.root, 'T112'); });

test('Done sends once without opening the form, and a second press while the reader leaves sends nothing', async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, runtime, '?task=T112');
  let release!: () => void, sent = 0;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/commands/task/decide', async route => { sent++; await gate; await route.continue(); });
  const done = page.locator('[data-task-action-slot] [data-task-done]');
  await done.click();
  await expect(page.getByRole('dialog', { name: 'Change the state of T112' })).toHaveCount(0);
  await page.locator('[data-task-done]:visible').first().click({ force: true }).catch(() => {});
  release();
  await expect.poll(() => sent).toBe(1);
  await page.waitForTimeout(500);
  expect(sent).toBe(1);
});

// In the conversation's foot on a computer the tools say their words where they all fit (narrower, they are marks:
// the next test, in its own window).
test('the conversation foot words its tools where they fit', async ({ page, runtime }) => {
  configureCoordinator(runtime.root);
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, runtime, '?agent=1');
  const { id } = (await (await page.request.get(`${runtime.origin}/api/coordinator`)).json()).conversation;
  expect((await page.request.post(`${runtime.origin}/api/coordinator/messages`, { data: { conversationId: id, id: crypto.randomUUID(), text: 'markdown-answer number 1', attachments: [] } })).ok()).toBe(true);
  await page.evaluate(() => localStorage.setItem('alpacawork.coordinatorFrame', JSON.stringify({ side: 'right', x: 16, edge: 'bottom', y: 12, width: 640, height: 400 })));
  await open(page, runtime, '?task=T112&agent=1');
  await openCoordinator(page);
  const foot = page.locator('[data-coordinator-end]'), state = foot.locator('[data-task-state]');
  await expect(foot.locator('[data-task-done]')).toBeVisible();
  await expect(state).toHaveText('Change state');
});

// In the conversation's own window the same: words while they fit, marks once it narrows.
test('in its own window the foot words its tools while they fit, and narrowed they are marks', async ({ page, runtime }) => {
  configureCoordinator(runtime.root);
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, runtime, '?agent=1');
  const { id } = (await (await page.request.get(`${runtime.origin}/api/coordinator`)).json()).conversation;
  expect((await page.request.post(`${runtime.origin}/api/coordinator/messages`, { data: { conversationId: id, id: crypto.randomUUID(), text: 'markdown-answer number 1', attachments: [] } })).ok()).toBe(true);
  await open(page, runtime, '?task=T112&agent=1');
  await openCoordinator(page);
  const opened = page.context().waitForEvent('page');
  await page.locator('[data-coordinator-pop-out]').click();
  const own = await opened;
  const state = own.locator('[data-coordinator-end] [data-task-state]');
  await expect(own.locator('[data-task-done]')).toBeVisible();
  await expect(state).toHaveText('Change state');
  // The window narrowed (its body, as a narrower window draws it): marks.
  await own.evaluate(() => { document.body.style.width = '260px'; });
  await expect(state).toHaveText('');
  await own.evaluate(() => { document.body.style.width = ''; });
  await expect(state).toHaveText('Change state');
});

// Folded over the input, the row holds its tools by the same rule: on a narrow computer pane they are marks and
// the row stays one line inside its width; as wide as their words, they say them.
test('folded over the input, the tools are marks where their words do not fit and stay inside the row', async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, runtime, '?agent=1');
  const frame = (width: number) => page.evaluate(w => localStorage.setItem('alpacawork.coordinatorFrame', JSON.stringify({ side: 'left', x: 16, edge: 'bottom', y: 12, width: w, height: 400 })), width);
  await frame(340);
  await open(page, runtime, '?task=T112&agent=1');
  const row = page.locator('[data-coordinator-fold-row]'), state = row.locator('[data-task-state]');
  await expect(row.locator('[data-task-done]')).toBeVisible();
  await expect(state).toHaveText('');
  const inside = await row.evaluate(line => { const box = line.getBoundingClientRect();
    return [...line.querySelectorAll('button')].every(button => { const at = button.getBoundingClientRect(); return !at.width || at.left >= box.left - 1 && at.right <= box.right + 1 && at.height <= 40; }); });
  expect(inside).toBe(true);
  await frame(700);
  await open(page, runtime, '?task=T112&agent=1');
  await expect(state).toHaveText('Change state');
});

// Behind work and other waiting messages, in a long language on a narrow phone, a message's grace keeps its Undo whole
// beside the tools, and only that word takes it back; the queue stands beside it again once it is taken back.
test.describe('folded grace beside the tools', () => {
  test.use({ fixedTime: false, writeGraceMs: 60000, isMobile: true, hasTouch: true, viewport: { width: 360, height: 800 } });
  test('the grace keeps Undo whole and the rest of the pill opens the conversation on a narrow phone', async ({ page, runtime }) => {
    configureCoordinator(runtime.root);
    const { revision } = await (await page.request.get(runtime.origin + '/api/commands/settings/get')).json();
    await commandPost(page.request, runtime.origin + '/api/commands/settings/set', { data: { key: 'language', value: 'pt-BR', expectedRevision: revision } });
    await open(page, runtime, '?task=T112&agent=1');
    const { conversation } = await (await page.request.get(runtime.origin + '/api/coordinator')).json();
    const release = runtime.root + '/grace-release';
    const post = (text: string) => page.request.post(runtime.origin + '/api/coordinator/messages', { data: { conversationId: conversation.id, id: crypto.randomUUID(), text, attachments: [] } });
    try {
      await post('wait:' + release); await post('Behind it');
      const row = page.locator('[data-coordinator-fold-row]'), queue = row.locator('[data-coordinator-queue-button]');
      await expect(queue).toBeVisible({ timeout: 20000 });
      await writeCoordinator(page);
      await page.locator('[data-one-input]').fill('Grace beside the tools');
      await page.locator('[data-ask-send]').click();
      const undo = row.locator('[data-coordinator-cancel-unsent]');
      await expect(undo).toHaveText('Desfazer');
      await expect(queue).toHaveCount(0);
      await expect(row.locator('[data-task-done]')).toBeVisible();
      expect(await undo.evaluate(button => {
        const line = button.closest('[data-coordinator-fold-row]')!, box = line.getBoundingClientRect();
        const inside = [...line.querySelectorAll('button')].every(each => { const at = each.getBoundingClientRect(); return at.left >= box.left - 1 && at.right <= box.right + 1; });
        const pill = button.closest('[data-coordinator-pill]')!.getBoundingClientRect(), tools = line.querySelector('[data-task-action-slot]')!.getBoundingClientRect();
        return inside && button.scrollWidth <= button.clientWidth && pill.right <= tools.left;
      })).toBe(true);
      // The rest of the pill opens the conversation and keeps the message, which is taken back there too.
      await row.locator('[data-coordinator-pill] [data-coordinator-expand]').click();
      await expect(page.locator('[data-coordinator-panel]')).toBeVisible();
      await expect(page.locator('[data-coordinator-local=waiting]')).toHaveCount(1);
      await foldConversation(page);
      await undo.click();
      await expect(page.locator('[data-one-input]')).toHaveText('Grace beside the tools');
      await expect(queue).toBeVisible();
    } finally { writeFileSync(release, ''); }
  });
});

// On a phone the sheet closes from over Done, under the thumb: apart from Done (each with its touch room), it closes
// the sheet as its × does and reports nothing.
test.describe('phone task sheet', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 412, height: 915 } });

  test('the ∨ over Done closes the sheet without reporting', async ({ page, runtime }) => {
    await open(page, runtime, '?agent=1&task=T112');
    let sent = 0;
    await page.route(url => ['/api/commands/task/report', '/api/commands/task/decide'].includes(url.pathname),
      route => { sent++; return route.continue(); });
    const close = page.locator('[data-coordinator-fold-row] [data-reader-sheet-close]'), done = page.locator('[data-coordinator-fold-row] [data-task-done]');
    await expect(done).toBeVisible();
    await settleMotion(page);
    const [over, under] = [(await close.boundingBox())!, (await done.boundingBox())!];
    // Its touch room runs 8px under it (conversationTool), so it stays clear of Done's.
    expect(over.y + over.height + 8).toBeLessThan(under.y);
    expect(Math.abs(over.x + over.width - (under.x + under.width))).toBeLessThanOrEqual(1);
    await close.tap();
    await expect(page.locator('[data-reader-mode="sheet"]')).toHaveCount(0);
    await expect(page).not.toHaveURL(/task=T112/);
    expect(sent).toBe(0);
  });
});
