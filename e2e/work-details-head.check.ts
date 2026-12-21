/**
 * The work details under a result: folded and opened, its head keeps the title, member report tallies, and turn figures
 * in place without shifting height or position. At any width these stay readable, on one line where they fit and cleanly
 * left-aligned on two where they do not, never drawn over one another. Opened, the column labels sit inside the expanded
 * body aligned over each seat's duration and token figures.
 */
import { randomUUID } from 'node:crypto';
import { RunStore } from '@alpacawork/runs';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { ControlTaskStore } from '@alpacawork/backend/test-dist/control/task-store.js';
import { PlacementCommands } from '@alpacawork/backend/test-dist/control/placement-commands.js';
import { TaskReportService } from '@alpacawork/backend/test-dist/control/report.js';
import { TaskRequestService } from '@alpacawork/backend/test-dist/control/task-request.js';
import { assignResponsible } from '../tests/helpers/control-fixture.ts';
import { runningRunsTest as test } from './fixture/running-runs.ts';
import { expect } from './fixtures.ts';

test('work details keeps its summary and column labels readable at phone and PC widths', async ({ page, runtime, scene }) => {
  const store = new RunStore(scene.root, { busyTimeoutMs: 1000 });
  const taskStore = new ControlTaskStore(scene.root), requests = new TaskRequestService(scene.root);
  const placements = new PlacementCommands(scene.root), reports = new TaskReportService(scene.root);
  const hash = async () => (await taskStore.get(made.id)).hash;
  const revision = (placement: string) => store.write(tx => tx.getPlacement(placement)!.revision);
  const made = (await new ControlTaskCommands(scene.root, { kind: 'human' }, { kind: 'human' }).create({ parentId: scene.project, userRequested: true, tasks: [{ title: 'Compare the invoices' }] })).tasks[0]!;
  const owner = await assignResponsible(scene.root, await taskStore.get(made.id), 'fake');
  const accepted = (result: { outcome: unknown }) => (result.outcome as { request: { runId: string } }).request.runId;
  let ownerRun = accepted(await requests.request({ task: made.id, body: 'Compare the invoices', opId: randomUUID(), expectedTaskHash: await hash(),
    expectedPlacementRevision: owner.revision }, { kind: 'human' }, { kind: 'human' }));
  await scene.start(ownerRun);
  const ownerActor = { kind: 'placement' as const, placementId: owner.id };
  const ownerCall = () => ({ kind: 'run' as const, runId: ownerRun, placementId: owner.id, taskId: made.id, role: 'owner' as const, responsible: true });
  const placeMember = async (model: string) => (await placements.placeMember({ taskId: made.id, profileKey: 'fake', placedAs: 'policy', selected: { model }, expectedTaskHash: await hash(),
    expectedResponsibleRevision: revision(owner.id) }, ownerActor)).placement.id;
  const ask = async (member: string, decision?: { decision: 'fix'; cause: 'shortfall' }) => accepted(await requests.request({ task: made.id, agent: member,
    body: 'Check the totals', ...decision, opId: randomUUID(), expectedTaskHash: await hash(), expectedPlacementRevision: revision(member) }, ownerActor, ownerCall()));
  const adopt = async (member: string) => placements.releaseMember({ taskId: made.id, placementId: member, decision: 'adopted', expectedTaskHash: await hash(),
    expectedResponsibleRevision: revision(owner.id), expectedPlacementRevision: revision(member) }, ownerActor, ownerRun);
  /** The asked members report, and the owner goes on in the Run that takes their returns. */
  const returned = async (runs: string[]) => {
    await scene.end(ownerRun, 'Asked the members.');
    for (const run of runs) { await scene.start(run); await scene.end(run, 'The totals are checked.'); }
    // The server wakes the owner on the returns.
    const woken = () => store.read().find(run => run.task === made.id && run.role === 'owner' && run.state === 'queued')?.id;
    await expect.poll(woken).toBeTruthy();
    ownerRun = woken()!;
    await scene.start(ownerRun);
  };
  // One member sent back once and then taken, another on another model taken at once: the head tallies both.
  const [first, second] = [await placeMember('opus'), await placeMember('sonnet')];
  await returned([await ask(first), await ask(second)]);
  await adopt(second);
  await returned([await ask(first, { decision: 'fix', cause: 'shortfall' })]);
  await adopt(first);
  const tokens = { input: 1_250_000, cacheRead: 0, cacheWrite: 0, output: 4800 };
  store.write(tx => tx.update({ ...tx.get(ownerRun)!, usage: { conversation: tokens, run: tokens, includesEarlier: false } }));
  await reports.report({ task: made.id, state: 'done', title: 'The invoices match', description: 'Both totals agree.', opId: randomUUID(), expectedTaskHash: await hash() },
    ownerActor, ownerCall());
  await scene.end(ownerRun, 'The invoices match.');
  store.close();

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${runtime.origin}/?agent=1&task=${made.id}`);
  const head = page.locator('[data-turn-work-head]:has(.history-footer-title)');
  await expect(head.locator('[data-turn-tally]')).toBeVisible();
  await expect(head.locator('[data-turn-tokens]')).toBeVisible();
  for (const width of [1440, 600, 480, 412, 390, 360, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await head.scrollIntoViewIfNeeded();
    const overlaps = await head.evaluate(row => {
      const parts = [...row.querySelectorAll('.history-footer-title, [data-turn-tally] > span, [data-turn-figures] > [data-turn-took], [data-turn-figures] > [data-turn-tokens]')];
      const boxes = parts.map(part => ({ text: part.textContent, box: part.getBoundingClientRect() }));
      return boxes.flatMap((a, i) => boxes.slice(i + 1).filter(b => a.box.left < b.box.right - 1 && b.box.left < a.box.right - 1
        && a.box.top < b.box.bottom - 1 && b.box.top < a.box.bottom - 1).map(b => `${a.text} × ${b.text}`));
    });
    expect(overlaps, `at ${width}px`).toEqual([]);
  }
  for (const width of [320, 412, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    if (width >= 1024) await expect(page.getByRole('complementary', { name: 'Overview' })).toBeVisible();
    await expect(head).toHaveCount(1);
    await head.scrollIntoViewIfNeeded();
    if ((await head.getAttribute('aria-expanded')) === 'true') {
      await head.click();
      await expect(head).toHaveAttribute('aria-expanded', 'false');
    }
    const beforeHead = (await head.boundingBox())!;
    const beforeTitle = (await head.locator('.history-footer-title').boundingBox())!;
    const beforeFigures = (await head.locator('[data-turn-figures]').boundingBox())!;
    if (beforeFigures.y > beforeTitle.y + beforeTitle.height - 2) {
      expect(Math.abs(beforeFigures.x - beforeTitle.x), `wrapped figures left edge at ${width}px`).toBeLessThan(2);
    }
    await head.click();
    await expect(head).toHaveAttribute('aria-expanded', 'true');
    const afterHead = (await head.boundingBox())!;
    const afterTitle = (await head.locator('.history-footer-title').boundingBox())!;
    expect(Math.abs(afterHead.height - beforeHead.height), `head height at ${width}px`).toBeLessThan(1);
    expect(Math.abs(afterTitle.y - beforeTitle.y), `title y at ${width}px`).toBeLessThan(1);
    await expect(head.locator('[data-turn-tally]')).toBeVisible();
    await expect(head.locator('[data-turn-tokens]')).toBeVisible();

    const columns = page.locator('[data-turn-seat-columns]').first();
    await expect(columns).toBeVisible();
    const firstSeat = page.locator('[data-turn-seat]').first();
    const [colTime, colTokens] = [
      (await columns.getByText('Worked', { exact: true }).boundingBox())!,
      (await columns.getByText('Tokens', { exact: true }).boundingBox())!,
    ];
    const seatCols = await firstSeat.evaluate(row => {
      const cells = [...row.querySelectorAll('.tabular-nums > span')].slice(-2);
      return cells.map(c => {
        const r = c.getBoundingClientRect();
        return { x: r.x, width: r.width };
      });
    });
    expect(Math.abs(colTime.y - colTokens.y), `column row at ${width}px`).toBeLessThan(2);
    expect(Math.abs((colTime.x + colTime.width) - (seatCols[0]!.x + seatCols[0]!.width)), `Worked right edge at ${width}px`).toBeLessThan(2);
    expect(Math.abs((colTokens.x + colTokens.width) - (seatCols[1]!.x + seatCols[1]!.width)), `Tokens right edge at ${width}px`).toBeLessThan(2);

    await head.click();
    await expect(head).toHaveAttribute('aria-expanded', 'false');
  }
});
