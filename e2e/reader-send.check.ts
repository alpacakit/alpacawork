import { labelLayer } from './editor-surface.ts';
import { swipeSubmittedAnswer } from './optimistic-reader-fixture.ts';
import { projectRows } from './fixture/list-rows.ts';
import { commandPost } from "./command-post.ts";
import { errors, type Page } from '@playwright/test';
import { test, expect, open, settleMotion, openCoordinator } from './fixtures.ts';
import { configureCoordinator, startFakeCoordinator, foldConversation } from './coordinator-fixture.ts';
import { patchTask, seedProgress, seedQuestion, seedReview } from './fixture/task-state.ts';
import { SAMPLE_PROJECT } from './fixture/sample.ts';
import type { Runtime } from './server.ts';
import { visibleReaderContentTop } from './fixtures.ts';
import { decideValues } from '../tests/helpers/task-values.ts';
import type { FieldItem, TaskValues } from '@alpacawork/contract';

// These interaction scenarios need independent rows, rather than hidden ordinary children.
test.use({ isolated: true, runtimePrepare: async ({}, use) => { await use(root => projectRows(root, ['T111'])); } });
const reader = (page: Page) => page.locator('aside[data-reader-mode]');
const shown = (page: Page) => reader(page).locator('header [data-reader-task-id]');
/** Start a report gesture on visible report content, below the title's vertical sheet grip. */
async function reportSwipeY(page: Page, x = 65, covered: number[][] = []) {
  await settleMotion(page, reader(page));
  const feed = (await reader(page).locator('[data-report-feed]').boundingBox())!;
  let y = Math.max(feed.y, await visibleReaderContentTop(reader(page))) + 20;
  // The report's start point also stays clear of the conversation and its entrance on a computer.
  for (const [top, bottom] of [...covered].sort((a, b) => a[0]! - b[0]!))
    if (y >= top! && y <= bottom!) y = bottom! + 20;
  const area = (await reader(page).locator('[data-reader-content]').boundingBox())!;
  expect(y).toBeLessThan(area.y + area.height);
  const hit = await page.evaluate(({ x, y }) => {
    const target = document.elementFromPoint(x, y);
    return { report: !!target?.closest('aside[data-reader-mode] [data-report-feed]'),
      blocked: !!target?.closest('[data-task-sheet-grab], input, textarea, select, [contenteditable], [data-image-slider]'),
      target: target?.outerHTML.slice(0, 300) };
  }, { x, y });
  expect(hit, `report swipe starts at ${x},${y}`).toMatchObject({ report: true, blocked: false });
  return y;
}

const field = (page: Page) => page.locator('[data-one-input]');
const card = (page: Page) => page.locator('[data-coordinator-card]');
test.use({ isolated: true });
test.describe.configure({ timeout: 90_000 });
// Its sends from the input are read leaving their cards: auto-swipe on.
test.use({ autoSwipe: true });
type Task = { id: string; hash: string; state: string };
const QUESTION = decideValues(['Which option', ['Option1 Send current input', 'Send to the coordinator'], ['Option2 Decide later', 'Hold it']]);
const TWO = decideValues(['Which option', ['Option1 Send current input', 'Send to the coordinator'], ['Option2 Decide later', 'Hold it']],
  ['Additional review', ['Option1 Proceed', 'Select it'], ['Option2 Later', 'Put on hold']]);
const poster = (page: Page, runtime: Runtime) => async (path: string, data: object) => {
  const response = await commandPost(page.request, runtime.origin + '/api/commands/' + path, { data });
  expect(response.ok(), await response.text()).toBe(true); return response.json();
};
const current = async (page: Page, runtime: Runtime, id: string): Promise<Task> =>
  (await (await page.request.get(runtime.origin + `/api/task/view?task=${id}`)).json()).task;
/**
 * A Task the user asks for under `parent`, with its responsible placed (its profile one the coordinator's config keeps):
 * at work, it asks the user its body's question (seedQuestion; a question keeps the state, so the Task is at work
 * first).
 */
async function asking(page: Page, runtime: Runtime, { parent, title, values, profile, description = 'Send the selected result to the coordinator.' }: { parent: string; title: string; values: TaskValues; profile: string; description?: string }) {
  const post = poster(page, runtime);
  const { task } = await post('task/new', { parent, title, values }) as { task: Task };
  await post('agent/assign', { task: task.id, role: 'responsible', profile, expectedTaskHash: task.hash });
  patchTask(runtime.root, task.id, { state: 'doing' });
  seedQuestion(runtime.root, task.id, { to: 'user', title: 'Please choose an option', description });
  return current(page, runtime, task.id);
}
/**
 * A question in the sample's project and, after it, a review of another Task's Run. The coordinator only answers (what is sent stays as it was), or (`acting`)
 * carries out what it is sent (fixture/fake-coordinator.mjs). `values`: the task's own decide value instead of the
 * one or two questions; `description`: what the question's report says (long, to read down).
 */
async function prepare(page: Page, runtime: Runtime, { count = 1, acting = false, values, description, choicesInView = false, title = 'Check swipe recovery' }: { count?: number; acting?: boolean; values?: TaskValues; description?: string; choicesInView?: boolean; title?: string } = {}) {
  if (acting) startFakeCoordinator(runtime.root); else configureCoordinator(runtime.root);
  const profile = acting ? 'codex' : 'fake';
  const task = await asking(page, runtime, { parent: SAMPLE_PROJECT.id, title, values: values ?? (count > 1 ? TWO : QUESTION), profile, description });
  const { task: next } = await poster(page, runtime)('task/new', { parent: SAMPLE_PROJECT.id, title: 'Next review card' }) as { task: Task };
  await poster(page, runtime)('agent/assign', { task: next.id, role: 'responsible', profile, expectedTaskHash: next.hash });
  seedReview(runtime.root, next.id, { title: 'Please review', description: 'Swipe left here to hold.' });
  const conversationRead = page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/coordinator' && response.request().method() === 'GET');
  await open(page, runtime, `?agent=1&task=${task.id}`);
  await expect(shown(page)).toHaveText(task.id);
  // The header comes from the tree before the separate frozen question and conversation reads. CDP gestures do
  // not wait for actionability: wait for the question and the ready input first.
  await expect(reader(page).locator('[data-question="1"] [role="group"]')).toBeVisible();
  const response = await conversationRead;
  expect(response.ok()).toBe(true); await response.finished();
  await expect(page.locator('[data-coordinator-write][aria-busy="false"]:visible, [data-one-input]:visible')).toBeVisible();
  await expect(reader(page).locator('[data-report-feed]')).toHaveAttribute('data-history-ready', 'true');
  if (choicesInView) {
    // Visibility does not establish an in-view case: the folded conversation can cover Other.
    const group = reader(page).locator('[data-question="1"] [role="group"]');
    await group.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await settleMotion(page, reader(page));
    await expect.poll(() => choicesAreClear(page)).toBe(true);
  }
  return { ...task, next: next.id };
}
/** Every choice is inside the readable area and 12px clear of actual overlays before an in-view gesture. */
async function choicesAreClear(page: Page) {
  return reader(page).locator('[data-question="1"] [role="group"]').evaluate(group => {
    const area = group.closest<HTMLElement>('[data-reader-content]')!, view = area.getBoundingClientRect();
    const top = Math.max(0, view.top + (Number.parseFloat(getComputedStyle(area).getPropertyValue('--reader-header-h')) || 0));
    const bottom = Math.min(innerHeight, view.bottom);
    const over = [...document.querySelectorAll('[data-coordinator-card] > *, [data-coordinator-capsule], [data-composer-frame], [data-coordinator-panel], [data-coordinator-pill], [data-toast]')]
      .map(element => element.getBoundingClientRect()).filter(box => box.width && box.height);
    const choices = [...group.children].map(element => element.getBoundingClientRect());
    return choices.length > 0 && choices.every(box => box.top >= top + 12 && box.bottom <= bottom - 12
      && over.every(other => other.right <= box.left || other.left >= box.right || other.bottom <= box.top - 12 || other.top >= box.bottom + 12));
  });
}
async function launch(page: Page) { await openCoordinator(page); await expect(field(page)).toHaveAttribute('contenteditable', 'true'); }
/**
 * Folds the conversation if it is open: the input stands folded at the screen's foot. A press on the list
 * behind it may have folded it already, and then its ⌄ is on its way out.
 */
async function fold(page: Page) {
  const button = page.locator('[data-coordinator-panel] [data-coordinator-fold]');
  if (!await page.locator('[data-coordinator-folded]').count()) {
    if (!await button.count()) await foldConversation(page);
    else try { await button.click({ timeout: 1_000 }); }
    catch (error) {
      // Press-away may remove the button between the check and the click. The same closed-state assertion below
      // must still pass; a conversation that stays open is a failure, including when the click timed out.
      if (!(error instanceof errors.TimeoutError)) throw error;
    }
  }
  await expect(page.locator('[data-coordinator-folded]')).toBeVisible();
}
async function words(page: Page) { await launch(page); await field(page).press('End'); await page.keyboard.insertText('Proceed with this option'); }
function gate() { let release!: () => void, reached!: () => void; return { wait: new Promise<void>(r => { release = r; }), entered: new Promise<void>(r => { reached = r; }), release: () => release(), reach: () => reached() }; }
// Through the real input and POST: one refused. One that takes its card, one that does not take it (another task named), what
// else takes a card, and that a receipt looks at no screen, are the same call in apps/web/tests/reader-send.test.tsx
// (another task and text without a task label…, a matching task…, held…, late acceptance…).
test('coordinator receipt: failure', async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const task = await prepare(page, runtime);
  await words(page);
  await reader(page).locator('[data-question="1"]').getByRole('button', { name: /Option1/ }).click();
  let sends = 0;
  page.on('request', request => { if (new URL(request.url()).pathname === '/api/coordinator/messages') sends++; });
  const pending = gate(), replied = gate();
  await page.route('**/api/coordinator/messages', async route => {
    pending.reach(); await pending.wait;
    try { await route.fulfill({ status: 409, json: { error: { code: 'conflict', message: 'refused', retry: 'fix' } } }); }
    finally { replied.reach(); }
  });
  await card(page).locator('[data-ask-send]').click(); await pending.entered;
  await field(page).press('ControlOrMeta+Enter'); expect(sends).toBe(1);
  await expect(shown(page)).not.toHaveText(task.id);
  const successor = await shown(page).textContent();
  pending.release(); await replied.entered;
  await expect(page.locator('[data-flying-card]')).toHaveCount(0);
  await expect(page.locator('[data-toast]').getByRole('button', { name: 'Open' })).toBeVisible();
  // Its receipt moves nothing: where the person went stays.
  await expect(shown(page)).toHaveText(successor!);
});

test.describe('phone report gestures', () => {
  // Native pointer timestamps must measure the finger, not the installed fixed clock or CDP delivery.
  test.use({ fixedTime: false, isMobile: true, hasTouch: true, viewport: { width: 412, height: 915 } });
  test('chosen right swipe sends the current words through the real queue and next card; left swipe holds', async ({ page, runtime }) => {
    // The coordinator answers; the left swipe uses the real direct report owner.
    const task = await prepare(page, runtime, { acting: true });
    await reader(page).locator('[data-question="1"]').getByRole('button', { name: /Option1/ }).click();
    // On a phone the choice leaves the input down; the person brings it up to add words.
    await expect(field(page)).toHaveCount(0);
    await page.locator('[data-coordinator-write]').click(); await expect(field(page)).toHaveAttribute('contenteditable', 'true');
    await field(page).press('End'); await page.keyboard.insertText(' Send the added instruction too'); await fold(page);
    await settleMotion(page, reader(page));
    const y = await reportSwipeY(page);
    // A release short of the stamp being whole sends nothing, even with an answer selected, however long the finger rested.
    let sent = 0; page.on('request', request => { if (request.url().endsWith('/api/coordinator/messages')) sent++; });
    await swipeSubmittedAnswer(page, { x: 75, y }, { x: 87, y }); expect(sent).toBe(0);
    const session = await page.context().newCDPSession(page);
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 65, y }] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 120, y }] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 175, y }] });
    await page.waitForTimeout(250);
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await session.detach(); await settleMotion(page, reader(page)); expect(sent).toBe(0);
    const response = page.waitForResponse(response => response.url().endsWith('/api/coordinator/messages'));
    await swipeSubmittedAnswer(page, { x: 65, y }, { x: 345, y });
    expect((await response).ok()).toBe(true); expect(sent).toBe(1);
    await expect(shown(page)).not.toHaveText(task.id);
    await page.locator('[data-coordinator-write]').click();
    await expect.poll(() => labelLayer(field(page)).locator('[data-label=task]').evaluateAll(elements => elements.map(element => element.querySelector('.tabular-nums')?.textContent)))
      .toEqual([await shown(page).textContent()]);
    await settleMotion(page, reader(page));
    await fold(page);
    const conversation = (await (await page.request.get(runtime.origin + '/api/coordinator')).json()).conversation;
    expect(conversation.turns.at(-1).ask).toContain(task.id); expect(conversation.turns.at(-1).ask).toContain('1-Option1'); expect(conversation.turns.at(-1).ask).toContain('Send the added instruction too');
    // Finish the right swipe's work before testing a different operation. Admission already moved the card, but
    // the coordinator may still be carrying that answer out; the next hold must not inherit that wait.
    const answerId = conversation.turns.at(-1).id;
    await expect.poll(async () => ((await (await page.request.get(runtime.origin + '/api/coordinator')).json()).conversation)
      .turns.find((turn: { id: string }) => turn.id === answerId)?.status, { timeout: 30_000 }).toBe('succeeded');
    const answered = (await (await page.request.get(runtime.origin + '/api/coordinator')).json()).conversation;
    expect(answered.turns.find((turn: { id: string }) => turn.id === answerId).result.writes)
      .toEqual(expect.arrayContaining([expect.objectContaining({ task: task.id, kind: 'answered' })]));
    // Policy also exposes legacy inconsistent sample reviews. Read this case's valid review before testing its hold;
    // the automatic next-card assertion above is independent of which sample row the attention order selects.
    // The task's sheet covers the list, so it is closed before the row is pressed.
    await reader(page).getByRole('button', { name: 'Close details' }).click();
    await page.locator(`[data-row="${task.next}"] [data-inbox-line-open]`).click();
    await expect(shown(page)).toHaveText(task.next);

    await settleMotion(page, reader(page));
    const nextId = await shown(page).textContent();
    const nextY = await reportSwipeY(page, 345);
    await swipeSubmittedAnswer(page, { x: 345, y: nextY }, { x: 65, y: nextY });
    await expect.poll(async () => (await current(page, runtime, nextId!)).state).toBe('held');
  });
});

test('answer spacing in History keeps the question and its choices anchored to the report', async ({ page, runtime }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const description = 'Check the proposed change.';
  const task = await prepare(page, runtime, { count: 2, description });
  // New entries may move the entire report, while this reads it too: compare the parts that stay inside it, in one frame.
  const positions = () => reader(page).evaluate((area, description) => {
    const box = (text: string) => [...area.querySelectorAll('[data-report-key] *')].find(each => !each.children.length && each.textContent === text)!;
    const top = box(description).getBoundingClientRect().top;
    const [choice, other] = ['Option1 Send current input', 'Option2 Decide later'].map(name => box(name).parentElement!.getBoundingClientRect());
    const [ask, next] = ['Which option', 'Additional review'].map(name => box(name).getBoundingClientRect());
    return { offsets: [ask!, choice!, next!].map(each => Math.round(each.top - top)), height: choice!.height,
      chosenWidth: choice!.width, otherWidth: other!.width };
  }, description);
  await settleMotion(page, reader(page));
  const { chosenWidth, ...waiting } = await positions();
  const { questions } = await (await page.request.get(runtime.origin + '/api/task/view?task=' + task.id)).json();
  await poster(page, runtime)('task/answer', { task: task.id, question: questions[0].id, instruction: '1-Option1 2-Option1' });
  await expect(reader(page).locator('[data-closed-question]')).toBeVisible();
  await settleMotion(page, reader(page));
  const { chosenWidth: answeredWidth, ...answered } = await positions();
  expect(answeredWidth).toBeGreaterThan(chosenWidth);
  expect(answered).toEqual(waiting);
});

test.describe('an answer sent from its card', () => {
  // History waits a time between two reads while the Task goes on; under a fixed clock that time never passes.
  test.use({ autoSwipe: false, fixedTime: false });
  for (const chosen of ['Option1', 'Stop']) test(`${chosen} keeps its check and place from the send until the question closes, when the Task is read late`, async ({ page, runtime }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    // The first question's choices stand one under another, the second's side by side.
    const [first] = TWO.decide as [FieldItem], [second] = decideValues(['Additional review', ['Option1 Proceed', ''], ['Option2 Later', '']]).decide as [FieldItem];
    await prepare(page, runtime, { values: { decide: [{ ...first, decide_stop: 'Drop this work' }, second] }, acting: true, choicesInView: true });
    const question = reader(page).locator('[data-question="1"]');
    await question.getByRole('button', { name: new RegExp(`^${chosen}`) }).click();
    await reader(page).locator('[data-question="2"]').getByRole('button', { name: /^Option1/ }).click();
    await launch(page);
    const held = gate();
    await page.route(url => url.pathname === '/api/task/view', async route => { await held.wait; await route.continue(); });
    // Each frame's look of both questions, kept when it differs from the frame before.
    await reader(page).evaluate(area => {
      const seen: { closed: boolean; checked: number; look: string }[] = [];
      Object.assign(window, { answerLooks: seen });
      const look = () => {
        const questions = [...area.querySelectorAll('[data-question]')];
        if (questions.length === 2) {
          const top = questions[0]!.getBoundingClientRect().top;
          const boxes = questions.flatMap(each => [...each.querySelector('[role=group]')!.children].map(choice => choice.firstElementChild!));
          const next = { closed: !!questions[0]!.closest('[data-closed-question]'), checked: boxes.filter(box => box.querySelector('.sr-only')).length,
            look: JSON.stringify([...questions, ...boxes].map(each => { const box = each.getBoundingClientRect(); return [box.width, box.height, box.left, box.top - top].map(Math.round); })) };
          if (JSON.stringify(next) !== JSON.stringify(seen.at(-1))) seen.push(next);
        }
        requestAnimationFrame(look);
      };
      look();
    });
    await card(page).locator('[data-ask-send]').click();
    await expect.poll(async () => (await (await page.request.get(runtime.origin + '/api/coordinator')).json()).conversation.turns.at(-1)?.result?.writes.length ?? 0,
      { timeout: 30_000 }).toBeGreaterThan(0);
    // The page has the result, and still draws the question open.
    await expect(page.locator('[data-coordinator-turn]').last()).toContainText('"ok":true');
    await expect(reader(page).locator('[data-waiting-report-actions]')).toBeVisible();
    held.release();
    await expect(reader(page).locator('[data-closed-question]')).toBeVisible();
    await settleMotion(page, reader(page));
    const looks = await page.evaluate(() => (window as unknown as { answerLooks: { closed: boolean; checked: number; look: string }[] }).answerLooks);
    const given = looks.slice(looks.findIndex(each => each.checked));
    expect([...new Set(given.map(each => each.checked))]).toEqual([2]);
    expect([...new Set(given.map(each => each.look))]).toHaveLength(1);
    expect(given.at(-1)!.closed).toBe(true);
    await expect(reader(page).locator('article:has([data-closed-question])')).not.toContainText('Expired');
  });
});

/** An answered question of the open Task, long enough to read down, over `older` reports, and where History stands on it. */
async function readAnswered(page: Page, runtime: Runtime, { older = 0 } = {}) {
  const description = Array.from({ length: 40 }, (_, at) => `Paragraph ${at + 1} of it.`).join('\n\n');
  const task = await prepare(page, runtime, { description, choicesInView: true });
  for (let at = 0; at < older; at++)
    seedProgress(runtime.root, task.id, { title: `Older report ${at + 1}`, description: 'Done before.', at: new Date(Date.parse('2026-01-01') + at * 60_000).toISOString() });
  const { questions } = await (await page.request.get(runtime.origin + '/api/task/view?task=' + task.id)).json();
  await poster(page, runtime)('task/answer', { task: task.id, question: questions[0].id, instruction: '1-Option1' });
  const key = `log:${task.id}:${questions[0].id}`;
  const question = reader(page).locator(`[data-report-key="${key}"]`);
  await expect(question.locator('[data-closed-question]')).toBeVisible();
  await settleMotion(page, reader(page));
  const area = reader(page).locator('[data-reader-content]');
  return {
    question,
    /** Reads on from `px` below the question's first line; past its end, from the end. */
    readFrom: async (px: number) => {
      // The phone's heading gives its own height back as the column moves, so where it stands is asked again.
      for (let turn = 0; turn < 3; turn++) {
        await question.evaluate((row, px) => {
          const area = row.closest('[data-reader-content]')!;
          area.scrollTop += row.getBoundingClientRect().top - area.getBoundingClientRect().top + px;
        }, px);
        await settleMotion(page, reader(page));
      }
    },
    /** The next report takes the place of the one that stands open, so the question folds. */
    goOn: () => seedProgress(runtime.root, task.id, { title: 'Going on with the answer', description: 'The work goes on.' }),
    folding: () => expect(question.locator('button[aria-expanded]').first()).toHaveAttribute('aria-expanded', 'false'),
    /** How far down the question starts, how much of that start is covered, and how much empty room is lent under the end. */
    place: () => area.evaluate((area, key) => {
      const row = area.querySelector(`[data-report-key="${key}"]`)!;
      const rowTop = row.getBoundingClientRect().top - area.getBoundingClientRect().top;
      const over = (Number.parseFloat(getComputedStyle(area).scrollPaddingTop) || 0) + (Number.parseFloat(getComputedStyle(row).scrollMarginTop) || 0);
      const { style } = area as HTMLElement, lent = style.getPropertyValue('--reader-scroll-floor');
      const top = area.scrollTop, height = area.scrollHeight;
      style.removeProperty('--reader-scroll-floor');
      const empty = height - area.scrollHeight;
      if (lent) style.setProperty('--reader-scroll-floor', lent);
      area.scrollTop = top;
      return { rowTop, covered: Math.max(0, Math.round(over - rowTop)), empty };
    }, key),
  };
}

for (const { width, height, from, motion = 'no-preference', older = 0 } of [
  { width: 1440, height: 900, from: 20 },
  { width: 1440, height: 900, from: 600 },
  { width: 1440, height: 900, from: 600, motion: 'reduce' },
  { width: 1440, height: 900, from: -120 },
  { width: 390, height: 844, from: -160 },
  { width: 390, height: 844, from: 600, older: 6 },
  { width: 360, height: 740, from: 45, older: 6 },
  { width: 1440, height: 900, from: 45, older: 40 },
  { width: 390, height: 844, from: 5000, motion: 'reduce' },
  { width: 360, height: 740, from: 5000 },
] as { width: number; height: number; from: number; motion?: 'reduce'; older?: number }[]) test(`a question folded while it is read from ${from}px leaves History at its start over no empty room (${width}x${height}, ${motion}, over ${older} reports)`, async ({ page, runtime }) => {
  await page.setViewportSize({ width, height });
  await page.emulateMedia({ reducedMotion: motion });
  const { readFrom, goOn, folding, place } = await readAnswered(page, runtime, { older });
  await readFrom(from);
  goOn();
  await folding();
  await settleMotion(page, reader(page));
  const after = await place();
  expect(after.covered, 'the folded question shows from its start').toBe(0);
  expect(after.empty, 'no empty room is left under the end').toBe(0);
});

for (const { width, height } of [{ width: 1440, height: 900 }, { width: 390, height: 844 }])
  test(`a question folded at once stays where it landed as the report over it loads (${width}x${height})`, async ({ page, runtime }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const { question, readFrom, goOn, folding, place } = await readAnswered(page, runtime, { older: 40 });
    await readFrom(1300);
    // A size observer is told after the frame's own work and before it is painted: where the row is really seen.
    const seen = await question.evaluateHandle(row => {
      const area = row.closest('[data-reader-content]')!, tick = document.body.appendChild(document.createElement('div')), tops: number[] = [];
      tick.style.cssText = 'position:fixed;left:-9px;height:1px;width:1px';
      new ResizeObserver(() => {
        const top = Math.round(row.getBoundingClientRect().top - area.getBoundingClientRect().top);
        if (tops.at(-1) !== top) tops.push(top);
      }).observe(tick);
      const next = () => { tick.style.width = tick.style.width === '1px' ? '2px' : '1px'; requestAnimationFrame(next); };
      next();
      return tops;
    });
    goOn();
    await folding();
    // The rows over it are read and drawn in turn, out of view: long enough for the last of them.
    await page.waitForTimeout(1500);
    const tops = await seen.jsonValue();
    expect(tops, `one move, from where it was read to where it landed: ${tops}`).toHaveLength(2);
    expect(await place()).toMatchObject({ covered: 0, empty: 0 });
  });

for (const { width, height } of [{ width: 1440, height: 900 }, { width: 390, height: 844 }])
  test(`History scrolled on while a question folds stays where it was scrolled to (${width}x${height})`, async ({ page, runtime }) => {
    await page.setViewportSize({ width, height });
    const { question, readFrom, goOn, folding, place } = await readAnswered(page, runtime, { older: 40 });
    await readFrom(600);
    const box = (await reader(page).locator('[data-reader-content]').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    goOn();
    await folding();
    await page.mouse.wheel(0, 1500);
    await settleMotion(page, reader(page));
    const rowHeight = await question.evaluate(row => row.getBoundingClientRect().height);
    expect((await place()).rowTop, 'the folded question stays scrolled past').toBeLessThan(-rowHeight);
  });

for (const late of [0, 80, 800]) test(`a question folded as Overview covers History ${late}ms later shows from its start on the way back`, async ({ page, runtime }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { question, readFrom, goOn, folding, place } = await readAnswered(page, runtime);
  await readFrom(215);
  goOn();
  await folding();
  await page.waitForTimeout(late);
  await page.getByText('Overview', { exact: true }).first().click();
  await expect(question).toBeHidden();
  await page.getByText('History', { exact: true }).first().click();
  await folding();
  await settleMotion(page, reader(page));
  const after = await place();
  expect(after.covered, 'the folded question shows from its start').toBe(0);
  expect(after.empty, 'no empty room is left under the end').toBe(0);
});

test('a question folded while Overview covers History shows from its start on the way back', async ({ page, runtime }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { question, readFrom, goOn, place } = await readAnswered(page, runtime);
  // Read from its first lines, what is left of the row once folded still reaches into the view.
  await readFrom(215);
  // Scrolled back a little, the phone shows its tabs again.
  await readFrom(150);
  await page.getByText('Overview', { exact: true }).first().click();
  await expect(question).toBeHidden();
  const arrived = page.waitForResponse(response => new URL(response.url()).pathname === '/api/task/history');
  goOn();
  await (await arrived).finished();
  await page.getByText('History', { exact: true }).first().click();
  await expect(question.locator('button[aria-expanded]').first()).toHaveAttribute('aria-expanded', 'false');
  await settleMotion(page, reader(page));
  const after = await place();
  expect(after.covered, 'the folded question shows from its start').toBe(0);
  expect(after.empty, 'no empty room is left under the end').toBe(0);
});
