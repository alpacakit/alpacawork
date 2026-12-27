import { writeFileSync } from 'node:fs';
import { commandPost } from './command-post.ts';
import { seedReview } from './fixture/task-state.ts';
import { seedTask } from './fixture/tasks.ts';
import { test, expect, open, saveInboxWidths, writeCoordinator } from './fixtures.ts';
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

// Folded over the input, the row holds its tools by the same rule: on a narrow computer pane they are marks and
// the row stays one line inside its width; as wide as their words, they say them.
test('folded over the input, the tools are marks where their words do not fit and stay inside the row', async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, runtime, '?agent=1');
  const listWidth = (width: number) => page.evaluate(saveInboxWidths, { left: width });
  await listWidth(340);
  await open(page, runtime, '?task=T112&agent=1');
  const row = page.locator('[data-coordinator-fold-row]'), state = row.locator('[data-task-state]');
  await expect(row.locator('[data-task-done]')).toBeVisible();
  await expect(state).toHaveText('');
  const inside = await row.evaluate(line => { const box = line.getBoundingClientRect();
    return [...line.querySelectorAll('button')].every(button => { const at = button.getBoundingClientRect(); return !at.width || at.left >= box.left - 1 && at.right <= box.right + 1 && at.height <= 40; }); });
  expect(inside).toBe(true);
  await listWidth(700);
  await open(page, runtime, '?task=T112&agent=1');
  await expect(state).toContainText('Change state');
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
        const inside = [...line.querySelectorAll('button')].every(each => { const at = each.getBoundingClientRect(); return !at.width || at.left >= box.left - 1 && at.right <= box.right + 1; });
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

// Beside the tools the rest of the sentence alone can be wider than the pill: the title is what stays, inside it.
test.describe('folded notice beside the tools', () => {
  test.use({ fixedTime: false, isMobile: true, hasTouch: true, viewport: { width: 320, height: 800 } });
  test('the notice of a created task names it inside the pill on a narrow phone', async ({ page, runtime }) => {
    configureCoordinator(runtime.root);
    const { revision } = await (await page.request.get(runtime.origin + '/api/commands/settings/get')).json();
    await commandPost(page.request, runtime.origin + '/api/commands/settings/set', { data: { key: 'language', value: 'ja', expectedRevision: revision } });
    await open(page, runtime, '?task=T112&agent=1');
    const { conversation } = await (await page.request.get(runtime.origin + '/api/coordinator')).json();
    const release = runtime.root + '/notice-release', message = crypto.randomUUID();
    try {
      await page.request.post(runtime.origin + '/api/coordinator/messages', { data: { conversationId: conversation.id, id: message, text: 'wait:' + release, attachments: [] } });
      await expect(page.locator('[data-coordinator-pill-state=running]')).toBeVisible({ timeout: 20000 });
      seedTask(runtime.root, 'P1', 'Compare the quarterly invoices with the ledger', {}, { kind: 'main', provider: 'screen', conversationId: conversation.id, message });
      const notice = page.locator('[data-coordinator-pill]').getByRole('status').filter({ hasText: 'Compare the quarterly' });
      await expect(notice).toBeVisible();
      const seen = await notice.evaluate(line => {
        const pill = line.closest('[data-coordinator-pill]')!.getBoundingClientRect(), title = line.querySelector('bdi')!;
        const right = (each: Element) => each.getBoundingClientRect().right;
        // What a second line holds is not seen.
        const inLine = [...line.querySelectorAll('span, bdi')].filter(each => each !== title && each.getBoundingClientRect().top < pill.bottom);
        return { past: Math.max(...inLine.map(right)) - pill.right, title: Math.min(right(title), right(title.parentElement!)) - title.getBoundingClientRect().left };
      });
      expect(seen.past).toBeLessThanOrEqual(0);
      expect(seen.title).toBeGreaterThan(40);
    } finally { writeFileSync(release, ''); }
  });
});

test.describe('phone task sheet', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 412, height: 915 } });

  test('the header close button closes the sheet without reporting', async ({ page, runtime }) => {
    await open(page, runtime, '?agent=1&task=T112');
    let sent = 0;
    await page.route(url => ['/api/commands/task/report', '/api/commands/task/decide'].includes(url.pathname),
      route => { sent++; return route.continue(); });
    const close = page.getByRole('button', { name: 'Close details', exact: true });
    await expect(page.locator('[data-coordinator-fold-row] [data-task-done]')).toBeVisible();
    await close.tap();
    await expect(page.locator('[data-reader-mode="sheet"]')).toHaveCount(0);
    await expect(page).not.toHaveURL(/task=T112/);
    expect(sent).toBe(0);
  });
});
