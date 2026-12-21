import { projectRows } from './fixture/list-rows.ts';
import { ControlStore, taskHash } from '@alpacawork/db';
import { RunStore } from '@alpacawork/runs';
import { runRecordSchema } from '@alpacawork/contract/run';
import { record } from '../tests/runs-fixtures.ts';
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendChecklistEvent } from '@alpacawork/backend/test-dist/control/checklist-events.js';
import { seedReviewRun } from "./fixture-writes.ts";
import { expect, keepShot, open, openAbout, readOnlyTest, saveInboxWidths, settleMotion, test } from "./fixtures.ts";
import { patchTask, taskFolder } from "./fixture/task-state.ts";
import { instructionText, seedInstruction } from "./fixture/instruction.ts";

// These interaction scenarios need independent rows, rather than hidden ordinary children.
test.use({ isolated: true, runtimePrepare: async ({}, use) => { await use(root => projectRows(root, ['T111'])); } });

const instructionTest = readOnlyTest(root => seedInstruction(root));

instructionTest('a send-back is one full instruction on first read, reload and delta at 1440px', async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, runtime, '?task=T111&agent=1');
  const events = (await (await page.request.get(`${runtime.origin}/api/task/history?task=T111&mode=latest`)).json()).events;
  const instruction = events.find((event: { title: string }) => event.title === instructionText);
  const rows = page.locator(`[data-report-key="request:${instruction.id}"], [data-report-key="log:T111:${instruction.id}"]`);
  await expect(rows).toHaveCount(1);
  const toggle = rows.locator('button[aria-expanded]');
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  await expect(rows).toContainText('The complete send-back');
  await page.reload();
  await expect(rows).toHaveCount(1);
  const changed = 'review-delta';
  patchTask(runtime.root, 'T111', { logs: [{ id: changed, kind: 'reported', at: '2026-10-19T09:01:00.000Z',
    actor: { kind: 'human' }, fromState: null, toState: null, title: 'Supplement arrives', description: 'Keep this comment' }] });
  await expect(page.locator(`[data-report-key="log:T111:${changed}"]`)).toBeAttached();
  await expect(rows).toHaveCount(1);
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  await expect(rows).toContainText('The complete send-back');
});

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  test(`report column starts with the newest report at ${width}px`, async ({ page, runtime }) => {
    await page.setViewportSize({ width, height });
    // A row that says more than its title, so one opens: a row whose closed words are all it has is no toggle. An older
    // one, so the newest report still stands first.
    patchTask(runtime.root, 'T111', { logs: [{ id: 'said-more', kind: 'reported', at: '2026-01-05T09:00:00.000Z',
      actor: { kind: 'human' }, fromState: null, toState: null, title: 'Checked the originals', description: 'Two invoices need another look.' }] });
    await open(page, runtime, "?task=T111");
    const reader = width === 390 ? page.getByRole("complementary") : page.locator("aside[data-reader-mode=embedded]");
    const reports = reader.locator("[data-report-key]");
    // The newest report stands open when it says more than its title (this one does not); every other row opens and
    // closes where it is, itself alone.
    await expect(reports.first()).toContainText("Please review");
    const closed = await reports.filter({ has: page.locator('article > [data-record] > div > button[aria-expanded="false"]') }).first().getAttribute("data-report-key");
    const toggle = reader.locator(`[data-report-key="${closed}"] article > [data-record] > div > button[aria-expanded]`);
    await expect(reports.first()).toBeInViewport();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    // The copy mark's stroke ends inside any horizontal clipping ancestor, though its press ends on the body's right edge.
    const opened = reader.locator(`[data-report-key="${closed}"]`);
    await expect(opened.locator('svg[data-icon="copy"]')).toBeVisible();
    const copy = await opened.evaluate(item => {
      const svg = item.querySelector('svg[data-icon="copy"]');
      if (!(svg instanceof SVGSVGElement)) return null;
      let clip: HTMLElement | null = svg.parentElement;
      while (clip && getComputedStyle(clip).overflowX === 'visible') clip = clip.parentElement;
      if (!clip) return null;
      const box = svg.getBBox(), rect = svg.getBoundingClientRect(), clipRect = clip.getBoundingClientRect();
      const stroke = parseFloat(getComputedStyle(svg).strokeWidth) || 1.5, scale = rect.width / svg.viewBox.baseVal.width;
      return { clipRight: clipRect.right, inkRight: rect.left + (box.x + box.width + stroke / 2) * scale };
    });
    expect(copy).not.toBeNull();
    expect(copy!.clipRight - copy!.inkRight).toBeGreaterThan(0);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    // The head keeps no tab: Context is an entry under the title.
    await expect(reader.locator("header").getByRole("button", { name: /Context/ })).toHaveCount(0);
    // Every reader goes on to the screen's foot, under the coordinator's input there: a window keeps the same
    // margin all round (the app bar is as tall as puts its controls on the window's head line), over the screen
    // it is the whole screen, and on a phone it is a sheet over two thirds of the screen at first.
    const box = (await reader.boundingBox())!;
    const input = (await page.locator(width === 390 ? "[data-coordinator-folded]" : "[data-one-input-area]").boundingBox())!;
    expect(box.y + box.height).toBeGreaterThanOrEqual(input.y + input.height);
    if (width === 390) {
      expect(box.y).toBeCloseTo(height / 3, -1);
      expect(box.y + box.height).toBeGreaterThanOrEqual(height - 1);
    } else {
      const tabs = (await page.getByRole("tablist", { name: "Center tabs" }).boundingBox())!;
      expect(box.y).toBeCloseTo(tabs.y + tabs.height, 0);
      expect(box.y + box.height).toBe(height - 12);
    }
  });

  // Every place History stands: the phone's sheet, the middle column, the window beside a face.
  for (const [place, query] of width === 390 ? [['the sheet', '?task=T111&agent=1']] : [['the middle column', '?task=T111&agent=1'], ['the window beside a face', '?face=analysis&task=T111&agent=1']]) {
    test(`History keeps the app's own look in ${place} at ${width}px`, async ({ page, runtime }) => {
      await page.setViewportSize({ width, height });
      await open(page, runtime, query);
      const feed = page.locator('[data-reader-mode] [data-report-feed]');
      await expect(feed).toBeVisible();
      // Ink, lines, fills, a code block's ground, corners and type as the app defines them, whatever the screen sets for its own parts.
      const look = await feed.evaluate((element) => {
        const read = (from: Element) => {
          const style = getComputedStyle(from);
          return ['--ink', '--muted', '--line', '--work-frame', '--you-ground', '--bg', '--radius-md', '--text-base'].map(name => style.getPropertyValue(name));
        };
        // Its buttons as painted here, then with the screen's rules gone: the screen draws none of them.
        const buttons = () => [...element.querySelectorAll('[data-slot="button"]')].map((button) => {
          const style = getComputedStyle(button);
          return [style.borderRadius, style.minHeight, style.paddingInline, style.fontSize, style.borderColor, style.color].join(' | ');
        });
        // The task's title over it, the same way.
        const title = () => { const style = getComputedStyle(document.querySelector('[data-reader-title]')!); return `${style.fontSize} / ${style.lineHeight}`; };
        const history = read(element), app = read(document.body), beside = read(document.querySelector('[data-reader-header]')!), inScreen = buttons(), titleInScreen = title();
        const screen = document.querySelector('[data-inbox]')!;
        screen.removeAttribute('data-inbox');
        return { history, app, beside, inScreen, alone: buttons(), titleInScreen, titleAlone: title() };
      });
      expect(look.history).toEqual(look.app);
      expect(look.beside).not.toEqual(look.app);
      expect(look.inScreen.length).toBeGreaterThan(0);
      expect(look.inScreen).toEqual(look.alone);
      expect(look.titleInScreen).toBe(look.titleAlone);
    });
  }
}

test("the History rail joins days and stays visible beside a stuck divider", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // Two days of reports, enough for the older day's divider to stick while its rows pass under it.
  patchTask(runtime.root, 'T111', { logs: Array.from({ length: 24 }, (_, at) => ({ id: `rule-${at}`, kind: 'reported',
    at: `2026-09-2${at < 12 ? 4 : 3}T03:${String(at).padStart(2, '0')}:00.000Z`, actor: { kind: 'human' }, fromState: null, toState: null,
    title: `Report ${at}`, description: 'Checked the originals.' })) });
  await open(page, runtime, '?task=T111');
  const reader = page.locator('aside[data-reader-mode=embedded]');
  const head = reader.locator('[data-day-head]').filter({ hasText: '9/23' });
  await expect(head).toHaveCount(1);
  async function railPaint(x: number, y: number, height: number) {
    const shot = await page.screenshot({ clip: { x, y, width: 4, height }, scale: 'css' });
    return page.evaluate(async ({ png, height }) => {
      const image = new Image(); image.src = `data:image/png;base64,${png}`; await image.decode();
      const paint = Object.assign(document.createElement('canvas'), { width: 4, height }).getContext('2d')!;
      paint.drawImage(image, 0, 0);
      const data = paint.getImageData(0, 0, 4, height).data;
      return Array.from({ length: height }, (_, row) => {
        const offset = row * 16;
        return { edge: Array.from(data.slice(offset, offset + 3)), ground: Array.from(data.slice(offset + 12, offset + 15)) };
      });
    }, { png: shot.toString('base64'), height });
  }
  await head.evaluate(element => {
    const scroller = element.closest('[data-reader-content]')!;
    scroller.scrollTop += element.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 100;
  });
  await settleMotion(page, reader);
  const join = await head.evaluate(element => {
    const day = element.closest('[data-day]')!;
    const headBox = element.getBoundingClientRect();
    const y = Math.ceil(day.previousElementSibling!.getBoundingClientRect().bottom);
    return {
      x: Math.round(headBox.left), y, height: Math.ceil(headBox.bottom) + 1 - y,
      gap: Math.round((y + headBox.top) / 2) - y,
      label: Math.round(headBox.top + headBox.height / 2) - y,
    };
  });
  // Sample inside the rail's right edge, beyond the column border. Every pixel row through the join should be painted.
  const joinPaint = await railPaint(join.x, join.y, join.height);
  for (const { edge, ground } of joinPaint) expect(edge).not.toEqual(ground);
  expect(joinPaint[join.label]!.edge).toEqual(joinPaint[join.gap]!.edge);
  await head.evaluate(element => {
    const scroller = element.closest('[data-reader-content]')!;
    const row = element.parentElement!.querySelectorAll('[data-rail-line]')[2]!.getBoundingClientRect();
    // Put the middle of one row's rail under the divider's fade, clear of its mark and row boundaries.
    scroller.scrollTop += row.top + row.height / 2 - scroller.getBoundingClientRect().top - 16;
  });
  await settleMotion(page, reader);
  const { x, y, bottom, top } = await head.evaluate(element => {
    const box = element.getBoundingClientRect();
    return { x: Math.round(box.left), y: Math.round(box.top + box.height / 2), bottom: Math.ceil(box.bottom), top: element.closest('[data-reader-content]')!.getBoundingClientRect().top };
  });
  expect(y - top).toBeLessThan(20);
  const [divider] = await railPaint(x, y, 1);
  expect(divider!.edge).not.toEqual(divider!.ground);
  const underDivider = await railPaint(x, bottom, 10);
  const clear = underDivider.at(-1)!;
  expect(clear.edge).not.toEqual(clear.ground);
  for (const { edge } of underDivider) expect(edge).toEqual(clear.edge);
});

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  test(`the title scrolls while the close band and input stay put at ${width}px`, async ({ page, runtime }) => {
    await page.setViewportSize({ width, height });
    await open(page, runtime, "?task=T111");
    const reader = width === 390 ? page.getByRole("complementary") : page.locator("aside[data-reader-mode=embedded]");
    const band = reader.locator(".reader-header");
    const content = reader.locator("[data-reader-content]");
    const title = content.locator("[data-head-title]");
    // The coordinator's input stands at the screen's foot, outside the reader: it stays put too.
    const input = page.locator(width === 390 ? "[data-coordinator-folded]" : "[data-one-input-area]");
    await expect(title).toBeVisible();
    await expect(band.locator("[data-reader-frame-buttons]")).toBeVisible();
    const before = (await content.boundingBox())!;
    const inputBefore = (await input.boundingBox())!;
    // On a phone the reader is a sheet over two thirds of the screen.
    expect(before.height).toBeGreaterThan(width === 390 ? 300 : 690);
    // The sample's short report may fit at desktop height. Add reading length without changing the reader's own layout.
    await content.evaluate(element => { const longRead = document.createElement("div"); longRead.style.height = "1600px"; element.append(longRead); });
    // Let the added reading length lay out before the reading gesture, just as loaded report content does.
    await settleMotion(page, reader);
    await content.evaluate(element => { element.scrollTop = element.scrollHeight; });
    if (width === 390) {
      // On a phone the header slides over the reading area: only the layer moves, never the text.
      const header = reader.locator("[data-reader-header]");
      await expect(header).toHaveAttribute("data-reader-header", "hidden");
      expect(await content.boundingBox()).toEqual(before);
      await settleMotion(page, reader);
      await page.clock.runFor(400);
      await content.evaluate(element => { element.scrollTop -= 200; });
      await expect(header).toHaveAttribute("data-reader-header", "shown");
      await expect.poll(async () => (await content.boundingBox())!.y).toBe(before.y);
    } else {
      const after = (await content.boundingBox())!;
      const bandBox = (await band.boundingBox())!;
      expect(after.y).toBe(before.y);
      expect(after.y).toBeGreaterThanOrEqual(bandBox.y + bandBox.height - 1);
      expect(await input.boundingBox()).toEqual(inputBefore);
      expect((await title.boundingBox())!.y).toBeLessThan(after.y);
    }
    await band.getByRole("button", { name: "Close details" }).focus();
    await page.keyboard.press("Tab");
    // The title is read, not a stop: Tab goes on into the reading.
    expect(await content.evaluate(element => element.contains(document.activeElement) && !document.activeElement!.closest("h2"))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(reader).toHaveCount(0);
  });
}

test.describe(() => {
  test.use({ isolated: true });
});

// Real Reader, resources, HTTP decoder and SSE. Only response delivery is held, never the displayed data.
const reportLoadingTest = test.extend({ isolated: true });
const seedReportRange = (root: string) => patchTask(root, "T111", { logs: Array.from({ length: 120 }, (_, n) => ({
  id: `L-history-${n}`, at: new Date(Date.UTC(2026, 9, 1, 12, n)).toISOString(), kind: "reported", actor: { kind: "human" }, fromState: null, toState: null,
  title: `Report range ${n}`, description: `Body ${n}: ${"readable text ".repeat(12)}`,
})) });

const checklistTest = readOnlyTest(root => {
  projectRows(root, ['T111']);
  seedReportRange(root);
  const control = new ControlStore(root);
  try {
    control.write(db => {
      const { id } = db.prepare("SELECT id FROM tasks WHERE external_id='T111'").get()!;
      appendChecklistEvent(db, String(id), { kind: 'added', item: 1, at: '2026-10-01T12:00:00.000Z', run: null, because: null,
        detail: { text: 'Check the saved file', pass: 'The file opens', how: 'self', path: null, source: { kind: 'none' } } });
    });
  } finally { control.close(); }
});

checklistTest('the checklist opens from task details and returns focus when closed', async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, runtime, '?task=T111&agent=1');
  const history = page.locator('[data-inbox-center-pane] [data-inbox-center] [data-reader-content]');
  const check = page.locator('[data-inbox-right-panel]').getByRole('button', { name: 'Check the saved file' });
  await expect(check).toBeInViewport();
  await history.evaluate(element => { element.scrollTop = 400; });
  await expect.poll(() => history.evaluate(element => element.scrollTop)).toBe(400);
  await expect(check).toBeInViewport();
  const center = page.locator('[data-inbox-center-pane]');
  const before = await center.boundingBox();
  await check.click();
  await expect(center.getByRole('tab', { name: 'C1 · Check the saved file', selected: true })).toBeVisible();
  await expect(center.locator('[data-check-stage="T111/C1"]')).toContainText('Check the saved file');
  expect(await center.boundingBox()).toEqual(before);
  await center.getByRole('button', { name: 'Close C1 · Check the saved file', exact: true }).click();
  await expect(center.getByRole('tab', { name: 'History', selected: true })).toBeVisible();
  await expect(check).toBeFocused();
  await expect.poll(() => history.evaluate(element => element.scrollTop)).toBe(400);
  await check.click();
  await page.keyboard.press('Escape');
  await expect(center.getByRole('tab', { name: 'History', selected: true })).toBeVisible();
  await expect(check).toBeFocused();
});

checklistTest('the phone checklist opens inside the task sheet and returns focus when closed', async ({ page, runtime }) => {
  const height = 844;
  await page.setViewportSize({ width: 390, height });
  await page.addInitScript(() => localStorage.setItem('alpacawork.sheetHeight', '0.5'));
  await open(page, runtime, '?task=T111&agent=1');
  const reader = page.locator('aside[data-reader-mode=sheet]');
  const frame = page.locator('[data-sheet]').filter({ has: reader });
  const detailsTab = reader.locator('[data-phone-switch]');
  const historyTab = reader.locator('[data-reader-entry="task"]');
  await expect(frame).toHaveCSS('height', `${height / 2}px`);
  // The tab shown is told by the row's one tinted ground, which comes to stand under it.
  const expectGroundUnder = (tab: import('@playwright/test').Locator) => expect.poll(async () => {
    const [ground, shown] = await Promise.all([reader.locator('[data-phone-tabbar] [data-tab-marker]:visible').boundingBox(), tab.boundingBox()]);
    return ground && shown ? Math.abs(ground.x - shown.x) + Math.abs(ground.width - shown.width) : null;
  }).toBeLessThan(1.5);
  await expectGroundUnder(historyTab);
  await detailsTab.click();
  await expect(detailsTab).toHaveAttribute('aria-current', 'page');
  await expectGroundUnder(detailsTab);
  const checkRow = reader.locator('[data-inbox-widget="checklist"]').getByRole('button', { name: /Check the saved file/ });
  await expect(checkRow).toBeInViewport();
  await expect(frame).toHaveCSS('height', `${height / 2}px`);
  await expect(page.locator('[role=dialog][data-slot=sheet]')).toHaveCount(0);
  await checkRow.click();
  const checkStage = reader.locator('[data-check-stage="T111/C1"]');
  await expect(checkStage).toBeVisible();
  await expect(reader.locator('[data-inbox-tab="checklist"][data-active]')).toBeVisible();
  await expectGroundUnder(reader.locator('[data-inbox-tab="checklist"]'));
  expect(new URL(page.url()).searchParams.get('view')).toBe('checklist:T111/C1');
  // Opening a check stage expands the phone sheet to full height inside the same sheet (no separate modal).
  await expect(frame).toHaveAttribute('data-whole', 'true');
  await expect(frame).toHaveCSS('height', `${height}px`);
  await expect(page.locator('[role=dialog][data-slot=sheet]')).toHaveCount(0);
  await reader.locator('[data-inbox-tab="checklist"] [data-inbox-tab-close]').click();
  await expect(checkStage).toHaveCount(0);
  await expect(historyTab).toHaveAttribute('aria-current', 'page');
  await expect(historyTab).toBeFocused();
});

// Spanish words make the first figure too wide for the narrowest phones: it is left out whole as well.
for (const locale of ['en-US', 'es-ES']) checklistTest.describe(locale, () => {
  checklistTest.use({ locale });
  checklistTest('the phone summary beside the tabs shows whole figures side by side, leaving out one that does not fit', async ({ page, runtime }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, runtime, '?task=T111&agent=1');
    const figures = page.locator('aside[data-reader-mode=sheet] [data-phone-figures]');
    await expect(figures.locator('[data-figure]')).toHaveCount(2);
    for (const width of [320, 360, 390, 430]) {
      await page.setViewportSize({ width, height: 844 });
      const shown = await figures.evaluate(area => {
        const box = area.getBoundingClientRect();
        return [...area.querySelectorAll<HTMLElement>('[data-figure]')].map(figure => ({ figure, box: figure.getBoundingClientRect() }))
          .filter(({ box: own }) => own.top < box.bottom)
          .map(({ figure, box: own }) => ({ left: own.left, right: own.right, inside: own.left >= box.left - 0.5 && own.right <= box.right + 0.5,
            whole: figure.scrollWidth <= Math.ceil(own.width) }));
      });
      if (locale === 'en-US' && width === 430) expect(shown, 'both fit at 430px').toHaveLength(2);
      for (const figure of shown) expect(figure, `${width}px`).toMatchObject({ inside: true, whole: true });
      const [first, second] = shown;
      if (first && second) expect(first.right, `${width}px`).toBeLessThanOrEqual(second.left);
    }
  });
});

const turnChecklistTest = readOnlyTest(root => {
  projectRows(root, ['T111']);
  seedReportRange(root);
  seedInstruction(root);
  patchTask(root, 'T111', { logs: [{ id: 'after-handoff', at: new Date(Date.now() + 1000).toISOString(), kind: 'reported',
    actor: { kind: 'human' }, fromState: null, toState: null, title: 'Note after the handoff', description: null }] });
  const control = new ControlStore(root);
  try {
    control.write(db => {
      const { id } = db.prepare("SELECT id FROM tasks WHERE external_id='T111'").get()!;
      appendChecklistEvent(db, String(id), { kind: 'added', item: 1, at: '2026-10-01T12:00:00.000Z', run: null, because: null,
        detail: { text: 'Check the saved file', pass: 'The file opens', how: 'self', path: null, source: { kind: 'none' } } });
    });
  } finally { control.close(); }
});

async function atHistoryTop(row: import('@playwright/test').Locator) {
  await expect.poll(() => row.evaluate(element => {
    const history = element.closest<HTMLElement>('[data-reader-content]');
    if (!history) return Infinity;
    const padding = parseFloat(getComputedStyle(history).scrollPaddingTop) || 0;
    const margin = parseFloat(getComputedStyle(element).scrollMarginTop) || 0;
    const top = history.getBoundingClientRect().top + history.clientTop + padding + margin;
    return Math.abs(element.getBoundingClientRect().top - top);
  })).toBeLessThanOrEqual(1);
}

turnChecklistTest('a desktop checklist turn opens its drawer in Overview and scrolls History without auto-opening checks', async ({ page, browser, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, runtime, '?task=T111&agent=1');
  const index = page.locator('[data-inbox-right-panel] [data-turn-check-index="accordion"]');
  const rows = index.locator('[data-turn-index-row]');
  const older = index.locator('[data-turn-older-toggle]');
  await expect(rows).toHaveCount(1);
  await expect(older).toBeVisible();
  await expect(older).toHaveAttribute('aria-expanded', 'false');
  const link = rows.first();
  const drawerToggle = link.locator('[data-turn-accordion-toggle]');
  await expect(drawerToggle).toBeVisible();
  await expect(drawerToggle).toHaveAttribute('aria-expanded', 'false');
  const key = await link.getAttribute('data-turn-index-row');
  const turn = page.locator(`[data-inbox-center-pane] [data-turn="${key}"]`);
  const report = turn.locator('[data-report-key="log:T111:review-instruction-handoff"]');
  // This note stands above the report inside the same turn, so jumping to the turn itself would also miss.
  await expect(turn.locator('[data-report-key="log:T111:after-handoff"]')).toBeAttached();
  const toggle = turn.locator('[data-turn-check-toggle]');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  const history = page.locator('[data-inbox-center-pane] [data-reader-content]');
  await history.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(toggle).not.toBeInViewport();
  const drawerCheck = link.getByRole('button', { name: /Check the saved file/ });
  await drawerToggle.click();
  await expect(drawerToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(drawerCheck).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await atHistoryTop(report);

  // Closing the drawer does not jump History; manually opening History checks stays open when re-opening the drawer.
  await history.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(report.locator('time')).not.toBeInViewport();
  await drawerToggle.click();
  await expect(drawerToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(report.locator('time')).not.toBeInViewport();
  await drawerToggle.click();
  await expect(drawerToggle).toHaveAttribute('aria-expanded', 'true');
  await atHistoryTop(report);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await drawerToggle.click();
  await drawerToggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await keepShot(page, 'desktop-turn-checks-revealed');

  await older.click();
  await expect(older).toHaveAttribute('aria-expanded', 'true');
  await expect(rows).toHaveCount(2);
  const current = rows.nth(1);
  const currentKey = await current.getAttribute('data-turn-index-row');
  expect(currentKey).not.toBe(key);
  const currentDrawer = current.locator('[data-turn-accordion-toggle]');
  await currentDrawer.click();
  await expect(currentDrawer).toHaveAttribute('aria-expanded', 'true');
  await expect(current.getByRole('button', { name: /Check the saved file/ })).toBeVisible();
  const currentTurn = page.locator(`[data-inbox-center-pane] [data-turn="${currentKey}"]`);
  const currentToggle = currentTurn.locator('[data-turn-check-toggle]');
  // A working turn starts expanded on desktop; collapsing it and re-opening the Overview drawer leaves it closed.
  await expect(currentToggle).toHaveAttribute('aria-expanded', 'true');
  await currentToggle.click();
  await expect(currentToggle).toHaveAttribute('aria-expanded', 'false');
  await currentDrawer.click();
  await currentDrawer.click();
  await expect(currentToggle).toHaveAttribute('aria-expanded', 'false');
  // An unchecked-only count starts with a standalone SVG. Its text still shares the heading's baseline.
  const countOffset = await currentToggle.evaluate(button => {
    const textTop = (pattern: RegExp) => {
      const span = Array.from(button.querySelectorAll('span')).find(each =>
        each.childElementCount === 0 && pattern.test(each.textContent ?? ''))!;
      const range = document.createRange();
      range.selectNodeContents(span);
      return range.getBoundingClientRect().top;
    };
    return textTop(/^Not checked yet 1$/) - textTop(/^Turn \d+ checks$/);
  });
  expect(Math.abs(countOffset)).toBeLessThanOrEqual(0.5);
  await keepShot(page, 'desktop-current-turn-checks-revealed');

  // At the right panel's minimum width, translated labels and trailing controls fit in both states.
  const narrowCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'pt-BR' });
  try {
    const narrowPage = await narrowCtx.newPage();
    await narrowPage.addInitScript(saveInboxWidths, { right: 280 });
    await narrowPage.route('**/settings/get*', async route => {
      const resp = await route.fetch();
      const body = await resp.json();
      if (body?.values) body.values.language = 'pt-BR';
      await route.fulfill({ response: resp, json: body });
    });
    await open(narrowPage, runtime, '?task=T111&agent=1');
    const narrowIndex = narrowPage.locator('[data-inbox-right-panel] [data-turn-check-index="accordion"]');
    const narrowRows = narrowIndex.locator('[data-turn-index-row]');
    const narrowOlder = narrowIndex.locator('[data-turn-older-toggle]');
    const expectRowsToFit = async (state: string) => {
      await settleMotion(narrowPage, narrowIndex);
      const layout = await narrowIndex.evaluate(index => {
        const panel = index.closest('[data-inbox-right-panel]')!.getBoundingClientRect();
        const issues: string[] = [];
        const outside = (part: DOMRect, box: DOMRect) => part.left < box.left - 1 || part.right > box.right + 1;
        for (const row of index.querySelectorAll('[data-turn-accordion-toggle], [data-turn-accordion-jump], [data-turn-older-toggle]')) {
          const rowRect = row.getBoundingClientRect();
          if (outside(rowRect, panel)) issues.push(`row overflows panel: ${row.textContent}`);
          const meta = row.querySelector('[data-turn-summary-meta]');
          const band = meta && row.lastElementChild;
          const bandText = band?.firstElementChild;
          const tokens = [
            ...[...row.children].filter(el => el !== meta && el !== band),
            ...(meta?.children ?? []),
            ...[...(bandText?.children ?? [])].flatMap(el => el.hasAttribute('data-turn-check-counts') ? [...el.children] : [el]),
            ...(band?.lastElementChild?.children ?? []),
          ].map(el => ({ label: el.textContent || el.querySelector('[data-icon]')?.getAttribute('data-icon'), box: el.getBoundingClientRect() }));
          for (const [i, { label, box: a }] of tokens.entries()) {
            if (outside(a, rowRect)) issues.push(`token overflows row: ${label}`);
            for (const { label: other, box: b } of tokens.slice(i + 1)) {
              if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) {
                issues.push(`overlap: "${label}" vs "${other}"`);
              }
            }
          }
        }
        return { panelWidth: Math.round(panel.width), issues };
      });
      expect(layout, state).toEqual({ panelWidth: 280, issues: [] });
    };
    await expect(narrowRows).toHaveCount(1);
    await expect(narrowOlder).toBeVisible();
    await expect(narrowOlder).toHaveAttribute('aria-expanded', 'false');
    await expect(narrowOlder).toHaveText('Turnos anteriores (1)');
    await expectRowsToFit('folded');
    await narrowOlder.click();
    await expect(narrowOlder).toHaveAttribute('aria-expanded', 'true');
    await expect(narrowRows).toHaveCount(2);
    await expect(narrowRows.nth(1)).toContainText('Em andamento');
    await expect(narrowRows.locator('[data-turn-accordion-toggle] [data-icon="down"]')).toHaveCount(2);
    await expectRowsToFit('expanded');
  } finally {
    await narrowCtx.close();
  }
});

const longHistories = [
  { task: 'T115', before: 86, gaps: [], after: 0, titles: ['集計結果を確認しました'] },
  { task: 'T118', before: 0, gaps: [], after: 86, titles: ['照合結果をまとめました'] },
  { task: 'T112', before: 0, gaps: [2020, 105], after: 0, titles: ['明細を整理しました', '差額を確認しました', '確認が完了しました'] },
] as const;
const longHistoryTest = readOnlyTest(root => {
  projectRows(root, longHistories.map(({ task }) => task));
  const store = new ControlStore(root);
  try {
    store.write(db => {
      const runs = new RunStore(root, { busyTimeoutMs: 1000 }, false, db);
      try {
        runs.write(tx => {
          for (const { task, before, gaps, after, titles } of longHistories) {
            const row = db.prepare('SELECT id,revision FROM tasks WHERE external_id=?').get(task)!;
            const id = String(row.id);
            const placement = tx.responsiblePlacement(task)!;
            const insert = db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry,request_id) VALUES (?,?,?,?,?)');
            let ordinal = Number(db.prepare('SELECT COALESCE(MAX(ordinal),-1)+1 AS n FROM task_log WHERE task_id=?').get(id)!.n);
            let minute = 0;
            const nextTime = () => new Date(Date.UTC(2026, 9, 2, 9, minute++)).toISOString();
            const report = (key: string, title: string, runId?: string) => {
              insert.run(key, id, ordinal++, JSON.stringify({ id: key, kind: 'reported', at: nextTime(), title,
                description: null, actor: runId ? { kind: 'placement', placementId: placement.id } : { kind: 'human' },
                fromState: runId ? 'doing' : null, toState: runId ? 'done' : null, runId }), null);
            };
            const outside = (count: number) => {
              for (let i = 0; i < count; i++) report(`${task}-note-${minute}`, `外部記録 ${minute + 1}`);
            };
            outside(before);
            for (const [index, title] of titles.entries()) {
              const number = index + 1;
              const request = `${task}-ask-${number}`;
              const submittedAt = nextTime();
              const body = `資料を確認してください ${number}`;
              tx.insertRequest({ id: request, taskId: task, placementId: placement.id, placementRevision: placement.revision,
                taskHash: taskHash(id, Number(row.revision)), headRunId: null, waitCycleId: null, mode: 'new',
                body, purpose: 'instruction', author: { kind: 'human' }, submittedAt, deliveryState: 'queued' });
              const n = Number(db.prepare('UPDATE run_sequence SET next_number=next_number+1 RETURNING next_number-1 AS n').get()!.n);
              const run = runRecordSchema.parse(record(`R${n}`, { task, cwd: root, agent: 'codex', placementId: placement.id,
                requestId: request, created_at: submittedAt, started_at: submittedAt, ended_at: nextTime(), state: 'succeeded' }));
              db.prepare("INSERT INTO runs(id,record,prompt,result,result_state) VALUES (?,?,?,?,'present')")
                .run(n, JSON.stringify(run), body, title);
              insert.run(request, id, ordinal++, null, request);
              appendChecklistEvent(db, id, { kind: 'added', item: number, at: nextTime(), run: null, because: null,
                detail: { text: `資料を確認する ${number}`, pass: '対象の資料を開ける', how: 'self', path: null, source: { kind: 'none' } } });
              report(`${task}-result-${number}`, title, run.id);
              outside(gaps[index] ?? 0);
            }
            outside(after);
          }
        });
      } finally { runs.close(); }
    });
  } finally { store.close(); }
});

for (const width of [1440, 320]) {
  longHistoryTest(`long histories keep complete turn lists and exact report jumps at ${width}px`, async ({ page, runtime }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route('**/settings/get*', async route => {
      const response = await route.fetch();
      const body = await response.json();
      if (body.values) body.values.language = 'ja';
      await route.fulfill({ response, json: body });
    });
    for (const { task, titles, before, gaps, after } of longHistories) {
      const report = page.locator(`[data-report-key="log:${task}:${task}-result-1"]`);
      const overview = page.locator(width === 320 ? '[data-phone-details]' : '[data-inbox-right-panel]');
      const section = overview.locator('[data-inbox-widget="checklist"]');
      const rows = section.locator('[data-turn-index-row]');
      const older = section.locator('[data-turn-older-toggle]');
      await open(page, runtime, `?task=${task}&agent=1`);
      if (width === 320) {
        await page.locator('[data-phone-switch]').click();
        const head = section.locator('[data-widget-fold-head]');
        if (await head.getAttribute('aria-expanded') === 'false') await head.click();
      }
      await expect(rows).toHaveCount(1);
      await expect(rows.first()).toContainText(titles.at(-1)!);
      if (titles.length === 1) {
        await expect(older).toHaveCount(0);
        await expect(rows.first()).toContainText(/ターン\s*1/);
      } else {
        await expect(older).toHaveAttribute('aria-expanded', 'false');
        await older.click();
        await expect(rows).toHaveCount(titles.length);
        await expect(rows.last()).toContainText(titles[0]);
      }
      const counts = await rows.evaluateAll(entries => entries.map(row => {
        const summary = row.querySelector('[data-turn-accordion-toggle], [data-turn-accordion-static]') ?? row;
        return [...summary.querySelectorAll('[data-turn-check-counts] > span > span:not([aria-hidden])')]
          .map(count => count.textContent).join(' ');
      }));
      expect(counts.every(Boolean)).toBe(true);
      if (before && width === 320) {
        await settleMotion(page, section, true);
        await keepShot(page, 'long-history-first-turn-320');
      }
      if (width === 1440) {
        if (after || gaps.length) await expect(report).toHaveCount(0);
        await rows.last().locator('[data-turn-accordion-toggle]').click();
        await expect(rows.last()).toContainText('資料を確認する 1');
        await atHistoryTop(report);
        const band = report.locator('[data-turn-check-toggle]');
        await expect(band).toHaveAttribute('aria-expanded', 'false');
        await expect(report.locator('[data-turn-check-counts] > span > span:not([aria-hidden])')).toHaveText(counts.at(-1)!);
      } else {
        await rows.last().locator('[data-turn-accordion-toggle]').click();
        await expect(rows.last()).toContainText('資料を確認する 1');
      }
      await open(page, runtime, `?task=${task}&view=turns:${task}&agent=1`);
      const listed = page.locator('[data-widget-page="turns"] [data-turn-index-row]');
      await expect(listed).toHaveCount(titles.length);
      for (const [offset, title] of [...titles].reverse().entries()) {
        await expect(listed.nth(offset)).toContainText(title);
        await expect(listed.nth(offset).locator('[data-turn-check-counts] > span > span:not([aria-hidden])')).toHaveText(counts[offset]!);
      }
      if (after || gaps.length) await expect(report).toHaveCount(0);
      await listed.last().click();
      await atHistoryTop(report);
      if (after || gaps.length) await keepShot(page, `long-history-jump-${task}-${width}`);
      if (gaps.length) {
        await report.locator('[data-history-turn-trigger]').click();
        await expect(listed.last()).toHaveAttribute('aria-current', 'location');
        await listed.nth(1).click();
        const second = page.locator(`[data-report-key="log:${task}:${task}-result-2"]`);
        await atHistoryTop(second);
        await keepShot(page, `long-history-next-turn-${width}`);
        await page.getByRole('button', { name: '最新へ移動', exact: true }).click();
        const latest = page.locator(`[data-report-key="log:${task}:${task}-result-3"]`);
        await atHistoryTop(latest);
        await expect(second).toHaveCount(0);
        await keepShot(page, `long-history-latest-${width}`);
      }
    }
  });
}

const longRoute = `https://example.com/${'0123456789abcdefghijklmnopqrstuvwxyz'.repeat(5)}`;

const checklistPlaceTest = readOnlyTest(root => {
  projectRows(root, ['T111', 'T112']);
  writeFileSync(join(taskFolder(root, 'T111'), 'read-back.txt'), Array.from({ length: 180 }, (_, n) => `Reference line ${n}`).join('\n'));
  patchTask(root, 'T111', { logs: [{ id: 'checklist-viewer-file', at: '2026-10-19T09:00:00.000Z', kind: 'reported',
    actor: { kind: 'human' }, fromState: null, toState: null, title: 'Reference for the check',
    description: 'Compare the comment with [Reference text](read-back.txt).' }] });
  const control = new ControlStore(root);
  try {
    control.write(db => {
      const { id, project_task_id } = db.prepare("SELECT id, project_task_id FROM tasks WHERE external_id='T111'").get()! as
        { id: string; project_task_id: string };
      const append = (event: Parameters<typeof appendChecklistEvent>[2]) => appendChecklistEvent(db, String(id), event);
      for (let item = 1; item <= 12; item++)
        append({ kind: 'added', item, at: `2026-10-01T12:${String(item).padStart(2, '0')}:00.000Z`, run: null, because: null,
          detail: { text: `Waiting check ${item}`, pass: `Waiting check ${item} is clear`, how: 'self', path: 'Screens', source: { kind: 'none' } } });
      append({ kind: 'added', item: 13, at: '2026-10-01T12:30:00.000Z', run: null, because: null,
        detail: { text: 'The long comment keeps its place', pass: `The comment stays where it was read. ${longRoute}`, how: 'self', path: 'Screens',
          source: { kind: 'catalog', check: 'K2', project: 'P1', revision: 1, catalogRevision: 1 } } });
      append({ kind: 'ng', item: 13, at: '2026-10-02T09:10:00.000Z', run: null, because: null,
        detail: { version: 1, generation: 0, receivedVersion: 1, receivedGeneration: 0, how: 'self', via: 'ng',
          note: `${'The first comment is long. '.repeat(20)}End of the first comment. ${longRoute}` } });
      append({ kind: 'ok', item: 13, at: '2026-10-03T09:10:00.000Z', run: null, because: null,
        detail: { version: 1, generation: 1, receivedVersion: 1, receivedGeneration: 1, how: 'self', via: 'ok',
          note: `${'The latest comment is long. '.repeat(20)}End of the latest comment. ${longRoute}` } });
      append({ kind: 'added', item: 14, at: '2026-10-01T12:40:00.000Z', run: null, because: null,
        detail: { text: 'A check set aside', pass: 'It was needed here', how: 'self', path: 'Screens', source: { kind: 'none' } } });
      append({ kind: 'excluded', item: 14, at: '2026-10-03T10:10:00.000Z', run: null, because: null,
        detail: { version: 1, generation: 0, reason: `Not needed in this task: ${longRoute}`, trigger: 'found' } });
      append({ kind: 'added', item: 15, at: '2026-10-01T12:50:00.000Z', run: null, because: null,
        detail: { text: 'The single result wraps its comment', pass: `Its result is read whole. ${longRoute}`, how: 'self', path: 'Screens', source: { kind: 'none' } } });
      append({ kind: 'ok', item: 15, at: '2026-10-03T10:20:00.000Z', run: null, because: null,
        detail: { version: 1, generation: 0, receivedVersion: 1, receivedGeneration: 0, how: 'self', via: 'ok',
          note: `One result, one comment: ${longRoute}` } });
      const catalog = db.prepare('INSERT INTO check_catalog_events(seq,project_task_id,entry,kind,definition,at,actor,source_task_id,run_id) VALUES (?,?,?,?,?,?,?,NULL,NULL)');
      const actor = JSON.stringify({ kind: 'user' });
      catalog.run(1, project_task_id, '/Screens', 'folder', JSON.stringify({ path: 'Screens', when: 'When a screen changes' }), '2026-09-25T00:00:00.000Z', actor);
      catalog.run(2, project_task_id, 'K2', 'added', JSON.stringify({ path: 'Screens', when: 'When a screen changes',
        text: 'The check list wraps its words', pass: `The pass condition is read whole: ${longRoute}`, how: 'self', from: ['T112'] }),
        '2026-09-25T00:00:00.000Z', actor);
    });
  } finally { control.close(); }
});

checklistPlaceTest('the desktop checklist switches past verdicts, survives navigation, and opens the project catalog', async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, runtime, '?task=T111&agent=1');
  const report = page.locator('[data-report-key="log:T111:checklist-viewer-file"]');
  const file = report.getByRole('link', { name: 'Reference text' });
  if (!await file.isVisible()) await report.locator('button[aria-expanded]').click();
  await file.click();
  const scroll = page.locator('[data-inbox-file-scroll]');
  await expect(scroll).toContainText('Reference line 179');
  await scroll.hover();
  await page.mouse.wheel(0, 550);
  await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBe(550);

  // History lists this check even while the file stands in the neighbouring tab.
  await page.getByRole('button', { name: /The long comment keeps its place/ }).click();
  await expect(scroll).toHaveCount(0);
  const stage = page.locator('[data-check-stage="T111/C13"]');
  await expect(stage).toBeVisible();
  await stage.locator('[data-check-history-toggle]').click();
  const older = stage.locator('[data-check-history-row="1"]');
  await older.click();
  await expect(older).toHaveAttribute('aria-pressed', 'true');
  await expect(stage.locator('[data-past-verdict-banner]')).toBeVisible();
  await expect(stage.locator('[data-verdict-note="ng"]')).toContainText('End of the first comment.');
  await page.goBack();
  await expect(stage.locator('[data-past-verdict-banner]')).toHaveCount(0);
  await page.goBack();
  await expect(scroll).toBeVisible();
  await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBe(550);
  await page.goForward();
  await expect(page.getByRole('tab', { name: 'The long comment keeps its place', selected: true })).toBeVisible();
  await expect(stage).toBeVisible();

  await page.setViewportSize({ width: 1000, height: 900 });
  await expect(stage).toBeVisible();
  await expect(scroll).toHaveCount(0);
  await page.reload();
  await expect(stage).toBeVisible();

  const direct = new URL(page.url());
  direct.searchParams.set('view', 'checklist:T111');
  await page.goto(direct.href);
  await expect(page.locator('[data-inbox-tab="checklist"][data-active]')).toBeVisible();
  await expect(page.locator('[data-check-stage="T111/C1"]')).toBeVisible();

  // The check catalog is opened from Overview in a window beside another face.
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, runtime, '?face=analysis&task=T111&agent=1');
  const sideWindow = page.locator('aside[data-reader-mode="embedded"]');
  const center = page.locator('[data-desk-slot="center.top"]');
  const right = page.locator('[data-desk-slot="right.top"]');
  const overview = center.locator('[data-desk-tab="task-overview"]');
  const catalog = page.locator('[data-check-catalog]');
  await expect(sideWindow.locator('[data-checklist-toggle]')).toHaveCount(0);
  await sideWindow.locator('[data-reader-overview-button]').click();
  await expect(overview.getByRole('tab')).toHaveAttribute('aria-selected', 'true');
  const checks = center.locator('[data-inbox-widget="checklist"]');
  await checks.getByRole('button', { name: /^Turn 1 / }).click();
  await checks.getByRole('button', { name: /The long comment keeps its place/ }).click();
  await expect(right.locator('[data-desk-tab^="checklist"]').getByRole('tab')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('[data-check-stage="T111/C13"]')).toBeVisible();
  await page.locator('[data-check-source-btn]').click();
  await expect(page.getByRole('tab', { name: /List of checks/ })).toHaveAttribute('aria-selected', 'true');
  await expect(catalog).toBeVisible();
  const catalogCheck = catalog.locator('[data-check="K2"]');
  await expect(catalogCheck.locator('[data-check-detail]')).toBeVisible();
  await expectWrapped(catalogCheck);
  await expect(catalog.locator('[data-seg="project"]')).toHaveAttribute('aria-current', 'true');
  await catalog.locator('[data-seg="all"]').click();
  await expect(page).not.toHaveURL(/scope%3Dproject/);
  const source = catalogCheck.getByRole('button', { name: 'T112' });
  await source.click();
  await expect(page).toHaveURL(/task=T112/);
  await expect(right.locator('[data-desk-tab="task:T112"]').getByRole('tab')).toHaveAttribute('aria-selected', 'true');
  await expect(catalog).toBeVisible();
  await expect(catalog.locator('[data-seg="all"]')).toHaveAttribute('aria-current', 'true');
  await page.goBack();
  await expect(page).toHaveURL(/face=analysis.*task=T111|task=T111.*face=analysis/);
  await expect(catalog.locator('[data-seg="all"]')).toHaveAttribute('aria-current', 'true');
  await page.keyboard.press('Escape');
  await expect(catalog).toHaveCount(0);

  // Open the catalog from the Overview checklist gear and close its tab separately.
  await open(page, runtime, '?face=analysis&task=T111&agent=1');
  await sideWindow.locator('[data-reader-overview-button]').click();
  await expect(overview.getByRole('tab')).toHaveAttribute('aria-selected', 'true');
  await center.locator('[data-inbox-widget="checklist"] [data-check-catalog-open]').click();
  await expect(page.getByRole('tab', { name: /List of checks/ })).toHaveAttribute('aria-selected', 'true');
  await expect(catalog.locator('[data-seg="all"]')).toHaveAttribute('aria-current', 'true');
  await page.locator('[data-desk-tab^="check-catalog"] [data-inbox-tab-close]').click();
  await expect(catalog).toHaveCount(0);
  await expect(overview.getByRole('tab')).toHaveAttribute('aria-selected', 'true');
  await right.locator('[data-desk-tab="task:T111"] [role="tab"]').click();
  await expect(sideWindow.locator('[data-report-key="log:T111:checklist-viewer-file"]')).toBeVisible();
});

checklistPlaceTest.describe('phone task details', () => {
  checklistPlaceTest.use({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });

  checklistPlaceTest('closing a long checklist keeps the pressed row in place and the header out of sight', async ({ page, runtime }) => {
    await open(page, runtime, '?task=T111&agent=1');
    const reader = page.locator('aside[data-reader-mode="sheet"]');
    await reader.locator('[data-reader-grow]').tap();
    await reader.locator('[data-phone-switch]').tap();
    const checklist = reader.locator('[data-phone-details] [data-inbox-widget="checklist"]');
    await checklist.locator('[data-widget-fold-head]').tap();
    const more = checklist.locator('[data-widget-more]').first();
    await more.tap();
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await settleMotion(page, reader, true);
    const column = reader.locator('[data-reader-content]');
    await more.evaluate(button => button.scrollIntoView({ block: 'start' }));
    const header = reader.locator('[data-reader-header]');
    await expect(header).toHaveAttribute('data-reader-header', 'hidden');
    await settleMotion(page, reader, true);
    const firstExtraCheck = checklist.getByRole('button', { name: 'Waiting check 4', exact: true });
    expect((await firstExtraCheck.boundingBox())!.y).toBeLessThan((await column.boundingBox())!.y);
    await expect(more).toBeInViewport();
    const top = (await more.boundingBox())!.y;
    await keepShot(page, 'phone-checklist-before-close');

    await more.tap();
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await settleMotion(page, reader, true);
    expect(Math.abs((await more.boundingBox())!.y - top)).toBeLessThanOrEqual(1);
    await expect(header).toHaveAttribute('data-reader-header', 'hidden');
    await keepShot(page, 'phone-checklist-after-close');
  });
});

const shortDetails = readOnlyTest(root => {
  const control = new ControlStore(root);
  try {
    control.write(db => {
      const { id } = db.prepare("SELECT id FROM tasks WHERE external_id='T115'").get()!;
      for (let item = 1; item <= 38; item++) {
        appendChecklistEvent(db, String(id), { kind: 'added', item, at: '2026-10-01T12:00:00.000Z', run: null, because: null,
          detail: { text: `Synthetic check ${item}`, pass: 'The check is complete', how: 'self', path: null, source: { kind: 'none' } } });
      }
    });
  } finally { control.close(); }
});

async function openLongPhoneChecklist(page: import('@playwright/test').Page, runtime: Parameters<typeof open>[1]) {
  await open(page, runtime, '?task=T115&agent=1');
  const reader = page.locator('aside[data-reader-mode="sheet"]');
  const grow = reader.locator('[data-reader-grow]');
  if (await grow.isVisible()) await grow.tap();
  await reader.locator('[data-phone-switch]').tap();
  const checklist = reader.locator('[data-phone-details] [data-inbox-widget="checklist"]');
  await checklist.locator('[data-widget-fold-head]').tap();
  await settleMotion(page, reader, true);
  const more = checklist.locator('[data-widget-more]');
  await more.tap();
  await settleMotion(page, reader, true);
  await more.evaluate(button => button.scrollIntoView({ block: 'start' }));
  const header = reader.locator('[data-reader-header]');
  await expect(header).toHaveAttribute('data-reader-header', 'hidden');
  await settleMotion(page, reader, true);
  await expect(more).toBeInViewport();
  return { reader, more, header };
}

shortDetails.describe('a checklist that fits after closing', () => {
  shortDetails.use({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });

  shortDetails('the pressed row glides into view when the closed checklist fits on screen', async ({ page, runtime }, info) => {
    const { reader, more, header } = await openLongPhoneChecklist(page, runtime);
    const before = (await more.boundingBox())!.y;
    await keepShot(page, 'fitting-checklist-before-close');

    await more.evaluate(button => {
      const frames: Array<{ ms: number; y: number }> = [];
      button.addEventListener('click', () => {
        const start = performance.now();
        const sample = () => {
          const ms = performance.now() - start;
          frames.push({ ms, y: button.getBoundingClientRect().top });
          if (ms < 500) requestAnimationFrame(sample);
          else button.dispatchEvent(new CustomEvent('checklist-position-sampled', { detail: frames }));
        };
        requestAnimationFrame(sample);
      }, { once: true, capture: true });
    });
    const [frames] = await Promise.all([
      more.evaluate(button => new Promise<Array<{ ms: number; y: number }>>(resolve => {
        button.addEventListener('checklist-position-sampled', event => resolve((event as CustomEvent).detail), { once: true });
      })),
      more.tap(),
    ]);
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await expect(header).toHaveAttribute('data-reader-header', 'shown');
    const column = reader.locator('[data-reader-content]');
    const range = await column.evaluate(element => ({ top: element.scrollTop, max: element.scrollHeight - element.clientHeight }));
    const after = (await more.boundingBox())!.y;
    await keepShot(page, 'fitting-checklist-after-close');
    await info.attach('checklist-position', { contentType: 'application/json', body: JSON.stringify({ before, after, range, frames }) });
    expect(range).toEqual({ top: 0, max: 0 });
    expect(Math.abs(before - after)).toBeGreaterThan(16);
    const low = Math.min(before, after);
    const high = Math.max(before, after);
    expect(frames.some(({ y }) => y > low + 3 && y < high - 3)).toBe(true);
    expect(frames.every(({ y }) => y >= low - 1 && y <= high + 1)).toBe(true);
  });

  shortDetails('interrupting a checklist close keeps the row steady on reopening and on return from History', async ({ page, runtime }, info) => {
    for (const action of ['reopen', 'reopen-after-glide', 'history'] as const) {
      const { reader, more } = await openLongPhoneChecklist(page, runtime);
      // Locator clicks wait for a steady target. Use the live buttons within consecutive browser frames.
      const trace = await more.evaluate(async (button: HTMLButtonElement, action) => {
        const column = button.closest<HTMLElement>('[data-reader-content]')!;
        const history = column.querySelector<HTMLButtonElement>('[data-inbox-tab="history"]')!;
        const details = column.querySelector<HTMLButtonElement>('[data-phone-switch]')!;
        const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        const sample = () => {
          const rect = button.getBoundingClientRect();
          return { y: rect.top, max: column.scrollHeight - column.clientHeight,
            visible: button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)) };
        };
        const expanded = sample();
        button.click();
        await frame();
        const closing = sample();
        if (action === 'reopen-after-glide') {
          for (let index = 0; index < 8 && Math.abs(sample().y - expanded.y) < 12; index++) await frame();
        }
        const pressed = sample();
        if (action === 'history') {
          history.click();
          await frame();
          details.click();
        } else button.click();
        const frames = [];
        for (let index = 0; index < 16; index++) {
          await frame();
          frames.push(sample());
        }
        return { expanded, closing, pressed, frames };
      }, action);
      await settleMotion(page, reader, true);
      const rested = (await more.boundingBox())!.y;
      await info.attach(`checklist-interruption-${action}`, { contentType: 'application/json', body: JSON.stringify({ ...trace, rested }) });
      expect(trace.closing.max).toBe(0);
      if (action !== 'history') {
        if (action === 'reopen-after-glide') expect(Math.abs(trace.pressed.y - trace.expanded.y)).toBeGreaterThan(8);
        await expect(more).toHaveAttribute('aria-expanded', 'true');
        expect.soft(Math.max(...trace.frames.map(({ max }) => max))).toBeLessThanOrEqual(trace.expanded.max);
        expect.soft(Math.abs(rested - trace.expanded.y)).toBeLessThanOrEqual(1);
        const low = Math.min(trace.pressed.y, rested) - 2;
        const high = Math.max(trace.pressed.y, rested) + 2;
        expect.soft(trace.frames.every(({ y, visible }) => visible && y >= low && y <= high)).toBe(true);
      } else {
        await expect(more).toHaveAttribute('aria-expanded', 'false');
        expect.soft(Math.max(...trace.frames.map(({ y }) => Math.abs(y - rested)))).toBeLessThanOrEqual(1);
      }
    }
  });
});

checklistPlaceTest("a phone checklist tab switches past verdicts, survives reload and resize, and returns focus on Back and Escape", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, runtime, '?task=T111&agent=1');
  const reader = page.locator('aside[data-reader-mode=sheet]');
  const detailsTab = reader.locator('[data-phone-switch]');
  const historyTab = reader.locator('[data-reader-entry="task"]');
  const panel = page.locator('[data-viewer-dock-sheet][data-open]').filter({ has: page.locator('[data-phone-panel="checklist"]') });
  const stage = panel.locator('[data-check-stage="T111/C13"]');

  await detailsTab.click();
  const checkSection = reader.locator('[data-inbox-widget="checklist"]');
  // Expand the Checks card and the turn that recorded the verdict.
  await checkSection.locator('[data-widget-fold-head]').click();
  await checkSection.getByRole('button', { name: /^Turn 1 / }).click();
  await checkSection.getByRole('button', { name: /The long comment keeps its place/ }).click();
  await expect(stage).toBeVisible();
  expect(new URL(page.url()).searchParams.get('view')).toBe('checklist:T111/C13');

  // Switch to the earlier NG verdict through the inline history toggle, which collapses after picking on phone.
  const historyToggle = stage.locator('[data-check-history-toggle]');
  await historyToggle.click();
  await stage.locator('[data-check-history-row="1"]').click();
  await expect(stage.locator('[data-check-history-rail]')).toHaveCount(0);
  await expect(stage.locator('[data-verdict-note="ng"]')).toContainText('End of the first comment.');
  await expect(page).toHaveURL(url => url.searchParams.get('view') === 'checklist:T111/C13@14');

  await page.reload();
  await expect(stage.locator('[data-verdict-note="ng"]')).toContainText('End of the first comment.');
  const verdictUrl = page.url();
  const steps = await page.evaluate(() => history.length);
  await page.setViewportSize({ width: 1000, height: 900 });
  const desktop = page.locator('[data-inbox="columns"]');
  const desktopStage = desktop.locator('[data-check-stage="T111/C13"]');
  await expect(desktop.getByRole('tab', { name: 'The long comment keeps its place', selected: true })).toBeVisible();
  await expect(desktopStage.locator('[data-verdict-note="ng"]')).toContainText('End of the first comment.');
  await expect(desktopStage.locator('[data-check-history-row="1"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(verdictUrl);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(stage.locator('[data-verdict-note="ng"]')).toContainText('End of the first comment.');
  await expect(stage.locator('[data-check-history-row="1"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(verdictUrl);
  expect(await page.evaluate(() => history.length)).toBe(steps);

  await historyToggle.focus();
  await page.goBack();
  await expect(stage.locator('[data-verdict-note="ok"]')).toBeVisible();
  expect(new URL(page.url()).searchParams.get('view')).toBe('checklist:T111/C13');
  await page.goBack();
  await expect(stage).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get('view')).toBeNull();

  // A reload discards the original opener. Reopen from a focused control to verify focus return.
  await historyTab.focus();
  await page.goForward();
  await expect(stage).toBeVisible();
  await historyToggle.focus();
  await page.goBack();
  await expect(stage).toHaveCount(0);
  await expect(historyTab).toBeFocused();

  await detailsTab.focus();
  await page.goForward();
  await expect(stage).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(stage).toHaveCount(0);
  await expect(reader).toBeVisible();
  await expect(detailsTab).toBeFocused();

  // A bare checklist URL (without an item ID) reopens the checklist tab on phone.
  const direct = new URL(page.url());
  direct.searchParams.set('view', 'checklist:T111');
  await page.goto(direct.href);
  await expect(panel.locator('[data-check-stage="T111/C1"]')).toBeVisible();
  await expect(panel.locator('[data-inbox-tab="checklist"][data-active]')).toBeVisible();
});

async function expectWrapped(root: import('@playwright/test').Locator) {
  const blocks = root.locator('p, dd', { hasText: longRoute });
  expect(await blocks.count()).toBeGreaterThan(0);
  expect(await blocks.evaluateAll(elements => elements.filter(each => each.scrollWidth > each.clientWidth + 1).map(each => each.textContent))).toEqual([]);
}

checklistPlaceTest('the phone checklist wraps long text and Escape closes the tab before the sheet', async ({ page, runtime }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, runtime, '?agent=1');
  const sourceTask = page.locator('[data-read="T111"]');
  await sourceTask.click();
  const reader = page.locator('[data-reader-mode=sheet]');
  const historyTab = reader.locator('[data-reader-entry="task"]');
  const detailsTab = reader.locator('[data-phone-switch]');
  const checkSection = reader.locator('[data-inbox-widget="checklist"]');

  // Open an item from Details (or directly for excluded items hidden from Details) and verify wrapping at 390px and 320px.
  await detailsTab.click();
  await checkSection.locator('[data-widget-more]').last().click();
  await checkSection.getByRole('button', { name: /The long comment keeps its place/ }).click();
  const stage = reader.locator('[data-check-stage]');
  for (const [width, height] of [[390, 844], [320, 700]] as const) {
    await page.setViewportSize({ width, height });
    await expect(stage.locator('h2')).toHaveText('The long comment keeps its place');
    await stage.locator('details summary').click();
    await expectWrapped(stage);
    await stage.locator('details summary').click();
  }

  await detailsTab.click();
  await checkSection.getByRole('button', { name: /The single result wraps its comment/ }).click();
  for (const [width, height] of [[390, 844], [320, 700]] as const) {
    await page.setViewportSize({ width, height });
    await expect(stage.locator('h2')).toHaveText('The single result wraps its comment');
    await stage.locator('details summary').click();
    await expectWrapped(stage);
    await stage.locator('details summary').click();
  }

  const excludedUrl = new URL(page.url());
  excludedUrl.searchParams.set('view', 'checklist:T111/C14');
  await page.goto(excludedUrl.href);
  for (const [width, height] of [[390, 844], [320, 700]] as const) {
    await page.setViewportSize({ width, height });
    await expect(stage.locator('h2')).toHaveText('A check set aside');
    await stage.locator('details summary').click();
    await expectWrapped(stage);
    await stage.locator('details summary').click();
  }

  await page.setViewportSize({ width: 390, height: 844 });
  // First Escape returns from the opened item to History (same rule as desktop); second Escape closes the phone sheet.
  await page.keyboard.press('Escape');
  await expect(stage).toHaveCount(0);
  await expect(reader).toBeVisible();
  await expect(historyTab).toBeFocused();
  expect(new URL(page.url()).searchParams.get('view')).toBeNull();
  await page.keyboard.press('Escape');
  await expect(sourceTask).toBeVisible();
  await expect(reader).toHaveCount(0);
  expect(new URL(page.url()).searchParams.has('task')).toBe(false);
});

reportLoadingTest('Reader history starts beside its view, reopens from cache, and waits only for a missing past page at 1280px', async ({ page, runtime }) => {
  seedReportRange(runtime.root);
  await page.setViewportSize({ width: 1280, height: 844 });
  const calls: string[] = [];
  let releaseView!: () => void, releaseHistory!: () => void, releasePast!: () => void;
  const viewGate = new Promise<void>(resolve => { releaseView = resolve; });
  const historyGate = new Promise<void>(resolve => { releaseHistory = resolve; });
  const pastGate = new Promise<void>(resolve => { releasePast = resolve; });
  let failingPast = false;
  await page.route("**/api/task/view?**", async route => {
    if (new URL(route.request().url()).searchParams.get("task") !== "T111") return route.continue();
    const response = await route.fetch(); await viewGate; await route.fulfill({ response });
  });
  await page.route("**/api/task/history?**", async route => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("task") !== "T111") return route.continue();
    calls.push(url.search);
    const response = await route.fetch();
    if (url.searchParams.has("before")) {
      await pastGate;
      if (failingPast) return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "unavailable", message: "Past page unavailable", retry: "reread" } }) });
    } else await historyGate;
    await route.fulfill({ response });
  });
  try {
    await open(page, runtime, "?task=T111");
    // View is held: waiting for it before starting History would fail here.
    await expect.poll(() => calls.length).toBe(1);
    releaseView();
    const reader = page.locator("aside[data-reader-mode]");
    // One placeholder stands for all of it until both are here.
    await expect(reader.locator('[data-skeleton="reports"]')).toBeAttached();
    await expect(reader.locator('[data-skeleton="reportLines"]')).toHaveCount(0);
    releaseHistory();
    await expect(reader.locator('[data-skeleton="reports"]')).toHaveCount(0);
    await expect(reader.locator('[data-report-key="log:T111:L-history-119"]')).toBeAttached();
    const heldCalls = calls.length;
    await reader.getByRole("button", { name: "Close details" }).click();
    await page.locator('[data-read="T111"]').click();
    await expect(reader.locator('[data-report-key="log:T111:L-history-119"]')).toBeAttached();
    expect(calls).toHaveLength(heldCalls);
    // Keep a DOM identity from the already read page while the past page is pending and fails.
    await reader.locator('[data-report-key="log:T111:L-history-100"]').evaluate(el => {
      (window as unknown as { retainedReport: Element }).retainedReport = el;
    });
    failingPast = true;
    // Wait for progressive first-screen mounting to finish so the pagination sentinel observer is armed and bottom stays at the end.
    await expect(reader.locator('[data-report-feed]')).toHaveAttribute('data-history-ready', 'true');
    const area = reader.locator("[data-reader-content]");
    await area.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await expect.poll(() => calls.some(call => call.includes("before="))).toBe(true);
    await expect(reader.locator('[data-skeleton="reportLines"]')).toBeAttached();
    expect(await page.evaluate(() => (window as unknown as { retainedReport: Element }).retainedReport.isConnected)).toBe(true);
    releasePast();
    await expect(reader.getByText("Could not read earlier History", { exact: false }).first()).toBeAttached();
    expect(calls.filter(call => call.includes('before='))).toHaveLength(1);
    expect(await page.evaluate(() => (window as unknown as { retainedReport: Element }).retainedReport.isConnected)).toBe(true);
    await expect(reader.locator('[data-skeleton="reports"], [data-skeleton="reportLines"]')).toHaveCount(0);
    failingPast = false;
    await reader.getByRole("button", { name: "Retry", exact: true }).last().click();
    await expect(reader.locator('[data-report-key="log:T111:L-history-0"]')).toBeAttached();
  } finally { releaseView(); releaseHistory(); releasePast(); }
});

reportLoadingTest('a real appended report keeps reading position and header visibility at 390px', async ({ page, runtime }) => {
  seedReportRange(runtime.root);
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, runtime, "?task=T111");
  const area = page.locator("[data-reader-content]");
  await expect(area.locator('[data-report-key="log:T111:L-history-100"]')).toBeAttached();
  await area.evaluate(el => { el.scrollTop = 600; });
  await settleMotion(page);
  const header = page.locator("[data-reader-header]");
  await expect(header).toHaveAttribute("data-reader-header", "hidden");
  const before = await area.evaluate(el => {
    const row = [...el.querySelectorAll<HTMLElement>("[data-report-key]")].find(row => row.getBoundingClientRect().top >= el.getBoundingClientRect().top)!;
    row.dataset.retainedAnchor = "";
    return row.getBoundingClientRect().top - el.getBoundingClientRect().top;
  });
  patchTask(runtime.root, "T111", { logs: [{ id: "L-history-arrival", at: "2026-10-19T09:00:00.000Z", kind: "reported", actor: { kind: "human" }, fromState: null, toState: null, title: "New report", description: "Arrived while reading" }] });
  await expect(area.locator('[data-report-key="log:T111:L-history-arrival"]')).toBeAttached();
  await settleMotion(page);
  const after = await area.evaluate(el => el.querySelector("[data-retained-anchor]")!.getBoundingClientRect().top - el.getBoundingClientRect().top);
  expect(Math.abs(after - before)).toBeLessThanOrEqual(1);
  await expect(header).toHaveAttribute("data-reader-header", "hidden");
  // Republishing an unchanged body is not a newly missing report range.
  patchTask(runtime.root, "T111", {});
  await settleMotion(page);
  await expect(area.locator('[data-skeleton="reports"], [data-skeleton="reportLines"]')).toHaveCount(0);
});

reportLoadingTest('an own Run finishing keeps the report being read through title growth and revalidation failure at 390px', async ({ page, runtime }) => {
  seedReportRange(runtime.root);
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, runtime, "?task=T111");
  const area = page.locator("[data-reader-content]");
  await expect(area.locator('[data-report-key="log:T111:L-history-100"]')).toBeAttached();
  await area.evaluate(el => { el.scrollTop = 600; });
  await settleMotion(page);
  const before = await area.evaluate(el => {
    const row = [...el.querySelectorAll<HTMLElement>("[data-report-key]")].find(row => row.getBoundingClientRect().top >= el.getBoundingClientRect().top)!;
    row.dataset.retainedAnchor = "";
    return { top: row.getBoundingClientRect().top - el.getBoundingClientRect().top, title: el.querySelector<HTMLElement>("[data-head-title]")!.offsetHeight };
  });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let rereading = false;
  await page.route("**/api/task/history?**", async route => {
    if (new URL(route.request().url()).searchParams.get("task") !== "T111") return route.continue();
    rereading = true; await gate;
    await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "unavailable", message: "Revalidation unavailable", retry: "reread" } }) });
  });
  const live = await (await page.request.get(`${runtime.origin}/api/workspace/live`)).json();
  const placement = live.placements.find((p: { taskId: string; responsible: boolean }) => p.taskId === "T111" && p.responsible);
  const task = live.tasks.find((t: { id: string }) => t.id === "T111");
  await area.evaluate(el => {
    const state = window as unknown as { reportReflowed: boolean; observeReport: boolean };
    state.reportReflowed = false; state.observeReport = true;
    const row = el.querySelector("[data-retained-anchor]")!;
    const sample = () => {
      if (!state.observeReport) return;
      // Existing rows must not also glide while scroll anchoring holds them in place.
      if (row.getAnimations().some(animation => animation.playState === "running" &&
        (animation.effect as KeyframeEffect).getKeyframes().some(frame => "transform" in frame))) state.reportReflowed = true;
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  seedReviewRun(runtime.root, "T111", placement.id, task.hash);
  await expect.poll(() => rereading).toBe(true);
  await expect.poll(() => area.locator("[data-head-title]").evaluate(el => (el as HTMLElement).offsetHeight)).toBeGreaterThan(before.title);
  release();
  await settleMotion(page);
  await expect(area.getByText("Could not reload the latest information", { exact: false }).first()).toBeAttached();
  await settleMotion(page);
  const after = await area.evaluate(el => ({ top: el.querySelector("[data-retained-anchor]")!.getBoundingClientRect().top - el.getBoundingClientRect().top,
    title: el.querySelector<HTMLElement>("[data-head-title]")!.offsetHeight }));
  expect(await page.evaluate(() => {
    const state = window as unknown as { reportReflowed: boolean; observeReport: boolean };
    state.observeReport = false; return state.reportReflowed;
  })).toBe(false);
  expect(after.title).toBeGreaterThan(before.title);
  expect(Math.abs(after.top - before.top)).toBeLessThanOrEqual(1);
  await expect(area.locator('[data-skeleton="reports"], [data-skeleton="reportLines"]')).toHaveCount(0);
});

const requestNote = { title: 'History title distinct from the instruction', description: 'Independent summary for readers. '.repeat(6).trim() };
const notedInstructionTest = readOnlyTest(root => seedInstruction(root, requestNote));
notedInstructionTest('one Request retains its note and nested delivered body at 390px',async({page,runtime},info)=>{
 await page.setViewportSize({width:390,height:900});
 await open(page,runtime,'?task=T111&agent=1');
 const row=page.locator('[data-report-key="request:review-instruction"]');await expect(row).toHaveCount(1);
 const toggle=row.locator('button[aria-expanded]').first();if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
 await expect(row.locator('[data-row-words]')).toContainText(requestNote.title);
 await expect(row.getByText(requestNote.description,{exact:true})).toBeVisible();
 await settleMotion(page,row);
 const body=row.getByRole('button',{name:'Body sent to the agent'});await expect(body).toHaveAttribute('aria-expanded','false');
 await page.screenshot({path:info.outputPath(`note-open.png`)});
 await body.click();await settleMotion(page,row);
 await expect(row.getByText('The complete send-back',{exact:false})).toBeInViewport();
 await page.screenshot({path:info.outputPath(`note-body.png`)});
 await page.reload();await expect(row).toHaveCount(1);await expect(row.locator('[data-row-words]')).toContainText(requestNote.title);
 await expect(body).toHaveAttribute('aria-expanded','false');
 const events=(await(await page.request.get(`${runtime.origin}/api/task/history?task=T111&mode=latest`)).json()).events.filter((e:{id:string})=>e.id==='review-instruction');
 expect(events).toHaveLength(1);expect(events[0].note).toEqual(requestNote);expect(events[0].summary).toBe(`${instructionText}\nThe complete send-back`);
});


// N6: the Task's own body and History are independently qualified reads. A cursor refusal must be visible,
// without withdrawing the permitted body or silently retrying a full History GET.
test.describe('qualified History refusal', () => {
  test.use({ isolated: true, fixedTime: false });
  for (const status of [403, 404] as const) test(`after ${status} keeps the permitted Task body and shows History failure`, async ({ page, runtime }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const id = 'T114', body = `N6 permitted body for ${status}`;
    // Cursor-only refusal needs a closed history; an open review correctly requires a whole refresh.
    patchTask(runtime.root, id, { values: { notes: body }, state: "doing", userRequested: true });
    await open(page, runtime, `?agent=1&task=${id}`);
    // The task's own text is its Context page; the History tab comes back from it to the reports.
    const reader = page.locator('aside[data-reader-mode]'), own = reader.locator('[data-task-about]');
    await openAbout(reader);
    await expect(own).toContainText(body);
    await reader.locator('[data-reader-entry="task"]').click();
    await expect(reader.locator("[data-report-feed]")).toHaveAttribute("data-history-ready", "true");
    const initialHistory = await (await page.request.get(runtime.origin + `/api/task/history?task=${id}&mode=latest`)).json();
    expect(initialHistory.events.some((event: { open?: boolean }) => event.open)).toBe(false);
    const requests: { url: string; status: number; cursorRead: boolean }[] = [];
    await page.route('**/api/task/history?**', async route => {
      const url = new URL(route.request().url());
      if (url.searchParams.get('task') !== id) return route.continue();
      const cursorRead = url.searchParams.has('since');
      requests.push({ url: url.href, status, cursorRead });
      if (cursorRead) return route.fulfill({ status, json: { error: { code: status === 403 ? 'forbidden' : 'not_found', message: 'History refused', retry: 'fix' } } });
      return route.continue();
    });
    patchTask(runtime.root, id, { logs: [{ id: crypto.randomUUID(), kind: 'reported', at: new Date().toISOString(),
      actor: { kind: 'human' }, fromState: null, toState: null, title: 'N6 append', description: 'Actual append reaches the cursor transport' }] });
    await expect.poll(() => requests.filter(r => r.cursorRead).length).toBe(1);
    await expect(reader.locator('[data-report-feed] [data-read-failure]')).toBeVisible();
    await openAbout(reader);
    await expect(own).toContainText(body);
    await expect(own).toBeVisible();
    await page.waitForTimeout(500);
    expect(requests.filter(r => !r.cursorRead)).toHaveLength(0);
    await info.attach('N6-cursor-refusal-body-and-HTTP', { body: JSON.stringify({ requests, body, DOM: await reader.innerText() }), contentType: 'application/json' });
  });
});

// N5: the regular Retry button must obtain the complete anchor before the cut History.
test.describe('N5 Retry anchor order', () => {
  test.use({ isolated: true, fixedTime: false });
  test('Retry obtains the live anchor before recovering History after protection loss', async ({ page, runtime }, info) => {
    await open(page, runtime, '?task=T111&agent=1');
    const feed = page.locator('[data-report-feed]');
    await expect(feed).toHaveAttribute('data-history-ready', 'true');
    await page.evaluate(() => {
      const root = document.getElementById('root')!;
      const key = Object.keys(root).find(key => key.startsWith('__reactContainer'))!;
      let client: any; const seen = new Set();
      const visit = (fiber: any) => { if (!fiber || seen.has(fiber) || client) return; seen.add(fiber);
        if (fiber.memoizedProps?.client?.getQueryCache) client = fiber.memoizedProps.client;
        visit(fiber.child); visit(fiber.sibling); visit(fiber.stateNode?.current); };
      visit((root as any)[key]);
      if (!client) throw Error('Mounted QueryClient missing');
      (window as any).n5Client = client;
    });
    let failing = true, anchorHeld: (() => Promise<void>) | undefined;
    const http: { path: string; method: string }[] = [];
    await page.route('**/api/task/history?**', async route => {
      http.push({ path: new URL(route.request().url()).pathname, method: route.request().method() });
      if (failing) return route.fulfill({ status: 503, json: { error: { code: 'unavailable', message: 'N5 History unavailable', retry: 'later' } } });
      return route.continue();
    });
    await page.evaluate(async () => {
      const c = (window as any).n5Client, root = c.getQueryData(['index']).root;
      const q = c.getQueryCache().find({ queryKey: ['task-history', root, 'T111'], exact: true });
      try { await c.fetchQuery({ ...q.options, staleTime: 0 }); } catch {}
    });
    await expect(feed.locator('[data-read-failure]')).toBeVisible();
    // The refusal must commit before this deliberate Query retirement can lose its protection.
    // Natural retention and pre-commit removal faults are covered separately in native IDB.
    await page.evaluate(() => { (window as any).n5BeforeToken = null; });
    const oldToken = await page.evaluate(() => new Promise(resolve => { const r = indexedDB.open('alpacawork-read-checkpoint', 3); r.onsuccess = () => { const db = r.result, tx = db.transaction('control'), read = tx.objectStore('control').get('current'); read.onsuccess = () => resolve(read.result?.epoch); tx.oncomplete = () => db.close(); }; }));
    await page.evaluate(token => { (window as any).n5BeforeToken = token; }, oldToken);
    await page.route('**/api/task/view?task=T112', route => route.fulfill({ status: 403,
      json: { error: { code: 'forbidden', message: 'N5 C refused', retry: 'fix' } } }));
    await page.evaluate(async () => {
      const c = (window as any).n5Client, root = c.getQueryData(['index']).root;
      const template = c.getQueryCache().find({ queryKey: ['task', root, 'T111'], exact: true });
      const q = c.getQueryCache().build(c, { ...template.options, queryHash: undefined, queryKey: ['task', root, 'T112'],
        queryFn: async () => { const response = await fetch('/api/task/view?task=T112'); const body = await response.json();
          throw Object.assign(new Error(body.error.message), body.error); } });
      try { await q.fetch(); } catch {}
    });
    // Wait for the production persistence writer's refusal transaction (not just request success).
    await page.waitForFunction(() => new Promise<boolean>(resolve => {
      const r = indexedDB.open('alpacawork-read-checkpoint', 3);
      r.onsuccess = () => { const db = r.result, tx = db.transaction('control'), request = tx.objectStore('control').get('current');
        request.onsuccess = () => resolve(!!request.result?.epoch && request.result.epoch !== (window as any).n5BeforeToken); tx.oncomplete = () => db.close(); };
      r.onerror = () => resolve(false);
    }));
    http.length = 0;
    await page.route('**/api/workspace/live', async route => {
      http.push({ path: '/api/workspace/live', method: route.request().method() });
      anchorHeld = () => route.continue();
    });
    await page.evaluate(() => { const c = (window as any).n5Client, root = c.getQueryData(['index']).root;
      c.removeQueries({ queryKey: ['task', root, 'T112'], exact: true }); });
    failing = false;
    await feed.locator('[data-read-failure]').getByRole('button').click();
    await expect.poll(() => http.map(row => row.path)).toEqual(['/api/workspace/live']);
    await anchorHeld!();
    await expect(feed).toHaveAttribute('data-history-ready', 'true');
    await expect.poll(() => http.map(row => row.path)).toEqual(['/api/workspace/live', '/api/task/history']);
    expect(http.every(row => row.method === 'GET')).toBe(true);
    await info.attach('N5-HTTP-order', { body: JSON.stringify(http), contentType: 'application/json' });
  });
});
