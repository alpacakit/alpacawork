import { labelLayer } from './editor-surface.ts';
import { commandFetch as fetch } from '../tests/helpers/command-fetch.ts';
import { test as base, expect, openCoordinator, saveInboxWidths, settleMotion } from './fixtures.ts';
import { start, type Runtime } from './server.ts';
import { startFakeCoordinator, holdRefusedCoordinatorPosts, foldConversation } from './coordinator-fixture.ts';
import { patchTask, seedQuestion } from './fixture/task-state.ts';
import { decideValues } from '../tests/helpers/task-values.ts';

// A refused answer put aside for another card keeps one explicit way back after its question moved on.
// Browsing never revives that past turn; the person takes it back with the visible entrance, into an empty input.
const test = base.extend({ runtime: async ({}, use) => { const r = await start(undefined, startFakeCoordinator); try { await use(r); } finally { await r.stop(); } } });
// Its sends from the input are read leaving their cards: auto-swipe on.
test.use({ autoSwipe: true });
test.setTimeout(90_000);
async function post(r: Runtime, path: string, body: object) { const res = await fetch(r.origin + '/api/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); expect(res.status, await res.clone().text()).toBe(200); return res.json(); }
async function task(r: Runtime, p: string, title: string) {
  const { task } = await post(r, 'commands/task/new', { parent: p, title, values: decideValues(['色を選んでください', ['A 青', '青にする'], ['B 赤', '赤にする']]) });
  await post(r, 'commands/agent/assign', { task: task.id, role: 'responsible', profile: 'codex', expectedTaskHash: task.hash });
  patchTask(r.root, task.id, { state: 'doing' }); seedQuestion(r.root, task.id, { to: 'user' });
  return task.id as string;
}
const reader = (page: any) => page.locator('aside[data-reader-mode]');
const shown = (page: any) => reader(page).locator('header [data-reader-task-id]');
const input = (page: any) => page.locator('[data-one-input]');
const entrance = (page: any) => page.locator('[data-coordinator-take-back-parked]:visible');
const toast = (page: any, title: string) => page.locator('[data-toast]').filter({ hasText: title });
const conversation = async (page: any, r: Runtime) => (await (await page.request.get(r.origin + '/api/coordinator')).json()).conversation;
async function fold(page: any) { await foldConversation(page); if (await input(page).count()) await input(page).blur(); await settleMotion(page, reader(page)); }
async function ensureOpen(page: any) { if (!await page.locator('[data-coordinator-panel]').isVisible()) await openCoordinator(page); }
async function empty(page: any) { await ensureOpen(page); await input(page).focus(); await expect(input(page)).toBeFocused(); await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.press('Backspace'); }
async function goto(page: any, id: string) { await fold(page); await page.locator(`[data-read="${id}"]`).click(); await expect(shown(page)).toHaveText(id); await settleMotion(page, reader(page)); }
/** Everything in the folded row stands inside it, clear of the rest, with the entrance's words whole. */
const expectRowApart = (page: any) => expect.poll(() => page.locator('[data-coordinator-fold-row]').evaluate((line: HTMLElement) => {
  const row = line.getBoundingClientRect(), boxes = [...line.querySelectorAll('button')].map(button => button.getBoundingClientRect()).filter(box => box.width);
  return {
    opens: line.querySelector('[data-coordinator-expand]')!.getBoundingClientRect().width > 40,
    covered: boxes.some((a, i) => boxes.slice(i + 1).some(b => Math.min(a.right, b.right) > Math.max(a.left, b.left) && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top))),
    outside: boxes.some(box => box.left < row.left - 1 || box.right > row.right + 1),
    cut: [...line.querySelectorAll('[data-coordinator-take-back-parked] span')].some(span => span.scrollWidth > span.clientWidth + 1),
  };
})).toEqual({ opens: true, covered: false, outside: false, cut: false });
/** The open conversation's foot at a column width once its words have settled: how many lines, and where each button stands. */
const footAt = (page: any, left: number): Promise<{ lines: number; widths: string; drawn: string }> => page.evaluate(async (left: number) => {
  const key = 'alpacawork.inbox.leftWidth';
  localStorage.setItem(key, String(left)); dispatchEvent(new StorageEvent('storage', { key }));
  // Each step of words given up or taken back is measured again in the next frame.
  for (let frame = 0; frame < 5; frame += 1) await new Promise(done => requestAnimationFrame(done));
  const boxes = [...document.querySelectorAll('[data-coordinator-end] button')].map(button => button.getBoundingClientRect()).filter(box => box.width);
  return { lines: new Set(boxes.map(box => Math.round(box.top))).size, widths: boxes.map(box => Math.round(box.width)).join(), drawn: boxes.map(box => [box.left, box.top, box.width].map(Math.round).join()).join(' ') };
}, left);
/** The foot stands one way at each width, in its two lines at most (the ways back, the tools): narrowed to it, widened to
 * it, or opened there. A pixel at a time, since a width is wrong alone, between two right ones; opened only where the
 * words change. */
async function expectFootSettled(page: any, from: number, to: number) {
  const narrowed = new Map<number, Awaited<ReturnType<typeof footAt>>>(), wrong: string[] = [];
  const compare = (left: number, how: string, now: Awaited<ReturnType<typeof footAt>>) => { if (now.lines > 2 || now.drawn !== narrowed.get(left)!.drawn) wrong.push(`${left} ${how}: ${now.drawn} (narrowed: ${narrowed.get(left)!.drawn})`); };
  await footAt(page, 700);
  for (let left = to; left >= from; left -= 1) { narrowed.set(left, await footAt(page, left)); compare(left, 'narrowed', narrowed.get(left)!); }
  for (let left = from; left <= to; left += 1) compare(left, 'widened', await footAt(page, left));
  const turns = [...narrowed.keys()].filter(left => narrowed.has(left - 1) && narrowed.get(left)!.widths !== narrowed.get(left - 1)!.widths);
  expect(turns, 'the words change somewhere in these widths').not.toEqual([]);
  for (const left of turns.flatMap(turn => [turn - 1, turn, turn + 1])) {
    await footAt(page, left); await fold(page); await expect(page.locator('[data-coordinator-panel]')).toHaveCount(0); await ensureOpen(page);
    // Its growing into place, and not what goes on inside it (a fade that follows the scroll never ends).
    await page.locator('[data-coordinator-panel]').evaluate((panel: HTMLElement) => Promise.allSettled(panel.getAnimations().map(growing => growing.finished)));
    compare(left, 'opened', await footAt(page, left));
  }
  expect(wrong).toEqual([]);
  await page.evaluate(saveInboxWidths, { left: null });
}
/** How many stored drafts hold the words: the one saved original, never a copy. */
const copies = (page: any, words: string) => page.evaluate((w: string) => Object.values({ ...sessionStorage }).reduce((n, v) => n + (String(v).split(w).length - 1), 0), words);

for (const width of [1440]) test.describe(`${width}`, () => {
  test.use({ viewport: { width, height: width === 390 ? 844 : 900 }, hasTouch: width === 390, isMobile: width === 390, locale: 'ja-JP' });
  test('a refused answer put aside after its turn moved on comes back only through its entrance, once', async ({ page, runtime }) => {
    const p = (await post(runtime, 'commands/task/new', { kind: 'project', color: '#39659b', parent: 'none', title: '退避した回答' })).task.id;
    const a = await task(runtime, p, '請求書の確認'), b = await task(runtime, p, '経費の分類');
    const questions = new Map<string, string>();
    for (const id of [a, b]) {
      const response = await page.request.get(runtime.origin + '/api/task/view?task=' + id);
      expect(response.ok()).toBe(true);
      const question = (await response.json()).questions.find((item: any) => item.state === 'open');
      expect(question?.id).toEqual(expect.any(String));
      questions.set(id, question.id);
    }
    await page.goto(runtime.origin + `/?agent=1&project=${p}&task=${a}`); await expect(shown(page)).toHaveText(a);
    await openCoordinator(page);
    await expect.poll(async () => (await conversation(page, runtime)).busy, { timeout: 20_000 }).toBe(false);
    // A's answer and words are refused and taken back by its notice's Open.
    await fold(page); await reader(page).locator('[data-question="1"]').getByRole('button', { name: /A 青/ }).click();
    await ensureOpen(page); await input(page).press('End'); await page.keyboard.insertText('PARKED A ORIGINAL');
    // A reference promises delivery, not an AI Task write. Hold each delivery
    // until the next draft is ready, then let serve refuse it before admission.
    const admission = await holdRefusedCoordinatorPosts(page, runtime);
    const { held, refuse: releaseRefusal } = admission;
    try {
      await ensureOpen(page); await page.locator('[data-ask-send]').click();
      await expect(shown(page)).toHaveText(b);
      await expect.poll(() => held.length).toBe(1);
      expect(held[0]!.input.answers).toEqual([{ task: a, question: questions.get(a)! }]);
      expect(held[0]!.input.text).toContain('PARKED A ORIGINAL');
      const question = held[0]?.input.answers?.[0]?.question;
      if (!question) throw new Error(`Expected an answer question for ${a} in the first unaccepted coordinator POST`);
      expect((await conversation(page, runtime)).turns).toHaveLength(0);
      // Keep writing after each send so a refusal waits in its notice rather than restoring
      // automatically into the fresh input. Each notice then owns one real saved answer.
      await ensureOpen(page); await input(page).press('End'); await page.keyboard.insertText('Keep A in its refusal notice');
      await releaseRefusal(0);
      await expect(toast(page, '請求書の確認')).toHaveCount(1, { timeout: 20_000 });
      await empty(page); await fold(page);
      await reader(page).locator('[data-question="1"]').getByRole('button', { name: /B 赤/ }).click();
      await ensureOpen(page); await page.locator('[data-ask-send]').click();
      // B's send advances to A, while B remains in the input until admission is resolved.
      await expect(shown(page)).toHaveText(a); await ensureOpen(page);
      await expect(input(page)).not.toContainText('PARKED A ORIGINAL');
      await expect.poll(() => held.length).toBe(2);
      expect(held[1]!.input.answers).toEqual([{ task: b, question: questions.get(b)! }]);
      await releaseRefusal(1);
      await expect(toast(page, '経費の分類')).toHaveCount(1, { timeout: 20_000 });
      // Retention keeps B in the input until its refusal. Explicit Open A parks B before opening B parks A.
      await toast(page, '請求書の確認').getByRole('button', { name: '開く', exact: true }).click();
      await expect(shown(page)).toHaveText(a); await ensureOpen(page);
      await expect(input(page)).toContainText('PARKED A ORIGINAL');
      // B's own notice opens its Task and puts A's restored words aside.
      await toast(page, '経費の分類').getByRole('button', { name: '開く', exact: true }).click();
      await expect(shown(page)).toHaveText(b); await ensureOpen(page);
      await expect(input(page)).not.toContainText('PARKED A ORIGINAL');
      await expect.poll(() => copies(page, 'PARKED A ORIGINAL')).toBe(1);
      expect(held).toHaveLength(2);
      expect((await conversation(page, runtime)).turns).toHaveLength(0);
      admission.pass();
      // A's question is answered elsewhere: the saved answer belongs to a past turn.
      await post(runtime, 'commands/task/answer', { task: a, question, instruction: 'Answered elsewhere after park', opId: crypto.randomUUID() });
      await empty(page); await page.keyboard.insertText('Bの続きは不要'); await page.locator('[data-ask-send]').click();
      await expect.poll(async () => (await conversation(page, runtime)).turns.at(-1)?.status, { timeout: 30_000 }).toBe('succeeded');
      await goto(page, a); await ensureOpen(page); await page.waitForTimeout(400);
      // Browsing does not revive it; its entrance names the Task it belongs to.
      await expect(input(page)).not.toContainText('PARKED A ORIGINAL');
      await expect(entrance(page)).toHaveCount(1);
      await expect(entrance(page)).toContainText(a);
      await page.screenshot({ path: test.info().outputPath('entrance.png') });
      // Into words being written it does not go: those stay, and the reason is said.
      await empty(page); await page.keyboard.insertText('今の一般文');
      await entrance(page).click();
      await expect(page.locator('[data-toast]').filter({ hasText: '入力欄を空にすると戻せます' })).toHaveCount(1);
      await expect(input(page)).toContainText('今の一般文'); await expect(input(page)).not.toContainText('PARKED A ORIGINAL');
      expect(await copies(page, 'PARKED A ORIGINAL')).toBe(1);
      await page.screenshot({ path: test.info().outputPath('kept-writing.png') });
      await expectFootSettled(page, 284, 316);
      // Into an empty input it comes back once, with its answer, and the entrance is gone; folded, the same entrance
      // stands in the conversation's folded row.
      await empty(page); await fold(page);
      await expect(page.locator('[data-coordinator-panel]')).toHaveCount(0); await settleMotion(page, page.locator('[data-coordinator-fold-row]'));
      await expect(page.locator('[data-coordinator-fold-row] [data-coordinator-take-back-parked]')).toBeVisible();
      await page.screenshot({ path: test.info().outputPath('entrance-folded.png') });
      // On a computer's narrowest column, narrowed at once from a wide one, and as narrow as a phone, the entrance and the
      // way into the conversation still stand whole and nothing in the row covers anything else.
      await page.evaluate(saveInboxWidths, { left: 700 });
      await expect(page.locator('[data-coordinator-fold-row] [data-task-state] span')).toBeVisible();
      await expectRowApart(page);
      await page.evaluate(saveInboxWidths, { left: 276 });
      await expectRowApart(page);
      await page.screenshot({ path: test.info().outputPath('entrance-folded-narrow.png') });
      await page.evaluate(saveInboxWidths, { left: null });
      await page.setViewportSize({ width: 360, height: 800 });
      await expectRowApart(page);
      await page.screenshot({ path: test.info().outputPath('entrance-folded-phone.png') });
      await page.setViewportSize({ width, height: 900 }); await settleMotion(page, page.locator('[data-coordinator-fold-row]'));
      await entrance(page).click(); await ensureOpen(page);
      await expect(input(page)).toContainText('PARKED A ORIGINAL');
      expect(((await input(page).textContent()) ?? '').split('PARKED A ORIGINAL').length - 1).toBe(1);
      await expect(labelLayer(input(page)).locator('[data-label="answer"]')).toHaveCount(1);
      await expect(entrance(page)).toHaveCount(0);
      await expect.poll(() => copies(page, 'PARKED A ORIGINAL')).toBe(1);
      await page.screenshot({ path: test.info().outputPath('taken-back.png') });
    } finally {
      await admission.dispose();
    }
  });
});
