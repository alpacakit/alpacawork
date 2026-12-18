import { projectRows, questionRow } from './fixture/list-rows.ts';
import { patchTask } from './fixture/task-state.ts';
import { labelLayer } from './editor-surface.ts';
import { test, expect, open, keepShot, openAbout, settleMotion, writeCoordinator } from './fixtures.ts';
import type { Page } from '@playwright/test';
import { join } from 'node:path';
import { commandPost } from './command-post.ts';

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
  const grow = boxes.at(-2)!;
  for (const button of [previous(page), next(page)]) {
    expect(await button.evaluate(el => ({ width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height })))
      .toEqual({ width: grow.width, height: grow.height });
  }
}

async function keepHeaderShot(page: Page, name: string) {
  await keepShot(page, name);
  const shots = process.env.ALPACAWORK_SHOTS;
  if (shots) await head(page).screenshot({ path: join(shots, `${name}-header.png`) });
}

async function language(page: Page, origin: string, lang: 'en' | 'ja') {
  const { revision } = await (await page.request.get(origin + '/api/commands/settings/get')).json();
  const response = await commandPost(page.request, origin + '/api/commands/settings/set', {
    data: { key: 'language', value: lang, expectedRevision: revision },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

// The detail header lays out its controls according to the available width.
for (const [lang, width] of [['en', 1440]] as ['en' | 'ja', number][]) test.describe(`detail list steps ${lang} ${width}px`, () => {
  test.use({ locale: lang === 'ja' ? 'ja-JP' : 'en-US', viewport: { width, height: 900 }, isMobile: width < 700, hasTouch: width < 700 });
  test('drawn order, child rows, continuous steps, boundaries, Back/Forward, reload and header geometry', async ({ page, runtime }) => {
    await language(page, runtime.origin, lang);
    await open(page, runtime, '?agent=1&task=T112');
    // Snapshot the requested flat rows after the source task is drawn.
    await expect(page.locator('[data-row="T112"]')).toBeAttached();
    const order = await ids(page);
    expect(order).toContain('T11'); expect(order).toContain('T112');
    expect(order.indexOf('T112')).toBeGreaterThan(0);
    await shown(page, 'T112'); await fits(page, width);
    await expect(previous(page)).toHaveAccessibleName(lang === 'ja' ? '前のタスク' : 'Previous task');
    const separators = head(page).locator('[data-reader-path-separator]:visible');
    if (await separators.count()) {
      const separator = separators.last(), mark = (await separator.boundingBox())!;
      const ancestor = (await separator.locator('..').getByRole('button').first().boundingBox())!;
      const id = (await head(page).locator('[data-reader-task-id]').boundingBox())!;
      const left = mark.x - ancestor.x - ancestor.width, right = id.x - mark.x - mark.width;
      expect(left).toBeGreaterThanOrEqual(4);
      expect(Math.abs(left - right), 'breadcrumb separator has equal space on each side').toBeLessThanOrEqual(0.5);
      // Where an ancestor is only its ID, the same between what is read, not only the boxes, and a finger keeps its 44px.
      if (width < 700) {
        const step = await separator.locator('..').getByRole('button').first().evaluate(button => {
          const range = document.createRange(); range.selectNodeContents(button);
          const box = button.getBoundingClientRect(), y = (box.top + box.bottom) / 2;
          let press = 0;
          for (let x = box.left - 40; x <= box.right + 60; x += 0.5) {
            const found = document.elementFromPoint(x, y);
            if (found && (found === button || button.contains(found))) press += 0.5;
          }
          return { text: range.getBoundingClientRect().right, press };
        });
        expect(Math.abs(mark.x - step.text - right), 'an ancestor reads as far from the separator as the next ID').toBeLessThanOrEqual(0.5);
        expect(step.press, 'what a finger reaches on an ancestor').toBeGreaterThanOrEqual(44);
      }
    }
    const stationary = await stepBoxes(page);
    const headHeight = (await head(page).boundingBox())!.height;
    const back = page.locator('[data-history-back]');
    await expect(back).toBeDisabled();
    await keepShot(page, `detail-${lang}-${width}-before`);
    const to = order[order.indexOf('T112') - 1]!;
    await previous(page).click(); await shown(page, to); await fits(page, width);
    await expect(back).toBeEnabled();
    await expect(back).toHaveAccessibleName(lang === 'ja' ? '戻る' : 'Back');
    expect(await stepBoxes(page)).toEqual(stationary);
    expect((await head(page).boundingBox())!.height).toBe(headHeight);
    await keepShot(page, `detail-${lang}-${width}-after`);
    if (width < 700) await keepHeaderShot(page, `review3-${lang}-${width}-back`);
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
    await keepShot(page, `detail-${lang}-${width}-child`);
    at = 1;
    while (at < order.length - 1) { await next(page).click(); await shown(page, order[++at]!); }
    await expect(next(page)).toBeDisabled(); await fits(page, width);
    await keepShot(page, `detail-${lang}-${width}-last`);
    if (width < 700) {
      await head(page).locator('[data-reader-grow]').click(); await settleMotion(page);
      await expect(page.locator('[data-sheet]')).toHaveAttribute('data-whole', 'true');
      await fits(page, width);
      await previous(page).click(); await shown(page, order[order.length - 2]!);
      await expect(page.locator('[data-sheet]')).toHaveAttribute('data-whole', 'true');
    }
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
      await expect(page.locator('[data-desk-task-id]').getByText(id, { exact: true })).toBeVisible();
      await expect.poll(() => new URL(page.url()).searchParams.get('task')).toBe(id);
    }
    await expect.poll(() => tab(page)).toBe('about');
    await expect(page.locator('[data-task-about]:visible')).toBeVisible();
  };
  const expectHistory = async (page: Page, id: string) => {
    await shown(page, id);
    await expect.poll(() => tab(page)).toBeNull();
    await expect(phone ? reader(page).locator('[data-reader-entry="task"][aria-current="page"]')
      : page.locator('[data-inbox-tab="history"][aria-selected="true"]')).toBeVisible();
  };
  const close = (page: Page) => head(page).getByRole('button', { name: 'Close details' }).click();
  const back = async (page: Page) => {
    await page.locator('[data-history-back]').click();
  };
  const closeFromContext = async (page: Page, id: string) => {
    await page.keyboard.press('Escape');
    await expectHistory(page, id);
    if (phone) await page.keyboard.press('Escape');
    else await close(page);
    await expect(reader(page)).toHaveCount(0);
  };

  test('an open files tab shows a slow task refresh at the heading edge', async ({ page, runtime }) => {
    await open(page, runtime, '?agent=1&task=T114&tab=files');
    const files = page.locator('[data-widget-page="files"]:visible');
    await expect(files).toBeVisible();
    const heading = phone ? page.locator('[data-viewer-dock-grip]:visible')
      : page.locator('[data-desk-slot]').filter({ has: files }).locator('[data-inbox-tabbar]');
    const line = heading.locator('[data-reading-line="loading"]');
    const { task } = await (await page.request.get(runtime.origin + '/api/task/view?task=T114')).json();
    let releaseRead = () => {};
    const held = new Promise<void>(resolve => { releaseRead = resolve; });
    await page.route('**/api/task/view?task=T114', async route => {
      await held;
      await route.continue();
    });
    try {
      const changed = await commandPost(page.request, runtime.origin + '/api/commands/task/update', {
        data: { task: 'T114', title: 'Updated task with files open', expectedTaskHash: task.hash },
      });
      expect(changed.ok(), await changed.text()).toBe(true);
      await expect(line).toBeVisible();
      const [lineBox, headingBox] = await Promise.all([line.boundingBox(), heading.boundingBox()]);
      expect(Math.abs(lineBox!.y - headingBox!.y - headingBox!.height)).toBeLessThanOrEqual(1);
    } finally {
      releaseRead();
    }
    await expect(line).toHaveCount(0);
  });

  test('Context follows task selections while detail stays open, and each task remains one history step', async ({ page, runtime }) => {
    await open(page, runtime, '?agent=1');
    await row(page, 'T112').click();
    await shown(page, 'T112');
    await openAbout(reader(page));
    const order = await ids(page);
    const target = phone ? order[order.indexOf('T112') + 1]! : 'T113';
    if (phone) await next(page).click();
    else await row(page, target).click();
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
    await expectContext(page, 'T114');
  });

  test('closing detail resets the next opening but Forward restores the tab from history', async ({ page, runtime }) => {
    await open(page, runtime, '?agent=1');
    await row(page, 'T112').click();
    await openAbout(reader(page));
    if (!phone) {
      await back(page);
      await expectHistory(page, 'T112');
    }
    await close(page);
    await expect(reader(page)).toHaveCount(0);
    if (phone) {
      await page.locator('[data-bar-menu-trigger]').click();
      await page.locator('[data-bar-menu-search]').click();
    } else {
      const toggle = page.locator('[data-search-toggle]');
      if (await toggle.isVisible()) await toggle.click();
    }
    await page.getByRole('searchbox').fill('Invoice reconciliation');
    await page.locator('[data-result="T111"]').click();
    await expectHistory(page, 'T111');

    await openAbout(reader(page));
    await closeFromContext(page, 'T111');
    await page.goForward();
    await expectHistory(page, 'T111');
    await page.goForward();
    await expectContext(page, 'T111');

    // Returning from Context to History (browser Back on phone where same-task header Back is hidden; reader Back on desktop) and browser Forward restore the tabs.
    if (phone) await page.goBack();
    else await back(page);
    await expectHistory(page, 'T111');
    await page.goForward();
    await expectContext(page, 'T111');
    await closeFromContext(page, 'T111');
    await page.getByRole('searchbox').fill('Expense classification');
    await page.locator('[data-result="T113"]').click();
    await expectHistory(page, 'T113');
    await keepShot(page, `task-tab-reset-${width}`);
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

  test('is what closing a tab opened from it comes back to, after the next task opens', async ({ page, runtime }) => {
    await open(page, runtime, '?agent=1');
    await page.locator('[data-read="T112"]:visible').first().click();
    await shown(page, 'T112');
    const summary = reader(page).locator('[data-phone-switch]');
    await summary.click();
    await reader(page).locator('[data-inbox-widget="context"]').click();
    const context = reader(page).locator('[data-task-about]');
    await expect(context).toBeVisible();
    const order = await ids(page);
    await next(page).click();
    await shown(page, order[order.indexOf('T112') + 1]!);
    await expect(context).toBeVisible();
    await reader(page).locator('[data-inbox-tab="context"] [data-inbox-tab-close]').click();
    await expect(summary).toHaveAttribute('aria-current', 'page');
    await expect(reader(page).locator('[data-widget-right]')).toBeVisible();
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
