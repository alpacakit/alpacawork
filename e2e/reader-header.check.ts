import { projectRows } from './fixture/list-rows.ts';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { expect, open, openAbout, readOnlyTest, settleMotion } from './fixtures.ts';
import { ControlStore } from '@alpacawork/db';
import { PlacementStore } from '@alpacawork/backend/test-dist/control/placements.js';
import { appendChecklistEvent } from '@alpacawork/backend/test-dist/control/checklist-events.js';
import { patchTask, taskFolder } from './fixture/task-state.ts';

/** The Task's responsible as the one who reports its progress: a person writes no progress report of their own. */
function responsible(root: string, id: string) {
  const placements = new PlacementStore(root, true);
  try {
    const owner = placements.placements(id).find(item => item.responsible);
    if (!owner) throw new Error(`Sample Task ${id} has no responsible`);
    return { kind: 'placement' as const, placementId: owner.id };
  } finally { placements.close(); }
}

const reading = Array.from({ length: 10 }, (_, i) => `### ${i + 1}. Reviewed content\n\nCompared invoices and ledger; reviewing records, gaps and next steps.`).join('\n\n');
const test = readOnlyTest(root => {
  projectRows(root, ['T112', 'T113']);
  writeFileSync(join(taskFolder(root, 'T112'), 'result.md'), '# Review results\nReconciliation is complete.');
  for (const id of ['T112', 'T113']) patchTask(root, id, { values: { notes: reading.trim() }, state: 'doing', logs: [{
    id: `Lheader-${id}`, kind: 'reported', at: '2026-09-25T14:15:00+09:00', title: 'Monthly report review', description: reading,
    actor: responsible(root, id), fromState: 'doing', toState: 'doing',
  }] });
  const longLatest = `${'The long latest verdict keeps its words. '.repeat(80)}End of the long latest verdict.`;
  const control = new ControlStore(root);
  try {
    control.write(db => {
      const { id } = db.prepare("SELECT id FROM tasks WHERE external_id='T112'").get()!;
      const append = (event: Parameters<typeof appendChecklistEvent>[2]) => appendChecklistEvent(db, String(id), event);
      append({ kind: 'added', item: 1, at: '2026-10-01T12:00:00.000Z', run: null, because: null,
        detail: { text: 'The long check', pass: 'Clear.', how: 'self', path: null, source: { kind: 'none' } } });
      append({ kind: 'ng', item: 1, at: '2026-10-02T09:10:00.000Z', run: null, because: null,
        detail: { version: 1, generation: 0, receivedVersion: 1, receivedGeneration: 0, how: 'self', via: 'ng', note: 'Short past verdict.' } });
      append({ kind: 'ok', item: 1, at: '2026-10-03T09:10:00.000Z', run: null, because: null,
        detail: { version: 1, generation: 1, receivedVersion: 1, receivedGeneration: 1, how: 'self', via: 'ok', note: longLatest } });
    });
  } finally { control.close(); }
});
// The reader's own: a still copy fading over it as it turns to another task is drawn alike.
const header = (page: Page) => page.locator('[data-sheet] aside[data-reader-mode] [data-reader-header]');
const content = (page: Page) => page.locator('aside[data-reader-mode] [data-reader-content]');
async function wheel(page: Page, delta: number) {
  const box = (await content(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, delta);
  await expect.poll(() => content(page).evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await settleMotion(page);
}
async function shown(layer: Locator) { await expect(layer).toHaveAttribute('data-reader-header', 'shown'); }
async function hidden(layer: Locator) { await expect(layer).toHaveAttribute('data-reader-header', 'hidden'); }
async function openReading(page: Page, runtime: Parameters<typeof open>[1]) {
  await open(page, runtime, '?agent=1&task=T112');
  await expect(content(page)).toContainText('10. Reviewed content');
  await settleMotion(page);
}

test.describe('phone reading header', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 412, height: 915 } });

  test('a header form stays below its controls, keeps focus, and prevents hiding; reduced motion skips travel', async ({ page, runtime }) => {
    await openReading(page, runtime);
    // The row's ordinary M action opens the section in the existing reader, also when its header is away.
    await page.locator('[data-read="T112"]').press('m');
    const form = header(page).locator('form');
    await expect(form).toBeVisible();
    await expect(form.locator('select').first()).toBeFocused();
    expect((await form.boundingBox())!.y).toBeGreaterThanOrEqual((await header(page).locator('header').boundingBox())!.y);
    await wheel(page, 360); await shown(header(page));
    await page.keyboard.press('Escape'); await expect(form).toHaveCount(0);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    // Closing the form changed the overlaid layer's reserved height. That first scroll rebases;
    // the next event of the reading gesture counts normally, without a timer or a form-specific policy.
    await wheel(page, 90); await shown(header(page));
    await wheel(page, 90); await hidden(header(page));
    expect(await header(page).evaluate(el => getComputedStyle(el).transitionDuration)).toBe('0s');
    const phone = page.locator('[data-inbox="sheet"]');
    await expect(phone).toHaveAttribute('data-foot-away', 'hidden');
    await content(page).evaluate(el => { el.scrollTop = el.scrollHeight; });
    await shown(header(page));
    await expect(phone).toHaveAttribute('data-foot-away', 'shown');
  });

  test('the Context copy action clears the returned panel header and tabs', async ({ page, runtime }) => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: runtime.origin });
    await openReading(page, runtime);
    await openAbout(page.locator('aside[data-reader-mode]'));
    const context = page.locator('[data-widget-page="context"]');
    const sheet = page.locator('[data-viewer-dock-sheet][data-open]');
    const heading = sheet.locator('[data-viewer-dock-grip]');
    const tabs = sheet.locator('[data-phone-panel-footer]');
    const bottomRoom = () => context.evaluate(el => getComputedStyle(el).paddingBottom);
    const topRoom = () => context.evaluate(el => getComputedStyle(el).paddingTop);
    const shownRoom = await bottomRoom();
    const shownTop = await topRoom();
    await context.evaluate(el => { el.scrollTop = 150; });
    await settleMotion(page, sheet);
    await context.evaluate(el => { el.scrollTop = 260; });
    await expect(sheet).toHaveAttribute('data-panel-chrome-away', 'hidden');
    await expect.poll(() => heading.evaluate(el => (el as HTMLElement).inert)).toBe(true);
    await expect.poll(() => tabs.evaluate(el => (el as HTMLElement).inert)).toBe(true);
    expect(await bottomRoom()).toBe(shownRoom);
    expect(await topRoom()).toBe(shownTop);

    await context.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await expect(sheet).toHaveAttribute('data-panel-chrome-away', 'shown');
    await expect.poll(() => heading.evaluate(el => (el as HTMLElement).inert)).toBe(false);
    await settleMotion(page, sheet);
    const copy = context.locator('[data-copy]');
    const copyBox = (await copy.boundingBox())!;
    expect(copyBox.y + copyBox.height).toBeLessThan((await tabs.boundingBox())!.y);
    await copy.tap();
    await expect(copy).toHaveAttribute('data-copy', 'done');
  });

  test('a long check detail retracts its header and tabs together and returns them on a short verdict or close', async ({ page, runtime }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, runtime, '?agent=1&task=T112');
    const reader = page.locator('aside[data-reader-mode="sheet"]');
    const grow = reader.locator('[data-reader-grow]');
    if (await grow.isVisible()) await grow.tap();
    await reader.locator('[data-phone-switch]').tap();
    const checklist = reader.locator('[data-phone-details] [data-inbox-widget="checklist"]');
    await checklist.locator('[data-widget-fold-head]').tap();
    // The turn that recorded the verdicts holds its checks folded.
    await checklist.getByRole('button', { name: /^Turn 1/ }).tap();
    await checklist.getByRole('button', { name: /The long check/ }).tap();
    const sheet = page.locator('[data-viewer-dock-sheet][data-open]');
    await expect(sheet).toBeVisible();
    const heading = sheet.locator('[data-viewer-dock-grip]');
    const tabs = sheet.locator('[data-phone-panel-footer]');
    const scroller = sheet.locator('[data-phone-panel] [data-sheet-scroll]').first();
    await expect(sheet).toContainText('End of the long latest verdict.');
    await expect(sheet).toHaveAttribute('data-panel-chrome-away', 'shown');
    const bounds = async () => {
      const [layer, head, foot] = await Promise.all([sheet.boundingBox(), heading.boundingBox(), tabs.boundingBox()]);
      return { sheet: layer!, head: head!, foot: foot! };
    };
    const scrollDown = async () => {
      const box = (await scroller.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      for (let step = 0; step < 3; step++) {
        await page.mouse.wheel(0, 160);
        await settleMotion(page, sheet, true);
      }
      await expect.poll(() => scroller.evaluate(el => el.scrollTop)).toBeGreaterThan(300);
      await expect(sheet).toHaveAttribute('data-panel-chrome-away', 'hidden');
      await settleMotion(page, sheet, true);
      await expect.poll(() => heading.evaluate(el => (el as HTMLElement).inert)).toBe(true);
      await expect.poll(() => tabs.evaluate(el => (el as HTMLElement).inert)).toBe(true);
      const placed = await bounds();
      expect(placed.head.y + placed.head.height).toBeLessThanOrEqual(placed.sheet.y + 1);
      expect(placed.foot.y).toBeGreaterThanOrEqual(placed.sheet.y + placed.sheet.height - 1);
    };

    // The past verdict is short: choosing it and returning to the latest verdict keep the panel chrome shown.
    await sheet.locator('[data-check-history-toggle]').tap();
    await sheet.locator('[data-check-history-row="1"]').tap();
    await expect(sheet).toContainText('Short past verdict.');
    await page.goBack();
    await expect(sheet).toContainText('End of the long latest verdict.');
    await expect(sheet).toHaveAttribute('data-panel-chrome-away', 'shown');

    await scrollDown();
    // Browser Forward returns to the short verdict after the long scroller hid both layers; shrinking reveals them.
    await page.goForward();
    await expect(sheet).toContainText('Short past verdict.');
    await expect(sheet).toHaveAttribute('data-panel-chrome-away', 'shown');
    await expect.poll(() => heading.evaluate(el => (el as HTMLElement).inert)).toBe(false);
    await expect.poll(() => tabs.evaluate(el => (el as HTMLElement).inert)).toBe(false);

    await sheet.locator('[data-phone-panel-close]').tap();
    await expect(sheet).toHaveCount(0);
    const bar = page.locator('[data-bar-inner]');
    await expect.poll(() => bar.evaluate(el => (el as HTMLElement).inert)).toBe(false);
    await page.locator('[data-inbox-left-head] [data-project-trigger]').tap();
    await expect(page.locator('[data-bar-menu]')).toBeVisible();
  });
});
