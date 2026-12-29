import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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
test('a reply that finishes over a waiting message goes up one way under what is read, and what waits stands still', async ({ page, runtime }) => {
  await open(page, runtime, '?agent=1'); await openCoordinator(page);
  const { id } = (await (await page.request.get(`${runtime.origin}/api/coordinator`)).json()).conversation;
  const post = (text: string) => page.request.post(`${runtime.origin}/api/coordinator/messages`, { data: { conversationId: id, id: crypto.randomUUID(), text, attachments: [] } });
  for (let count = 1; count <= 4; count++) { await post('markdown-answer'); await expect(page.locator('[data-ask-answer]')).toHaveCount(count); }
  const folder = join(runtime.root, 'say'), answer = 'It is ready.\n\nNothing else is left.';
  mkdirSync(folder); writeFileSync(join(runtime.root, 'answer.md'), answer);
  await post(`say:${folder}`);
  writeFileSync(join(folder, 'next'), answer); renameSync(join(folder, 'next'), join(folder, '1'));
  await expect(page.locator('[data-working-words]')).toContainText('Nothing else is left.');
  await post(`wait:${join(runtime.root, 'never')}`);
  await expect(page.locator('[data-coordinator-message]')).toHaveCount(6);
  const area = page.locator('[data-coordinator-panel] [data-card-scroll]');
  await expect.poll(() => area.evaluate(each => each.scrollHeight - each.clientHeight - each.scrollTop)).toBeLessThan(2);
  await page.waitForTimeout(600);
  // Every frame as it is drawn (after the frame's own observers), from before the answer until it stands.
  const drawn = page.evaluate(() => new Promise<{ asked: number; words: number; waits: number }[]>(resolve => {
    const [row, next] = [...document.querySelectorAll('[data-coordinator-message]')].slice(-2) as [Element, Element];
    const top = (element: Element) => element.getBoundingClientRect().top, frames: { asked: number; words: number; waits: number }[] = [], channel = new MessageChannel();
    let after = 0;
    const later = () => requestAnimationFrame(() => channel.port2.postMessage(0));
    channel.port1.onmessage = () => {
      frames.push({ asked: top(row.querySelector('[data-sent-message]')!), words: top(row.querySelector('[data-working-words], [data-ask-answer]')!), waits: top(next) });
      if (row.querySelector('[data-ask-answer]')) after++;
      if (after < 40) later(); else resolve(frames);
    };
    later();
  }));
  writeFileSync(join(folder, 'done'), '');
  const frames = await drawn, steps = (key: 'asked' | 'words' | 'waits') => frames.slice(1).map((frame, index) => frame[key] - frames[index]![key]);
  for (const key of ['asked', 'words'] as const) {
    const moved = frames[0]![key] - frames.at(-1)![key];
    expect(moved, key).toBeGreaterThan(20);
    expect(Math.max(...steps(key)), `${key} never comes back down`).toBeLessThan(1);
    expect(-Math.min(...steps(key)), `${key} does not jump there`).toBeLessThan(moved * 0.8);
  }
  expect(Math.max(...steps('waits').map(Math.abs)), 'the waiting message').toBeLessThan(1);
});
test('folding a message while reading further up moves what is under it once, one way', async ({ page, runtime }) => {
  await open(page, runtime, '?agent=1'); await openCoordinator(page);
  const { id } = (await (await page.request.get(`${runtime.origin}/api/coordinator`)).json()).conversation;
  for (let count = 1; count <= 5; count++) {
    await page.request.post(`${runtime.origin}/api/coordinator/messages`, { data: { conversationId: id, id: crypto.randomUUID(), text: 'markdown-answer', attachments: [] } });
    await expect(page.locator('[data-ask-answer]')).toHaveCount(count);
  }
  await page.locator('[data-coordinator-panel] [data-card-scroll]').hover();
  await page.mouse.wheel(0, 5000); await page.waitForTimeout(600);
  await page.mouse.wheel(0, -500); await page.waitForTimeout(900);
  // The rows under the one folded that stay in sight, every frame as it is drawn, until well after the fold has ended.
  const tops = await page.evaluate(() => new Promise<number[]>((resolve, reject) => {
    const area = document.querySelector('[data-coordinator-panel] [data-card-scroll]')!.getBoundingClientRect();
    const rows = [...document.querySelectorAll('[data-coordinator-message]')];
    const inSight = (element: Element) => { const box = element.getBoundingClientRect(); return box.top > area.top + 50 && box.bottom < area.bottom; };
    const folds = [...document.querySelectorAll<HTMLElement>('[data-coordinator-turn] button[aria-expanded=true]')].filter(button => /collapse/i.test(button.textContent ?? '') && inSight(button));
    const row = folds[0]?.closest('[data-coordinator-message]'), under = row && rows[rows.indexOf(row) + 1];
    if (!folds[0] || !under || under.getBoundingClientRect().top > area.bottom) { reject(new Error('nothing to fold over a message in sight')); return; }
    const frames: number[] = [], channel = new MessageChannel(), start = performance.now();
    const later = () => requestAnimationFrame(() => channel.port2.postMessage(0));
    channel.port1.onmessage = () => { frames.push(under.getBoundingClientRect().top); if (performance.now() - start < 1500) later(); else resolve(frames); };
    folds[0].click(); later();
  }));
  expect(tops[0]! - tops.at(-1)!, 'what is under came up').toBeGreaterThan(50);
  expect(Math.max(...tops.slice(1).map((top, index) => top - tops[index]!)), 'it never goes back down').toBeLessThan(1);
});
