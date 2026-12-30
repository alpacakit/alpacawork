
import { test, expect, open, openCoordinator, writeCoordinator, saveInboxWidths, settleMotion as settled } from './fixtures.ts';
import { configureCoordinator, readyCoordinator } from './coordinator-fixture.ts';
import { patchTask, seedQuestion } from './fixture/task-state.ts';
import { decideValues } from '../tests/helpers/task-values.ts';

// On a computer the coordinator floats at the foot with no ground of its own round it (what scrolls shows round it,
// and a press there reaches it); on a phone it stands on the foot's ground from its top down; reading the list under it leaves the input up; sending with the keys from the input does
// not make the line it goes back to show a keyboard's focus.
test.use({ isolated: true });

test('on a screen lower than the list, its last row still scrolls clear of the input and takes a press', async ({ page, runtime }) => {
  configureCoordinator(runtime.root);
  await page.setViewportSize({ width: 412, height: 240 });
  await open(page, runtime);
  const list = page.locator('[data-inbox-list-scroll]');
  const others = list.locator('[data-inbox-mode-bar] [data-seg="other"]');
  await writeCoordinator(page); await settled(page);
  await others.click();
  await expect(page.locator('[data-history-back]')).toBeInViewport();
  // A press outside the input puts it down, so bring it back before checking the last row's clearance.
  await writeCoordinator(page); await settled(page);
  const end = await list.evaluate(list => {
    list.scrollTop = list.scrollHeight;
    const row = [...list.querySelectorAll<HTMLElement>('[data-row]')].at(-1)!, box = row.getBoundingClientRect();
    const input = document.querySelector('[data-composer-frame]')!.getBoundingClientRect();
    const x = box.left + 40, y = box.top + box.height / 2;
    return { list: list.getBoundingClientRect().bottom, bottom: box.bottom, input: input.top,
      x, y, task: row.dataset.row, pressed: row.contains(document.elementFromPoint(x, y)) };
  });
  expect(end.list).toBeLessThanOrEqual(240);
  expect(end.bottom).toBeLessThanOrEqual(end.input);
  expect(end.pressed, JSON.stringify(end)).toBe(true);
  await page.mouse.click(end.x, end.y);
  await expect(page.locator('aside[data-reader-mode] [data-reader-task-id]')).toHaveText(end.task!);
});

test('the phone composer and saved sheet height follow a visual viewport change', async ({ page, runtime }) => {
  configureCoordinator(runtime.root);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('alpacawork.coordinatorExtent', '422'));
  await open(page, runtime);
  await openCoordinator(page);
  await writeCoordinator(page);
  const input = page.locator('[data-one-input]');
  const send = page.locator('[data-ask-send]');
  await input.fill('Keep this draft within reach');
  await settled(page);
  await expect(send).toBeEnabled();
  const original = (await send.boundingBox())!.y;
  const sheet = page.locator('[data-coordinator-panel]');
  const sheetHeight = async () => (await sheet.boundingBox())!.height;
  const savedHeight = await sheetHeight();
  // The simulated keyboard takes 330px without changing the phone layout's height.
  const moveViewport = (offsetTop: number, height: number, event: 'scroll' | 'resize') =>
    page.evaluate(({ offsetTop, height, event }) => {
      const viewport = window.visualViewport!;
      Object.defineProperty(viewport, 'height', { configurable: true, value: height });
      Object.defineProperty(viewport, 'offsetTop', { configurable: true, value: offsetTop });
      viewport.dispatchEvent(new Event(event));
    }, { offsetTop, height, event });
  const expectAtFoot = async (offset: number) => {
    await expect.poll(async () => (await send.boundingBox())!.y).toBeCloseTo(original - offset, 0);
    const box = (await input.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(844 - offset);
    await send.click({ trial: true });
  };

  await moveViewport(0, 514, 'resize');
  await expectAtFoot(330);
  await expect.poll(sheetHeight).toBeCloseTo(savedHeight, 0);
  await moveViewport(75, 514, 'scroll');
  await expectAtFoot(255);
  await sheet.getByRole('separator').press('ArrowUp');
  const resized = savedHeight + 24;
  await expect.poll(sheetHeight).toBeCloseTo(resized, 0);
  await moveViewport(0, 844, 'resize');
  await expectAtFoot(0);
  await expect.poll(sheetHeight).toBeCloseTo(resized, 0);
  await expect(input).toHaveText('Keep this draft within reach');
});

// The open conversation's foot has what closes it at its left, on a phone and on a computer; pressed, the conversation
// closes as it does any other way and the input stays. A computer has its maximize beside it, a phone has none.
test('the conversation closes from its foot; only a computer has a maximize, beside it', async ({ page, runtime }) => {
  configureCoordinator(runtime.root);
  await readyCoordinator(page, runtime);
  await page.setViewportSize({ width: 412, height: 915 });
  await open(page, runtime);
  await writeCoordinator(page);
  await openCoordinator(page);
  const phone = page.locator('[data-coordinator-phone]');
  await settled(page);
  await expect(phone.locator('[data-coordinator-maximize]')).toHaveCount(0);
  await phone.locator('[data-coordinator-pane-controls] [data-coordinator-fold]').click();
  await expect(page.locator('[data-coordinator-panel]')).toHaveCount(0);
  await expect(page.locator('[data-one-input]')).toBeVisible();

  await page.setViewportSize({ width: 1280, height: 900 });
  await openCoordinator(page);
  await expect(page.locator('[data-coordinator-phone]')).toHaveCount(0);
  // On a computer the pane's own controls stand together at the left of its foot, and its head keeps no room for any.
  const head = page.locator('[data-coordinator-panel] [data-coordinator-panel-head]');
  const maximize = page.locator('[data-coordinator-panel] [data-coordinator-maximize]');
  await expect(maximize).toBeVisible();
  const close = page.locator('[data-coordinator-panel] [data-coordinator-fold]');
  await expect(close).toHaveCount(1);
  await settled(page);
  const [closeBox, maximizeBox, latestBox] = await Promise.all([close, maximize, page.locator('[data-coordinator-to-latest]')].map(part => part.boundingBox()));
  expect(maximizeBox!.y).toBe(closeBox!.y);
  expect(closeBox!.x + closeBox!.width).toBeLessThanOrEqual(maximizeBox!.x);
  expect(maximizeBox!.x + maximizeBox!.width).toBeLessThanOrEqual(latestBox!.x);
  expect(await head.evaluate(element => (element as HTMLElement).offsetHeight)).toBe(0);
  // Maximized, the same button names the way back, and pressing it brings the first height back.
  const height = () => page.locator('[data-coordinator-panel]').evaluate(element => (element as HTMLElement).offsetHeight);
  await settled(page);
  const first = await height(), name = (await maximize.getAttribute('aria-label'))!;
  await maximize.click();
  await expect(maximize).not.toHaveAttribute('aria-label', name);
  expect(await height()).toBeGreaterThan(first);
  // The pane grows from its foot, so the button is still under the pointer that pressed it.
  await settled(page);
  expect(await maximize.boundingBox()).toEqual(maximizeBox);
  await maximize.click();
  await expect(maximize).toHaveAttribute('aria-label', name);
  expect(await height()).toBe(first);
  await close.click();
  await expect(close).toHaveCount(0);
  await expect(page.locator('[data-one-input]')).toBeVisible();

  // On a phone the task sheet leaves the list in reach and the conversation can still open.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${runtime.origin}/?task=T111`);
  await expect(page.locator('aside[data-reader-mode]')).toBeVisible();
  await expect(page.locator('[data-inbox-task-list]')).toBeInViewport();
  await openCoordinator(page);
  const fold = phone.locator('[data-coordinator-pane-controls] [data-coordinator-fold]');
  await expect(fold).toBeInViewport();
  // With the keyboard up, what closes it stands with the task's own tools as one set: one size, one gap.
  await settled(page);
  await page.evaluate(() => document.documentElement.setAttribute('data-keyboard-up', ''));
  await expect(phone.locator('[data-keyboard-close]')).toBeVisible();
  const tools = await phone.locator('[data-coordinator-end]').evaluate(row => [...row.querySelectorAll('[data-task-action-slot] button, [data-keyboard-close]')]
    .map(tool => tool.getBoundingClientRect()).map(({ left, right, width }) => ({ left, right, width })));
  expect(tools.length).toBeGreaterThan(1);
  for (const [at, tool] of tools.slice(1).entries()) {
    expect(tool.width).toBeCloseTo(tools[0]!.width, 0);
    expect(tool.left - tools[at]!.right).toBeCloseTo(8, 0);
  }
  await page.evaluate(() => document.documentElement.removeAttribute('data-keyboard-up'));
  await fold.click();
  await expect(phone).toHaveCount(0);
});

// Done keeps its words while a question waits. It gives them up to what closes the keyboard where the row cannot hold
// both, and has them back once the keyboard has gone.
test('Done has its words back on a phone once the keyboard has gone', async ({ page, runtime }) => {
  configureCoordinator(runtime.root);
  patchTask(runtime.root, 'T112', { state: 'doing', values: decideValues(['Approach', ['Proceed', 'Now'], ['Wait', 'Later']]) });
  seedQuestion(runtime.root, 'T112', { to: 'user' });
  await page.setViewportSize({ width: 412, height: 844 });
  await open(page, runtime, '?agent=1&task=T112');
  await openCoordinator(page); await settled(page);
  const words = page.locator('[data-coordinator-end] [data-task-done] span');
  await expect(words).toBeVisible();
  await page.evaluate(() => document.documentElement.setAttribute('data-keyboard-up', ''));
  await expect(words).toHaveCount(0);
  await page.evaluate(() => document.documentElement.removeAttribute('data-keyboard-up'));
  await expect(words).toBeVisible();
});

// Narrowed at once from room for every word to room for marks alone, the foot's tools give up their words step by step
// until nothing there covers anything else: Done, which keeps its words longest, too.
test.describe('in a language whose Done is long', () => {
  test.use({ locale: 'ja-JP' });
  test('a conversation narrowed at once keeps the tools of its foot apart', async ({ page, runtime }) => {
    configureCoordinator(runtime.root);
    patchTask(runtime.root, 'T112', { state: 'doing', values: decideValues(['Approach', ['Proceed', 'Now'], ['Wait', 'Later']]) });
    seedQuestion(runtime.root, 'T112', { to: 'user' });
    await page.setViewportSize({ width: 2200, height: 900 });
    await open(page, runtime, '?agent=1&task=T112');
    await openCoordinator(page); await settled(page);
    const foot = page.locator('[data-coordinator-end]');
    await expect(foot.locator('[data-task-state] span')).toBeVisible();
    await page.evaluate(saveInboxWidths, { left: 296 });
    await expect.poll(() => foot.evaluate(row => {
      const tools = [...row.querySelectorAll('[data-coordinator-pane-controls] button, [data-coordinator-to-latest], [data-task-action-slot] button')].map(tool => tool.getBoundingClientRect());
      return { narrow: row.clientWidth < 280, tools: tools.length > 4, apart: tools.every((box, at) => !at || box.left >= tools[at - 1]!.right) };
    })).toEqual({ narrow: true, tools: true, apart: true });
  });
});

// The folded row's pill and the open conversation's fold button take each other's place: the focus on the one pressed
// goes to the other, not left in the hidden row (where the browser refuses aria-hidden) nor dropped to the page.
test('the focus on the pill goes to the fold button as the conversation opens, and back as it folds', async ({ page, runtime }) => {
  configureCoordinator(runtime.root);
  await open(page, runtime);
  const pill = page.locator('[data-coordinator-fold-area] [data-coordinator-expand]');
  const fold = page.locator('[data-coordinator-panel] [data-coordinator-fold]');
  await pill.focus(); await page.keyboard.press('Enter');
  await expect(fold).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(pill).toBeFocused();
});

test('Ctrl+J opens the conversation to write in and folds it; with Shift it stands at its tallest, from the fold too', async ({ page, runtime }) => {
  configureCoordinator(runtime.root);
  await open(page, runtime);
  const panel = page.locator('[data-coordinator-panel]');
  const height = async () => { await settled(page); return panel.evaluate(element => (element as HTMLElement).offsetHeight); };
  await page.keyboard.press('Control+j');
  await expect(page.locator('[data-one-input]')).toBeFocused();
  const first = await height();
  await page.keyboard.press('Control+Shift+j');
  await expect.poll(height).toBeGreaterThan(first);
  const tallest = await height();
  await page.keyboard.press('Control+Shift+j');
  await expect.poll(height).toBe(first);
  await page.keyboard.press('Control+j');
  await expect(panel).toHaveCount(0);
  await page.keyboard.press('Control+Shift+j');
  await expect.poll(height).toBe(tallest);
  await page.keyboard.press('Control+Shift+j');
  await expect.poll(height).toBe(first);
});
