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

checklistTest('the checklist opens from task details and returns to History where it was when closed', async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, runtime, '?task=T111&agent=1');
  const history = page.locator('[data-inbox-center-pane] [data-inbox-center] [data-reader-content]');
  const check = page.locator('[data-inbox-right-panel]').getByRole('button', { name: 'Check the saved file' });
  await page.locator('[data-inbox-right-panel] [data-turn-accordion-toggle]').click();
  await expect(check).toBeInViewport();
  // The History places itself once its records arrive; scroll until the chosen position stays.
  await expect(async () => {
    await history.evaluate(element => { element.scrollTop = 150; });
    await settleMotion(page);
    await page.waitForTimeout(300);
    expect(await history.evaluate(element => element.scrollTop)).toBe(150);
  }).toPass();
  await expect(check).toBeInViewport();
  const center = page.locator('[data-desk-slot="center.top"]');
  const before = await center.boundingBox();
  await check.click();
  await expect(center.getByRole('tab', { name: 'C1 · Check the saved file', selected: true })).toBeVisible();
  await expect(center.locator('[data-check-stage="T111/C1"]')).toContainText('Check the saved file');
  expect(await center.boundingBox()).toEqual(before);
  await center.getByRole('button', { name: 'Close C1 · Check the saved file', exact: true }).click();
  // Closing a desk tab hands the keyboard to the tab its column shows next.
  await expect(center.getByRole('tab', { name: 'History', selected: true })).toBeFocused();
  await expect.poll(() => history.evaluate(element => element.scrollTop)).toBe(150);
  await check.click();
  await page.keyboard.press('Escape');
  await expect(center.getByRole('tab', { name: 'History', selected: true })).toBeFocused();
});

// Spanish words make the first figure too wide for the narrowest phones: it is left out whole as well.
checklistTest.describe('es-ES', () => {
  checklistTest.use({ locale: 'es-ES' });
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
    await expect(narrowOlder).toHaveText(/^Turnos anteriores\s*1$/);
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
    // The narrow width repeats only the history with gaps, the one whose jumps cross History pages.
    for (const { task, titles, gaps, after } of width === 1440 ? longHistories : longHistories.filter(each => each.gaps.length)) {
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
    // The phone tutorial's tip stands over the sheet.
    await page.addInitScript(() => localStorage.setItem('alpacawork.guide.phone', '{"stage":"done"}'));
    await open(page, runtime, '?task=T111&agent=1');
    const reader = page.locator('aside[data-reader-mode="sheet"]');
    await reader.locator('[data-reader-grow]').tap();
    await reader.locator('[data-phone-switch]').tap();
    const checklist = reader.locator('[data-phone-details] [data-inbox-widget="checklist"]');
    await checklist.locator('[data-widget-fold-head]').tap();
    await checklist.locator('[data-turn-accordion-toggle]').tap();
    const more = checklist.locator('[data-widget-more]').first();
    await more.tap();
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await settleMotion(page, reader, true);
    const column = reader.locator('[data-reader-content]');
    // Scroll down to short of the end of the column: the header comes back at the end.
    for (const short of [400, 150]) await column.evaluate(async (element, short) => {
      element.scrollTop = element.scrollHeight - element.clientHeight - short;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, short);
    const header = reader.locator('[data-reader-header]');
    await expect(header).toHaveAttribute('data-reader-header', 'hidden');
    await settleMotion(page, reader, true);
    const firstExtraCheck = checklist.getByRole('button', { name: /Waiting check 4$/ });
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
  // The phone tutorial's tip stands over the sheet.
  await page.addInitScript(() => localStorage.setItem('alpacawork.guide.phone', '{"stage":"done"}'));
  await open(page, runtime, '?agent=1');
  const sourceTask = page.locator('[data-read="T111"]');
  await sourceTask.click();
  const reader = page.locator('[data-reader-mode=sheet]');
  const detailsTab = reader.locator('[data-phone-switch]');
  const checkSection = reader.locator('[data-inbox-widget="checklist"]');

  // Open an item from Details (or directly for excluded items hidden from Details) and verify wrapping at 320px.
  await detailsTab.click();
  await checkSection.locator('[data-widget-fold-head]').click();
  await checkSection.locator('[data-turn-accordion-toggle]').click();
  await checkSection.locator('[data-widget-more]').last().click();
  await checkSection.getByRole('button', { name: /The long comment keeps its place/ }).click();
  // The phone opens an item in the tab sheet over the reader.
  const stage = page.locator('[data-check-stage]:visible');
  await page.setViewportSize({ width: 320, height: 700 });
  const expectStageWrapped = async (title: string) => {
    await expect(page.locator('[data-viewer-dock-sheet][data-open]')).toContainText(title);
    await expectWrapped(stage);
  };
  await expectStageWrapped('The long comment keeps its place');

  // Escape dismisses the tab sheet, uncovering the reader.
  await page.keyboard.press('Escape');
  await expect(stage).toHaveCount(0);
  await detailsTab.click();
  await checkSection.getByRole('button', { name: /The single result wraps its comment/ }).click();
  await expectStageWrapped('The single result wraps its comment');

  const excludedUrl = new URL(page.url());
  excludedUrl.searchParams.set('view', 'checklist:T111/C14');
  await page.goto(excludedUrl.href);
  await expectStageWrapped('A check set aside');

  await page.setViewportSize({ width: 390, height: 844 });
  // Each Escape closes one layer: the tab sheet, the overview it was opened from, then the reader, back to the task's row.
  await page.keyboard.press('Escape');
  await expect(stage).toHaveCount(0);
  await expect(detailsTab).toHaveAttribute('aria-current', 'page');
  expect(new URL(page.url()).searchParams.get('view')).toBeNull();
  await page.keyboard.press('Escape');
  await expect(detailsTab).not.toHaveAttribute('aria-current', 'page');
  await page.keyboard.press('Escape');
  await expect(sourceTask).toBeFocused();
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
notedInstructionTest('one Request retains its note and nested delivered body at 390px',async({page,runtime})=>{
 await page.setViewportSize({width:390,height:900});
 await open(page,runtime,'?task=T111&agent=1');
 const row=page.locator('[data-report-key="request:review-instruction"]');await expect(row).toHaveCount(1);
 const toggle=row.locator('button[aria-expanded]').first();if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
 await expect(row.locator('[data-row-words]')).toContainText(requestNote.title);
 await expect(row.getByText(requestNote.description,{exact:true})).toBeVisible();
 await settleMotion(page,row);
 const body=row.getByRole('button',{name:'Body sent to the agent'});await expect(body).toHaveAttribute('aria-expanded','false');
 await body.click();await settleMotion(page,row);
 await expect(row.getByText('The complete send-back',{exact:false})).toBeInViewport();
 await page.reload();await expect(row).toHaveCount(1);await expect(row.locator('[data-row-words]')).toContainText(requestNote.title);
 await expect(body).toHaveAttribute('aria-expanded','false');
 const events=(await(await page.request.get(`${runtime.origin}/api/task/history?task=T111&mode=latest`)).json()).events.filter((e:{id:string})=>e.id==='review-instruction');
 expect(events).toHaveLength(1);expect(events[0].note).toEqual(requestNote);expect(events[0].summary).toBe(`${instructionText}\nThe complete send-back`);
});


// N6: the Task's own body and History are independently qualified reads. A cursor refusal must be visible,
// without withdrawing the permitted body or silently retrying a full History GET.
test.describe('qualified History refusal', () => {
  test.use({ isolated: true, fixedTime: false });
  test('after 403 keeps the permitted Task body and shows History failure', async ({ page, runtime }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const id = 'T114', body = 'N6 permitted body';
    // Cursor-only refusal needs a closed history; an open review correctly requires a whole refresh.
    patchTask(runtime.root, id, { values: { notes: body }, state: "doing", userRequested: true });
    await open(page, runtime, `?agent=1&task=${id}`);
    // The task's own text is its Context page; on a phone it opens in the tab sheet, which Escape dismisses.
    const reader = page.locator('aside[data-reader-mode]'), own = page.locator('[data-task-about]:visible');
    await openAbout(reader);
    await expect(own).toContainText(body);
    await page.keyboard.press('Escape');
    await expect(own).toHaveCount(0);
    await reader.locator('[data-reader-entry="task"]').click();
    await expect(reader.locator("[data-report-feed]")).toHaveAttribute("data-history-ready", "true");
    const initialHistory = await (await page.request.get(runtime.origin + `/api/task/history?task=${id}&mode=latest`)).json();
    expect(initialHistory.events.some((event: { open?: boolean }) => event.open)).toBe(false);
    const requests: { url: string; cursorRead: boolean }[] = [];
    await page.route('**/api/task/history?**', async route => {
      const url = new URL(route.request().url());
      if (url.searchParams.get('task') !== id) return route.continue();
      const cursorRead = url.searchParams.has('since');
      requests.push({ url: url.href, cursorRead });
      if (cursorRead) return route.fulfill({ status: 403, json: { error: { code: 'forbidden', message: 'History refused', retry: 'fix' } } });
      return route.continue();
    });
    patchTask(runtime.root, id, { logs: [{ id: crypto.randomUUID(), kind: 'reported', at: new Date().toISOString(),
      actor: { kind: 'human' }, fromState: null, toState: null, title: 'N6 append', description: 'Actual append reaches the cursor transport' }] });
    await expect.poll(() => requests.filter(r => r.cursorRead).length).toBe(1);
    await expect(reader.locator('[data-report-feed] [data-read-failure]')).toBeVisible();
    await page.waitForTimeout(500);
    expect(requests.filter(r => !r.cursorRead)).toHaveLength(0);
    // Opening another panel is a new read of the History, once: the body it shows does not wait for it.
    await openAbout(reader);
    await expect(own).toContainText(body);
    await expect(own).toBeVisible();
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
