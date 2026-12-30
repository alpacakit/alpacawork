import { projectRows, questionRow } from './fixture/list-rows.ts';
import { patchTask } from './fixture/task-state.ts';
import { labelLayer } from './editor-surface.ts';
import { test, expect, open, keepShot, openAbout, settleMotion, writeCoordinator } from './fixtures.ts';
import type { Page } from '@playwright/test';

// The parent is in an open section before its child, whose question exposes its own row.
test.use({ isolated: true, runtimePrepare: async ({}, use) => {
  await use(root => {
    patchTask(root, 'T11', { state: 'error' });
    questionRow(root, 'T112');
    projectRows(root, ['T114', 'T117']);
  });
} });

const reader = (page: Page) => page.locator('aside[data-reader-mode]:visible');
const head = (page: Page) => reader(page).locator('[data-reader-head-row]');
const ids = (page: Page) => page.locator('[data-row]').evaluateAll(rows => [...new Set(rows.map(row => row.getAttribute('data-row')!))]);
const shown = async (page: Page, id: string) => {
  await expect(head(page).locator('[data-reader-task-id]')).toHaveText(id);
  await expect.poll(() => new URL(page.url()).searchParams.get('task')).toBe(id);
  await settleMotion(page, undefined, true);
};
const previous = (page: Page) => head(page).locator('[data-list-previous]');
const next = (page: Page) => head(page).locator('[data-list-next]');
// Overlap checks alone missed a repeated press moving to another line.
const stepBoxes = async (page: Page) => ({ previous: await previous(page).boundingBox(), next: await next(page).boundingBox() });

async function fits(page: Page, width: number) {
  const controls = head(page).locator('[data-reader-task-id], [data-reader-task-id] + button, [data-list-pager] button, [data-reader-frame-buttons] button');
  const boxes = await controls.evaluateAll(els => els.map(el => {
    const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  }));
  for (const box of boxes) { expect(box.x).toBeGreaterThanOrEqual(0); expect(box.right).toBeLessThanOrEqual(width); }
  for (let i = 0; i < boxes.length; i++) for (const other of boxes.slice(i + 1)) {
    const box = boxes[i]!;
    expect(Math.min(box.right, other.right) - Math.max(box.x, other.x) > 1 && Math.min(box.bottom, other.bottom) - Math.max(box.y, other.y) > 1, 'header controls do not overlap').toBe(false);
  }
  // An element can fit its path and viewport while an outer row clips its text.
  // Measure the text itself and every clipping ancestor, rather than the element's padded box.
  const ink = await head(page).locator('[data-reader-task-id]').evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const text = [...range.getClientRects()].map(r => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom }));
    const clips = [];
    for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const style = getComputedStyle(ancestor), r = ancestor.getBoundingClientRect();
      const x = /^(clip|hidden|auto|scroll)$/.test(style.overflowX);
      const y = /^(clip|hidden|auto|scroll)$/.test(style.overflowY);
      if (x || y) clips.push({ name: ancestor.outerHTML.split('>')[0], x, y,
        left: r.left + ancestor.clientLeft, right: r.left + ancestor.clientLeft + ancestor.clientWidth,
        top: r.top + ancestor.clientTop, bottom: r.top + ancestor.clientTop + ancestor.clientHeight });
    }
    return { text, clips };
  });
  expect(ink.text.length).toBeGreaterThan(0);
  for (const clip of ink.clips) for (const text of ink.text) {
    if (clip.x) {
      expect(text.left, `ID text left inside ${clip.name}`).toBeGreaterThanOrEqual(clip.left - 0.5);
      expect(text.right, `ID text right inside ${clip.name}`).toBeLessThanOrEqual(clip.right + 0.5);
    }
    if (clip.y) {
      expect(text.top, `ID text top inside ${clip.name}`).toBeGreaterThanOrEqual(clip.top - 0.5);
      expect(text.bottom, `ID text bottom inside ${clip.name}`).toBeLessThanOrEqual(clip.bottom + 0.5);
    }
  }
}

// The detail header lays out its controls according to the available width.
test.describe('detail list steps', () => {
  test.use({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
  test('drawn order, child rows, continuous steps, boundaries, Back/Forward, reload and header geometry', async ({ page, runtime }) => {
    await open(page, runtime, '?agent=1&task=T112');
    // Snapshot the requested flat rows after the source task is drawn.
    await expect(page.locator('[data-row="T112"]')).toBeAttached();
    const order = await ids(page);
    expect(order).toContain('T11'); expect(order).toContain('T112');
    expect(order.indexOf('T112')).toBeGreaterThan(0);
    await shown(page, 'T112'); await fits(page, 1440);
    await expect(previous(page)).toHaveAccessibleName('Previous task');
    const stationary = await stepBoxes(page);
    const headHeight = (await head(page).boundingBox())!.height;
    const back = page.locator('[data-history-back]');
    // With nowhere to step, the header has no back button.
    await expect(back).toHaveCount(0);
    await keepShot(page, 'detail-before');
    const to = order[order.indexOf('T112') - 1]!;
    await previous(page).click(); await shown(page, to); await fits(page, 1440);
    await expect(back).toBeEnabled();
    await expect(back).toHaveAccessibleName('Back');
    expect(await stepBoxes(page)).toEqual(stationary);
    expect((await head(page).boundingBox())!.height).toBe(headHeight);
    await keepShot(page, 'detail-after');
    // A sideways trackpad swipe over the reader is the browser's Back.
    const reading = (await reader(page).locator('[data-reader-content]').boundingBox())!;
    await page.mouse.move(reading.x + reading.width / 2, reading.y + reading.height / 2);
    for (let step = 0; step < 6; step++) await page.mouse.wheel(-40, 0);
    await shown(page, 'T112');
    await page.goForward(); await shown(page, to);
    await page.reload(); await shown(page, to);
    // Every displayed child follows its predecessor, with no task-number sort or wrap.
    let at = order.indexOf(to);
    while (at > 0) { await previous(page).click(); await shown(page, order[--at]!); }
    await expect(previous(page)).toBeDisabled();
    await next(page).click(); await shown(page, order[1]!);
    await keepShot(page, 'detail-child');
    at = 1;
    while (at < order.length - 1) { await next(page).click(); await shown(page, order[++at]!); }
    await expect(next(page)).toBeDisabled(); await fits(page, 1440);
    await keepShot(page, 'detail-last');
  });
});

for (const width of [1440, 390]) test.describe(`task tabs at ${width}px`, () => {
  const phone = width === 390;
  test.use({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone });

  const row = (page: Page, id: string) => page.locator(`[data-read="${id}"]:visible`).first();
  const tab = (page: Page) => new URL(page.url()).searchParams.get('tab');
  const expectContext = async (page: Page, id: string) => {
    if (phone) await shown(page, id);
    else {
      await expect(page.locator('[data-desk-task-id]:visible').getByText(id, { exact: true })).toBeVisible();
      await expect.poll(() => new URL(page.url()).searchParams.get('task')).toBe(id);
    }
    await expect.poll(() => tab(page)).toBe('about');
    await expect(page.locator('[data-task-about]:visible')).toBeVisible();
  };
  // On the desk a task opened by name is at its History; a phone's panes go on to it.
  const expectOpened = async (page: Page, id: string) => {
    if (phone) return expectContext(page, id);
    await shown(page, id);
    await expect.poll(() => tab(page)).toBe(null);
    await expect(page.locator('[data-task-about]:visible')).toHaveCount(0);
  };
  const back = async (page: Page) => {
    await page.locator('[data-history-back]').click();
  };

  test('Context goes on to the next task while detail stays open, and each task remains one history step', async ({ page, runtime }) => {
    await open(page, runtime, '?agent=1');
    await row(page, 'T112').click();
    await shown(page, 'T112');
    await openAbout(reader(page));
    const order = await ids(page);
    const target = order[order.indexOf('T112') + 1]!;
    await page.locator('[data-list-next]:visible').first().click();
    await expectContext(page, target);
    await keepShot(page, `task-tab-context-${width}`);
    await page.goBack();
    await expectContext(page, 'T112');
    await page.goForward();
    await expectContext(page, target);
    await back(page);
    await expectContext(page, 'T112');
    await page.reload();
    await expectContext(page, 'T112');
    // The service worker delivers a notification click to the already open page.
    await page.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', {
      data: { type: 'open-task', task: 'T114' },
    })));
    await expectOpened(page, 'T114');
    if (phone) return;
    await page.goBack();
    await expectContext(page, 'T112');
    await row(page, 'T113').click();
    await expectOpened(page, 'T113');
    await page.goBack();
    await expectContext(page, 'T112');
  });
});

// The phone sheet's summary is a tab of its own beside History, kept as the panes are when the next task opens.
test.describe('summary tab on a phone', () => {
  test.use({ viewport: { width: 390, height: 900 }, isMobile: true, hasTouch: true });

  test('stays chosen when the next task opens and on Back', async ({ page, runtime }) => {
    await open(page, runtime, '?agent=1');
    await page.locator('[data-read="T112"]:visible').first().click();
    await shown(page, 'T112');
    const summary = reader(page).locator('[data-phone-switch]');
    await summary.click();
    await expect(summary).toHaveAttribute('aria-current', 'page');
    const order = await ids(page);
    await next(page).click();
    await shown(page, order[order.indexOf('T112') + 1]!);
    await expect(summary).toHaveAttribute('aria-current', 'page');
    await expect(reader(page).locator('[data-widget-right]')).toBeVisible();
    await page.goBack();
    await shown(page, 'T112');
    await expect(summary).toHaveAttribute('aria-current', 'page');
  });

  test('is what putting away a tab opened from it comes back to, after the next task opens', async ({ page, runtime }) => {
    await open(page, runtime, '?agent=1');
    await page.locator('[data-read="T112"]:visible').first().click();
    await shown(page, 'T112');
    const summary = reader(page).locator('[data-phone-switch]');
    await summary.click();
    await reader(page).locator('[data-inbox-widget="context"]').click();
    const context = page.locator('[data-task-about]:visible');
    await expect(context).toBeVisible();
    const order = await ids(page);
    await next(page).click();
    await shown(page, order[order.indexOf('T112') + 1]!);
    await expect(context).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(summary).toHaveAttribute('aria-current', 'page');
    await expect(reader(page).locator('[data-widget-right]')).toBeVisible();

    // A card that tells of one thing is a target down to its edge. In a card of rows only the rows are.
    const footIsPressed = async (key: string) => {
      const card = reader(page).locator(`[data-inbox-widget="${key}"]`);
      await card.evaluate(element => element.scrollIntoView({ block: 'center' }));
      await settleMotion(page, reader(page), true);
      return card.evaluate(element => {
        const { x, width, bottom } = element.getBoundingClientRect();
        const hit = document.elementFromPoint(x + width / 2, bottom - 2);
        return element.contains(hit?.closest('button') ?? null);
      });
    };
    expect(await footIsPressed('policy')).toBe(true);
    expect(await footIsPressed('changes')).toBe(false);
  });
});

test.use({ isolated: true });

test('viewing steps preserve the explicit task/answer draft and reply metadata without sending anything', async ({ page, runtime }) => {
  const conversation = (await (await page.request.get(`${runtime.origin}/api/coordinator`)).json()).conversation;
  await page.addInitScript(({ root, conversationId }) => {
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [
      { type: 'taskLabel', attrs: { id: 'T111', title: 'Explicit task', auto: false } },
      { type: 'answerLabel', attrs: { task: 'T111', question: 'Ldraft', n: '1', name: 'Keep this choice', answer: 'Option1' } },
      { type: 'text', text: ' Keep this unsent message.' },
    ] }] };
    sessionStorage.setItem('alpacawork-input-drafts-v11', JSON.stringify({ version: 6, entries: {
      [JSON.stringify([root, 'coordinator', conversationId])]: { status: 'editing', values: {
        doc: JSON.stringify(doc), requestId: 'retained-request', context: 'T112', replyTo: 'retained-reply',
      } },
    } }));
  }, { root: runtime.root, conversationId: conversation.id });
  const writes: string[] = [];
  page.on('request', request => { if (request.method() === 'POST' && /\/api\/(?:coordinator\/messages|task\/(?:report|request|update))/.test(request.url())) writes.push(request.url()); });
  await open(page, runtime, '?agent=1&task=T112');
  await writeCoordinator(page);
  const field = page.locator('[data-one-input]');
  await expect(field).toContainText('Keep this unsent message.');
  const kept = async () => page.evaluate(() => {
    const entries = JSON.parse(sessionStorage.getItem('alpacawork-input-drafts-v11')!).entries;
    const values = (Object.values(entries) as { values: Record<string, string> }[]).find(entry => entry.values.requestId === 'retained-request')!.values;
    const doc = JSON.parse(values.doc!);
    // The automatic viewing badge may be replaced; explicit content must survive unchanged.
    const content = doc.content.flatMap((block: { content?: any[] }) => block.content ?? []).filter((node: any) => !node.attrs?.auto);
    return { content, replyTo: values.replyTo, requestId: values.requestId };
  });
  const before = await kept();
  await previous(page).click();
  await expect(head(page).locator('[data-reader-task-id]')).not.toHaveText('T112');
  await next(page).click(); await shown(page, 'T112');
  expect(await kept()).toEqual(before);
  expect(writes).toEqual([]);
  // On a computer a step press takes the coordinator down no more than any other press: read once the steps'
  // motion is over, the input is still up with what is in it, and nothing has to bring it up again.
  await settleMotion(page);
  await expect(field).toBeVisible();
  await expect(page.locator('[data-coordinator-write]')).toHaveCount(0);
  await expect(field).toContainText('Keep this unsent message.');
  await expect(labelLayer(field).locator('[data-label="task"]:not([data-auto])')).toContainText('T111');
  await expect(labelLayer(field).locator('[data-label="answer"]')).toHaveAttribute('data-answer-question', 'Ldraft');
  await expect(labelLayer(field).locator('[data-label="answer"]')).toHaveAttribute('data-answer-answer', 'Option1');
  await keepShot(page, 'detail-draft-preserved');
});
