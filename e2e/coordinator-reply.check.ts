import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { labelLayer } from './editor-surface.ts';
import { test as base, expect, open, openCoordinator, writeCoordinator } from './fixtures.ts';
import { configureCoordinator, readyCoordinator, foldConversation } from './coordinator-fixture.ts';
import { start } from './server.ts';

const test = base.extend({ runtime: async ({}, use) => {
  const runtime = await start(undefined, configureCoordinator);
  try { await use(runtime); } finally { await runtime.stop(); }
} });
test.use({ isolated: true });

test('reply takes every Task label off the draft for good, keeping a project label, words, files and the caret', async ({ page, runtime }) => {
  // The person's case: a message sent with the open Task's label keeps that label in the input; replying is not to it.
  await open(page, runtime, '?agent=1&task=T111'); await openCoordinator(page);
  await readyCoordinator(page, runtime);
  const field = page.locator('[data-coordinator-card] [data-one-input]');
  const tasks = labelLayer(field).locator('[data-label=task]');
  await expect(tasks).toHaveCount(1);
  await writeCoordinator(page); await field.press('End'); await field.pressSequentially('markdown-answer');
  await page.locator('[data-coordinator-card] [data-ask-send]').click();
  const source = page.locator('[data-coordinator-turn=succeeded]').first();
  await expect(source).toBeVisible(); await expect(tasks).toHaveCount(1);
  await writeCoordinator(page); await field.press('End');
  await field.evaluate(node => (node as HTMLElement & { editor: { commands: { insertContent: (content: unknown) => boolean } } }).editor.commands.insertContent([
    { type: 'taskLabel', attrs: { id: 'T112', title: '' } }, { type: 'taskLabel', attrs: { id: 'P1', title: '' } }, { type: 'text', text: ' keep these words about T13' }]));
  await expect(tasks).toHaveCount(3);
  const kept = page.locator('[data-coordinator-card] [data-attachment="kept.txt"]');
  await page.locator('[data-coordinator-card] input[type=file]').setInputFiles({ name: 'kept.txt', mimeType: 'text/plain', buffer: Buffer.from('kept') });
  await expect(kept).toHaveAttribute('data-attachment-state', 'saved');
  // The answer replied to is the one pressed: its ID is read there, not from a later drawing of the conversation.
  const id = await source.locator('[data-reply-answer]').getAttribute('data-reply-answer');
  expect(id).toEqual(expect.any(String));
  await source.getByRole('button', { name: 'Reply to this message', exact: true }).click();
  await expect(labelLayer(field).locator('[data-label=reply]')).toHaveCount(1);
  await expect(tasks).toHaveText([/Accounting/]);
  await expect(field).toContainText('keep these words about T13'); await expect(field).toBeFocused();
  await expect(kept).toHaveAttribute('data-attachment-state', 'saved');
  await field.pressSequentially('!'); await expect(field).toContainText('keep these words about T13!');
  // The Task in view, or the next one opened, does not put its label back.
  await page.reload(); await openCoordinator(page);
  await open(page, runtime, '?agent=1&task=T113'); await openCoordinator(page);
  await expect(labelLayer(field).locator('[data-label=reply]')).toHaveCount(1);
  await expect(tasks).toHaveText([/Accounting/]);
  await expect(field).toContainText('keep these words about T13!');
  await expect(kept).toHaveAttribute('data-attachment-state', 'saved');
  // What is sent: the reply, the project's label, the words and the file; no Task recipient.
  const sent = page.waitForRequest(request => request.url().endsWith('/api/coordinator/messages') && request.method() === 'POST');
  await page.locator('[data-coordinator-card] [data-ask-send]').click(); const body = (await sent).postDataJSON();
  expect(body.replyTo).toBe(id); expect(body.text).toContain('P1'); expect(body.text).toContain('keep these words about T13!');
  expect(body.text).not.toMatch(/T11[123]/); expect(body.attachments).toHaveLength(1);
});
test('reply icon → document label → disclosure → send → explicit jump and return; reload and switching preserve the draft', async ({ page, runtime }) => {
  await open(page, runtime, '?agent=1'); await openCoordinator(page);
  await readyCoordinator(page, runtime);
  const field = page.locator('[data-coordinator-card] [data-one-input]');
  const send = page.locator('[data-coordinator-card] [data-ask-send]');
  await expect(field).toHaveAttribute('contenteditable', 'true');
  await field.fill('markdown-answer'); await send.click();
  const source = page.locator('[data-coordinator-turn=succeeded]').first();
  await expect(source).toBeVisible();
  await field.fill('Another source'); await send.click();
  await expect(page.locator('[data-coordinator-turn=succeeded]')).toHaveCount(2);
  const replyButton = source.getByRole('button', { name: 'Reply to this message', exact: true });
  await expect(replyButton).toBeVisible();
  const id = await replyButton.getAttribute('data-reply-answer');
  await replyButton.click();
  await expect(labelLayer(field).locator('[data-label=reply]')).toHaveCount(1);
  await expect(send).toBeDisabled();
  await replyButton.click(); await expect(labelLayer(field).locator('[data-label=reply]')).toHaveCount(1);
  // The label's × takes it out, as the screen's Task label's does; pressing the icon puts it back.
  await labelLayer(field).locator('[data-label=reply]').getByRole('button', { name: /^Remove Reply at/ }).click();
  await expect(labelLayer(field).locator('[data-label=reply]')).toHaveCount(0);
  await replyButton.click(); await expect(labelLayer(field).locator('[data-label=reply]')).toHaveCount(1);
  await labelLayer(field).locator('[data-label=reply] button[aria-haspopup]').click();
  const dialog = page.getByRole('dialog', { name: "Coordinator's reply", exact: true });
  await expect(dialog).toBeVisible(); await expect(dialog.locator('strong')).toContainText('T11');
  await expect(dialog.getByRole('button', { name: 'Remove', exact: true })).toBeVisible();
  await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(0);
  await field.press('End'); await field.pressSequentially('reply words');
  await page.locator('[data-reply-answer]').last().click();
  await expect(labelLayer(field).locator('[data-label=reply]')).toHaveCount(1); await expect(field).toContainText('reply words');
  await replyButton.click();
  await foldConversation(page);
  await expect(labelLayer(field).locator('[data-label=reply]')).toBeVisible();
  await expect(field).toContainText('reply words');
  await page.reload(); await openCoordinator(page);
  await expect(labelLayer(field).locator('[data-label=reply]')).toHaveCount(1); await expect(field).toContainText('reply words');
  // The outgoing HTTP reference is the Request ID, never parsed label text.
  const sent = page.waitForRequest(request => request.url().endsWith('/api/coordinator/messages') && request.method() === 'POST');
  await send.click(); const body = (await sent).postDataJSON(); expect(body.replyTo).toBe(id); expect(body.text).toBe('reply words');
  await expect(labelLayer(field).locator('[data-label=reply]')).toHaveCount(0);
  const message = page.locator(`[data-coordinator-message="${body.id}"]`);
  await expect(message).toHaveAttribute('data-coordinator-turn', 'succeeded');
  await expect(message.locator('[data-label=reply]')).toBeVisible();
  await message.locator('[data-label=reply] button[aria-haspopup]').click();
  await expect(message.locator('[data-label=reply]').getByRole('button', { name: /^Remove/ })).toHaveCount(0);
  await expect(dialog).toBeVisible(); await expect(dialog.getByRole('button', { name: 'Remove', exact: true })).toHaveCount(0);
  await expect(page.locator('[data-reply-return]')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Go to the original reply', exact: true }).click();
  await expect(page.locator('[data-reply-return]')).toBeVisible();
  // The ring is on the answer's words going there, and on the sent words coming back, not on the whole exchange.
  await expect(page.locator('[data-reply-flash]')).toHaveCount(1);
  await expect(source.locator('[data-ask-answer][data-reply-flash]')).toBeInViewport();
  await page.locator('[data-reply-return]').click(); await expect(page.locator('[data-reply-return]')).toHaveCount(0);
  await expect(message.locator(`[data-coordinator-origin="${body.id}"][data-reply-flash]`)).toBeInViewport();
  await expect(page.locator('[data-reply-flash]')).toHaveCount(1);
});
type Drawn = Record<'asked' | 'words' | 'waits', number>;
/** Where the last two messages are drawn, every frame (after the frame's own observers) as `act` moves them, until they stand. */
const drawnWhile = async (page: Page, act: () => Promise<unknown> | void) => {
  const drawn = page.evaluate(() => new Promise<Drawn[]>(resolve => {
    const [row, next] = [...document.querySelectorAll('[data-coordinator-message]')].slice(-2) as [Element, Element];
    const top = (element: Element | null) => element?.getBoundingClientRect().top ?? NaN, frames: Drawn[] = [], channel = new MessageChannel();
    let still = 0;
    const later = () => requestAnimationFrame(() => channel.port2.postMessage(0));
    channel.port1.onmessage = () => {
      const now = { asked: top(row.querySelector('[data-sent-message]')), words: top(row.querySelector('[data-working-words], [data-ask-answer]')), waits: top(next) }, last = frames.at(-1);
      still = last && JSON.stringify(last) === JSON.stringify(now) ? still + 1 : 0;
      frames.push(now);
      // Once it has moved, until it has stood for a while: a move drawn again starts right after the first.
      if (still < 60 || JSON.stringify(frames[0]) === JSON.stringify(now)) later(); else resolve(frames);
    };
    later();
  }));
  await act();
  return await drawn;
};
/** How far `key` went in all, and its longest step of one frame up and down. */
const way = (frames: Drawn[], key: keyof Drawn) => {
  const steps = frames.slice(1).map((frame, index) => frame[key] - frames[index]![key]);
  return { moved: frames.at(-1)![key] - frames[0]![key], up: -Math.min(0, ...steps), down: Math.max(0, ...steps) };
};
const area = (page: Page) => page.locator('[data-coordinator-panel] [data-card-scroll]');
/** A conversation of `earlier` exchanges, with `post` to send another. */
const conversationOf = async (page: Page, runtime: { root: string; origin: string }, earlier: number) => {
  await open(page, runtime as never, '?agent=1'); await openCoordinator(page);
  const { id } = (await (await page.request.get(`${runtime.origin}/api/coordinator`)).json()).conversation;
  const post = (text: string) => page.request.post(`${runtime.origin}/api/coordinator/messages`, { data: { conversationId: id, id: crypto.randomUUID(), text, attachments: [] } });
  for (let count = 1; count <= earlier; count++) { await post('markdown-answer'); await expect(page.locator('[data-ask-answer]')).toHaveCount(count); }
  return post;
};
/** A reply at work with its last words shown and another message waiting under it; `finish` ends it. */
const replyOverWaiting = async (page: Page, runtime: { root: string; origin: string }, earlier: number) => {
  const post = await conversationOf(page, runtime, earlier);
  const folder = join(runtime.root, 'say'), answer = 'It is ready.\n\nNothing else is left.';
  mkdirSync(folder); writeFileSync(join(runtime.root, 'answer.md'), answer);
  await post(`say:${folder}\nShow the attached sample.`);
  writeFileSync(join(folder, 'next'), answer); renameSync(join(folder, 'next'), join(folder, '1'));
  await expect(page.locator('[data-working-words]')).toContainText('Nothing else is left.');
  await post(`wait:${join(runtime.root, 'never')}`);
  await expect(page.locator('[data-coordinator-message]')).toHaveCount(earlier + 2);
  await page.waitForTimeout(600);
  return () => writeFileSync(join(folder, 'done'), '');
};
test('a reply that finishes over a waiting message goes up one way under what is read, and what waits stands still', async ({ page, runtime }) => {
  const finish = await replyOverWaiting(page, runtime, 4);
  await expect.poll(() => area(page).evaluate(each => each.scrollHeight - each.clientHeight - each.scrollTop)).toBeLessThan(2);
  const frames = await drawnWhile(page, finish);
  for (const key of ['asked', 'words'] as const) {
    const { moved, up, down } = way(frames, key);
    expect(-moved, key).toBeGreaterThan(20);
    expect(down, `${key} never comes back down`).toBeLessThan(1);
    expect(up, `${key} does not jump there`).toBeLessThan(-moved * 0.8);
  }
  const waits = way(frames, 'waits');
  expect(Math.max(waits.up, waits.down), 'the waiting message').toBeLessThan(1);
});
test('in a conversation shorter than its pane, what waits glides to its place as the reply over it finishes', async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1200, height: 1300 });
  const finish = await replyOverWaiting(page, runtime, 0);
  expect(await area(page).evaluate(each => each.scrollHeight - each.clientHeight)).toBeLessThan(1);
  const { moved, up, down } = way(await drawnWhile(page, finish), 'waits');
  expect(Math.abs(moved)).toBeGreaterThan(20);
  expect(Math.max(up, down), 'it does not jump there').toBeLessThan(Math.abs(moved) * 0.8);
  expect(Math.min(up, down), 'it goes one way').toBeLessThan(1);
});
const collapseOverLast = (page: Page) => page.locator('[data-coordinator-message]').nth(-2).locator('button[aria-expanded=true]').filter({ hasText: /collapse/i }).evaluate(button => (button as HTMLElement).click());
test('folding a message while reading further up moves what is under it once, one way', async ({ page, runtime }) => {
  await conversationOf(page, runtime, 5);
  await area(page).hover(); await page.mouse.wheel(0, 5000); await page.waitForTimeout(600);
  // The last message stays in sight at the foot, away from the end.
  await area(page).evaluate(each => { const last = [...each.querySelectorAll('[data-coordinator-message]')].at(-1)!; each.scrollTop -= each.getBoundingClientRect().bottom - last.getBoundingClientRect().top - 90; });
  await page.waitForTimeout(900);
  const { moved, down } = way(await drawnWhile(page, () => collapseOverLast(page)), 'waits');
  expect(-moved, 'what is under came up').toBeGreaterThan(50);
  expect(down, 'it never goes back down').toBeLessThan(1);
});
