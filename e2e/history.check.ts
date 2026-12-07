import { projectRows } from './fixture/list-rows.ts';
import { ControlStore } from '@alpacawork/db';
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendChecklistEvent } from '@alpacawork/backend/test-dist/control/checklist-events.js';
import { seedReviewRun } from "./fixture-writes.ts";
import { expect, open, readOnlyTest, settleMotion, test } from "./fixtures.ts";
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
    const reader = page.getByRole("complementary");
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
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    // The head keeps no tab: Context is an entry under the title.
    await expect(reader.locator("header").getByRole("button", { name: /Context/ })).toHaveCount(0);
    // Every reader goes on to the screen's foot, under the coordinator's input there: a window keeps the same
    // margin all round (the app bar is as tall as puts its controls on the window's head line), over the screen
    // it is the whole screen, and on a phone it is a sheet over two thirds of the screen at first.
    const box = (await reader.boundingBox())!;
    const input = (await page.locator("[data-coordinator-folded]").boundingBox())!;
    expect(box.y + box.height).toBeGreaterThanOrEqual(input.y + input.height);
    if (width === 390) {
      expect(box.y).toBeCloseTo(height / 3, -1);
      expect(box.y + box.height).toBeGreaterThanOrEqual(height - 1);
    } else if (await reader.getAttribute("data-reader-mode") === "overlay") {
      expect(box).toEqual({ x: 0, y: 0, width, height });
    } else {
      expect(box.y).toBe(12);
      expect(box.y + box.height).toBe(height - 12);
    }
  });
}

test("the History rail joins days and stays visible beside a stuck divider", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // Two days of reports, enough for the older day's divider to stick while its rows pass under it.
  patchTask(runtime.root, 'T111', { logs: Array.from({ length: 24 }, (_, at) => ({ id: `rule-${at}`, kind: 'reported',
    at: `2026-09-2${at < 12 ? 4 : 3}T03:${String(at).padStart(2, '0')}:00.000Z`, actor: { kind: 'human' }, fromState: null, toState: null,
    title: `Report ${at}`, description: 'Checked the originals.' })) });
  await open(page, runtime, '?task=T111');
  const reader = page.getByRole('complementary');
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

for (const [width, height, full] of [[1440, 900, false], [390, 844, false]] as const) {
  test(`the title scrolls while the close band and input stay put at ${width}px${full ? " full width" : ""}`, async ({ page, runtime }) => {
    await page.setViewportSize({ width, height });
    await open(page, runtime, `?task=T111${full ? "&width=full" : ""}`);
    const reader = page.getByRole("complementary");
    const band = reader.locator(".reader-header");
    const content = reader.locator("[data-reader-content]");
    const title = content.locator("[data-head-title]");
    // The coordinator's input stands at the screen's foot, outside the reader: it stays put too.
    const input = page.locator("[data-coordinator-folded]");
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

checklistTest('the checklist entry scrolls with History and returns focus when closed', async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, runtime, '?task=T111&agent=1');
  const history = page.locator('[data-reader-content]');
  const check = history.getByRole('button', { name: /Checklist/ });
  await expect(check).toBeVisible();
  await history.evaluate(element => { element.scrollTop = 400; });
  await expect.poll(() => history.evaluate(element => element.scrollTop)).toBe(400);
  await expect(check).not.toBeInViewport();
  await history.evaluate(element => { element.scrollTop = 0; });
  await expect(check).toBeInViewport();
  await check.click();
  const viewer = page.locator('[data-viewer="checklist"][data-viewer-place="page"]');
  const checklist = viewer.locator('[data-checklist-scroll]');
  await expect(checklist.getByRole('button', { name: 'Check the saved file' })).toBeInViewport();
  await settleMotion(page, history);
  expect(await checklist.evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
  expect(await history.evaluate(element => element.scrollTop)).toBe(0);
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  await expect(check).toBeFocused();
  expect(await history.evaluate(element => element.scrollTop)).toBe(0);
});

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  checklistTest(`the History reading line clears the checklist entry at ${width}px`, async ({ page, runtime }) => {
    await page.setViewportSize({ width, height });
    await open(page, runtime, '?task=T111&agent=1');
    const history = page.locator('[data-reader-content]');
    const check = history.getByRole('button', { name: /Checklist/ });
    await expect(check).toBeVisible();
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/task/history?**', async route => {
      if (new URL(route.request().url()).searchParams.get('task') === 'T111') await pending;
      await route.continue();
    });
    try {
      patchTask(runtime.root, 'T111', { logs: [{ id: `checklist-reread-${width}`, at: '2026-10-19T09:00:00.000Z',
        kind: 'reported', actor: { kind: 'human' }, fromState: null, toState: null, title: 'A new report', description: 'After the first read.' }] });
      const line = history.locator('[data-reading-line="loading"]');
      await expect(line).toBeVisible();
      const lineBox = (await line.boundingBox())!;
      const checkBox = (await check.boundingBox())!;
      expect(checkBox.y).toBeGreaterThanOrEqual(lineBox.y + lineBox.height);
      await check.click();
      await expect(page.locator('[data-checklist-scroll]').getByRole('button', { name: 'Check the saved file' })).toBeVisible();
    } finally { release(); }
  });
}

checklistTest('the phone checklist remembers its height and expands the reader behind it', async ({ page, runtime }) => {
  const height = 844;
  await page.setViewportSize({ width: 390, height });
  await page.addInitScript(() => {
    localStorage.setItem('alpacawork.sheetHeight', '0.32');
    localStorage.setItem('alpacawork.checklistSheetHeight', '0.5');
  });
  await open(page, runtime, '?task=T111&agent=1');
  const reader = page.locator('aside[data-reader-mode=sheet]');
  const frame = page.locator('[data-sheet]').filter({ has: reader });
  const history = reader.locator('[data-reader-content]');
  const check = history.locator('[data-checklist-toggle]');
  const sheet = page.locator('[role=dialog][data-slot=sheet]');
  await expect(frame).toHaveCSS('height', `${Math.round(height * 0.32)}px`);
  await history.evaluate(element => { element.scrollTop = 400; });
  await expect.poll(() => history.evaluate(element => element.scrollTop)).toBe(400);
  await expect(check).not.toBeInViewport();
  await history.evaluate(element => { element.scrollTop = 0; });
  await expect(check).toBeInViewport();

  await check.click();
  await expect(frame).toHaveAttribute('data-whole', 'true');
  await expect(frame).toHaveCSS('height', `${height}px`);
  await expect(sheet).toHaveCSS('height', `${height / 2}px`);
  await settleMotion(page, sheet);

  // Drag the shared handle near the top to settle at full height.
  const grip = (await sheet.locator('[data-task-sheet-grip]').boundingBox())!;
  const x = grip.x + grip.width / 2;
  await page.mouse.move(x, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, 20, { steps: 8 });
  await page.mouse.up();
  await expect(sheet).toHaveAttribute('data-whole', 'true');
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(frame).toHaveCSS('height', `${Math.round(height * 0.32)}px`);
  await expect(check).toBeFocused();

  await check.click();
  await expect(sheet).toHaveAttribute('data-whole', 'true');
  await expect(sheet).toHaveCSS('height', `${height}px`);
});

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
        detail: { text: 'The long comment keeps its place', pass: `The comment stays where it was read. ${longRoute}`, how: 'self', path: 'Screens', source: { kind: 'none' } } });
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

checklistPlaceTest("the checklist and file share a viewer with Back to what was read", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, runtime, '?task=T111&agent=1');
  const bar = page.locator('[data-checklist-toggle]');
  const report = page.locator('[data-report-key="log:T111:checklist-viewer-file"]');
  const file = report.getByRole('link', { name: 'Reference text' });
  if (!await file.isVisible()) await report.locator('button[aria-expanded]').click();
  await file.click();
  const panel = page.locator('[data-viewer-place="page"]');
  const back = panel.getByRole('button', { name: 'Back', exact: true });
  await expect(panel).toHaveAttribute('data-viewer', 'file');
  await expect(back).toHaveCount(0);
  await expect(panel).toContainText('Reference line 179');
  const scroll = panel.locator('[data-viewer-scroll]');
  await scroll.evaluate(element => { element.scrollTop = 550; });
  await bar.click();
  await expect(panel).toHaveAttribute('data-viewer', 'checklist');
  await expect(back).toBeVisible();
  const check = panel.getByRole('button', { name: /The long comment keeps its place/ });
  await check.click();
  const older = panel.locator('[data-check-row=result]').nth(1);
  await older.locator('[data-check-result-head]').click();
  await expect(older).toHaveAttribute('data-check-selected', 'true');
  await expect(older).toContainText('End of the first comment.');
  await settleMotion(page, panel);
  await scroll.evaluate(element => { element.scrollTop = 370; });
  const checkScroll = await scroll.evaluate(element => element.scrollTop);
  expect(checkScroll).toBeGreaterThan(0);

  await file.click();
  await expect(panel).toHaveAttribute('data-viewer', 'file');
  await back.click();
  await expect(check).toHaveAttribute('aria-expanded', 'true');
  await expect(older).toHaveAttribute('data-check-selected', 'true');
  await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBe(checkScroll);
  await page.setViewportSize({ width: 1000, height: 900 });
  const overlay = page.locator('[data-viewer-place="reader"][data-viewer="checklist"]');
  await expect(overlay.locator('[data-viewer-back]')).toBeVisible();
  const overlayCheck = overlay.getByRole('button', { name: /The long comment keeps its place/ });
  expect((await overlayCheck.boundingBox())!.width).toBeLessThanOrEqual(768);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('[data-checklist-sheet]')).toBeVisible();
  await expect(page.locator('[data-viewer-back]')).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await back.click();
  await expect(panel).toHaveAttribute('data-viewer', 'file');
  await expect(back).toHaveCount(0);
  await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBe(550);
  await page.goForward();
  await expect(older).toHaveAttribute('data-check-selected', 'true');
  await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBe(checkScroll);

  const catalogButton = panel.locator('[data-check-catalog-open]');
  await catalogButton.click();
  const catalog = panel.locator('[data-check-catalog]');
  await expect(catalog).toBeVisible();
  await expectMatchingGround(catalog, panel);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expectMatchingGround(catalog, panel);
  await page.keyboard.press('Escape');
  await expect(catalog).toHaveCount(0);
  await expect(catalogButton).toBeFocused();
  await expect(check).toBeVisible();
  await panel.locator('[data-viewer-close]').click();
  await expect(panel).toHaveCount(0);
  await expect(file).toBeFocused();
  expect(new URL(page.url()).searchParams.get('view')).toBeNull();

  await file.click();
  await scroll.evaluate(element => { element.scrollTop = 610; });
  await bar.click();
  await expect(back).toBeVisible();
  await page.reload();
  await back.click();
  await expect(panel).toHaveAttribute('data-viewer', 'file');
  await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBe(610);
  // Loading a viewer URL after a separate navigation starts a new frame, even with another viewer immediately behind it.
  const direct = new URL(page.url());
  direct.searchParams.set('view', 'checklist:T111');
  await page.goto(direct.href);
  await expect(panel).toHaveAttribute('data-viewer', 'checklist');
  await expect(back).toHaveCount(0);
});

checklistPlaceTest("a result chosen low in a phone's checklist sheet keeps its place", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, runtime, '?task=T111&agent=1');
  const sheet = page.locator("[role=dialog][data-slot='sheet']");
  await page.locator('[data-checklist-toggle]').click();
  await expect(sheet).toBeVisible();
  await settleMotion(page, sheet);
  const check = sheet.locator('li li > button').filter({ hasText: 'The long comment keeps its place' });
  await check.scrollIntoViewIfNeeded();
  await check.click();
  await expect(check).toHaveAttribute('aria-expanded', 'true');
  await settleMotion(page, sheet);
  // The latest result is open; the older one is a row to pick lower down.
  const results = sheet.locator('[data-check-row=result]');
  await expect(results).toHaveCount(2);
  const older = results.nth(1).locator('button[data-check-result-head]');
  // A person's touch stops the reveal's glide; the row is then brought to the middle of what scrolls.
  const area = sheet.locator('[data-checklist-scroll]');
  await area.hover();
  await page.mouse.wheel(0, 1);
  await settleMotion(page, sheet);
  await older.evaluate((element: HTMLElement) => {
    const scroller = element.closest<HTMLElement>('[data-checklist-scroll]')!;
    const top = element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    scroller.scrollTop = top - scroller.clientHeight / 2;
  });
  await settleMotion(page, sheet);
  const before = (await older.boundingBox())!;
  await older.click();
  await expect(results.nth(1)).toHaveAttribute('data-check-selected', 'true');
  await settleMotion(page, sheet);
  // Its body uncollapses above it: the chosen row stays where it was pressed, and its comment is read there.
  expect(Math.abs((await older.boundingBox())!.y - before.y)).toBeLessThanOrEqual(2);
  await expect(results.nth(1).locator('[data-check-result-body]')).toBeInViewport();
  expect(new URL(page.url()).searchParams.get('view')).toBe('checklist:T111');
  await page.reload();
  await expect(sheet).toBeVisible();
  await expect(results.nth(1)).toHaveAttribute('data-check-selected', 'true');
  await page.setViewportSize({ width: 1000, height: 900 });
  await expect(sheet).toHaveCount(0);
  const overlay = page.locator('[data-viewer="checklist"][data-viewer-place="reader"]');
  await expect(overlay.locator('[data-check-selected]')).toContainText('End of the first comment.');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(sheet).toBeVisible();
  await expect(results.nth(1)).toHaveAttribute('data-check-selected', 'true');
  await page.goBack();
  await expect(sheet).toHaveCount(0);
  await expect(page.locator('[data-checklist-toggle]')).toBeFocused();
  expect(new URL(page.url()).searchParams.get('view')).toBeNull();
  await page.locator('[data-reader-entry="files"]').focus();
  await page.goForward();
  await expect(results.nth(1)).toHaveAttribute('data-check-selected', 'true');
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(page.locator('[data-checklist-toggle]')).toBeFocused();
});

const ground = (surface: import('@playwright/test').Locator) => surface.evaluate(element => getComputedStyle(element).backgroundColor);
async function expectMatchingGround(catalog: import('@playwright/test').Locator, frame: import('@playwright/test').Locator) {
  expect(await ground(catalog)).toBe(await ground(frame));
}

async function expectWrapped(root: import('@playwright/test').Locator) {
  const paragraphs = root.locator('p', { hasText: longRoute });
  expect(await paragraphs.count()).toBeGreaterThan(0);
  expect(await paragraphs.evaluateAll(elements => elements.filter(each => each.scrollWidth > each.clientWidth + 1).map(each => each.textContent))).toEqual([]);
}

checklistPlaceTest('the phone checklist wraps long text and Back from a catalog source restores its viewer', async ({ page, runtime }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, runtime, '?agent=1');
  const sourceTask = page.locator('[data-read="T111"]');
  await sourceTask.click();
  const sheet = page.locator("[role=dialog][data-slot='sheet']");
  const bar = page.locator('[data-checklist-toggle]');
  await bar.click();
  await expect(sheet).toBeVisible();
  await settleMotion(page, sheet);
  const labels = ['The long comment keeps its place', 'The single result wraps its comment', 'A check set aside'];
  for (const label of labels) await sheet.locator('li li > button').filter({ hasText: label }).click();
  for (const [width, height] of [[390, 844], [320, 700]] as const) {
    await page.setViewportSize({ width, height });
    await settleMotion(page, sheet);
    for (const label of labels) await expectWrapped(sheet.locator('li li > button').filter({ hasText: label }).locator('xpath=..'));
  }
  const rule = await sheet.locator('[data-checklist-scroll]').evaluate(element => getComputedStyle(element.previousElementSibling!).borderBottomWidth);
  expect(parseFloat(rule)).toBeGreaterThan(0);
  await sheet.locator('[data-check-catalog-open]').click();
  const catalog = sheet.locator('[data-check-catalog]');
  await expect(catalog).toBeVisible();
  await expectMatchingGround(catalog, sheet);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expectMatchingGround(catalog, sheet);
  await catalog.locator('[data-check-folder="Screens"] > button').click();
  const catalogCheck = catalog.locator('[data-check="K2"]');
  await catalogCheck.locator(':scope > button').click();
  const source = catalogCheck.getByRole('button', { name: 'T112' });
  await expect(source).toBeVisible();
  await expectWrapped(catalogCheck);
  await source.click();
  await expect(page).toHaveURL(/task=T112/);
  await expect(sheet).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/view=checklist%3AT111/);
  await expect(sheet).toBeVisible();
  await expect(catalog).toHaveCount(0);
  await expect(sheet.locator('li li > button').filter({ hasText: labels[0] })).toHaveAttribute('aria-expanded', 'true');
  await page.goBack();
  await expect(sheet).toHaveCount(0);
  await expect(bar).toBeVisible();
  await page.goForward();
  await expect(sheet).toBeVisible();
  await sheet.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await page.goBack();
  await expect(sourceTask).toBeVisible();
  await expect(bar).toHaveCount(0);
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
    // The task's own text is its Context page, a step Back comes back from to the reports.
    const reader = page.locator('aside[data-reader-mode]'), own = reader.locator('[data-task-about]');
    await reader.locator('[data-reader-entry="about"]').click();
    await expect(own).toContainText(body);
    await reader.locator('header [data-reader-back]').click();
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
    await reader.locator('[data-reader-entry="about"]').click();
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
