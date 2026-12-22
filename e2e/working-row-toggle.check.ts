/**
 * The Working row opens and closes as every History row does (history-row-toggle): its body unfolds over the
 * shared disclosure step, so the row grows over several frames rather than at once, only grows while it opens and only
 * shrinks while it closes, its head (time, who, ⌄) stays still, and its words are drawn on every frame of the way,
 * once (never a folding copy over an unfolding one), with no empty band under them on the way; the step under them
 * switches at once and keeps the row from moving against its press. Before any press it stands still: its folded lines
 * are drawn where they are, not slid out as the page comes.
 */
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { appendFileSync, writeFileSync } from 'node:fs';
import type { Locator } from '@playwright/test';
import { RunStore } from '@alpacawork/runs';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { ControlTaskStore } from '@alpacawork/backend/test-dist/control/task-store.js';
import { PlacementCommands } from '@alpacawork/backend/test-dist/control/placement-commands.js';
import { TaskReportService } from '@alpacawork/backend/test-dist/control/report.js';
import { TaskRequestService } from '@alpacawork/backend/test-dist/control/task-request.js';
import { OutputActivityReader } from '@alpacawork/backend/test-dist/runs/activity.js';
import { AGENT_RUNTIME_ADAPTERS } from '@alpacawork/backend/test-dist/agents/registry.js';
import { assignResponsible } from '../tests/helpers/control-fixture.ts';
import { startServer } from './fixture/server.ts';
import { runningRunsTest } from './fixture/running-runs.ts';
import { expect, settleMotion } from './fixtures.ts';

const words = '調査をまとめました。History の各項目の開閉を確かめ、作業者の出力欄も同じ部品で開閉させます。'.repeat(6);
const test = runningRunsTest.extend({
  runtime: async ({ scene }, use) => {
    const store = new RunStore(scene.root, { busyTimeoutMs: 1000 });
    // A step under way under the words: it switches with them.
    const command = { id: 'step', type: 'command_execution', command: 'pnpm vitest run tests/billing/amount.test.ts --reporter=dot' };
    for (const task of [scene.busy, scene.single]) {
      const folder = store.folder(store.read().find(run => run.task === task && run.role === 'owner')!.id);
      writeFileSync(join(folder, 'stdout.log'), [{ type: 'item.started', item: command },
        { type: 'item.completed', item: { type: 'agent_message', text: words } }].map(row => JSON.stringify(row) + '\n').join(''));
      new OutputActivityReader(AGENT_RUNTIME_ADAPTERS.codex).poll(folder);
    }
    store.close();
    const app = await startServer(scene.root, 0);
    try { await use({ root: scene.root, origin: new URL(app.url).origin }); } finally { await app.close(); }
  },
});

/** The row's height on every frame from the press until it has settled, where its head's parts are, and whether its words are drawn. */
const frames = (row: Locator) => row.evaluate(item => new Promise<{ heights: number[]; heads: string[]; said: boolean[]; copies: number[]; bands: number[] }>(done => {
  // Each part's middle: the turning ⌄'s box grows on the way, its middle stays.
  const head = () => ['[data-rail-time]', '[data-working-model]', '[data-working-chevron] svg'].map(selector => {
    const part = item.querySelector(`[data-working-person] ${selector}`)?.getBoundingClientRect();
    return part ? Math.round((part.top + part.bottom) / 2) : null;
  }).join(',');
  const visibleBottom = (body: HTMLElement) => {
    const bodyRect = body.getBoundingClientRect();
    const clip = body.querySelector<HTMLElement>(':scope > [data-disclosure-clip]');
    if (!clip) return bodyRect.bottom;
    return Math.max(bodyRect.top, Math.min(bodyRect.bottom, clip.getBoundingClientRect().bottom));
  };
  const visibleRowHeight = () => {
    let hidden = 0;
    for (const body of item.querySelectorAll<HTMLElement>('[data-disclosure-body]')) {
      hidden += Math.max(0, body.getBoundingClientRect().bottom - visibleBottom(body));
    }
    return item.getBoundingClientRect().height - hidden;
  };
  const said = () => [...item.querySelectorAll('[data-working-note]')].some(note => {
    const box = note.getBoundingClientRect();
    const body = note.closest<HTMLElement>('[data-disclosure-body]');
    if (!body) return box.height >= 1;
    const shown = Math.max(0, visibleBottom(body) - body.getBoundingClientRect().top);
    return box.height >= 1 && shown >= Math.min(box.height, 1);
  });
  const copies = () => item.querySelectorAll('[data-working-note]').length;
  // What the lead's body shows under the end of its words: nothing, on any frame.
  const band = () => {
    const note = item.querySelector<HTMLElement>('[data-working-note]')!;
    const body = note.closest<HTMLElement>('[data-disclosure-body]')!;
    // The words are seen down to their end or to the first clip round them, whichever comes first.
    let seen = note.getBoundingClientRect().bottom;
    for (let clip = note.parentElement; clip; clip = clip.parentElement) {
      if (getComputedStyle(clip).overflowY !== 'visible') seen = Math.min(seen, clip.getBoundingClientRect().bottom);
      if (clip === body) break;
    }
    return Math.max(0, Math.round(visibleBottom(body) - seen));
  };
  const heights = [visibleRowHeight()], heads = [head()], seen = [said()], counts = [copies()], bands = [band()], start = performance.now();
  const frame = () => {
    heights.push(visibleRowHeight()); heads.push(head()); seen.push(said()); counts.push(copies()); bands.push(band());
    if (performance.now() - start < 450) requestAnimationFrame(frame); else done({ heights, heads, said: seen, copies: counts, bands });
  };
  item.querySelector<HTMLElement>('[data-working-model]')!.click();
  requestAnimationFrame(frame);
}));
const against = (seen: number[], opening: boolean) => Math.max(0, ...seen.slice(1).map((height, at) => (opening ? -1 : 1) * (height - seen[at]!)));
const between = (seen: number[]) => seen.filter(height => height > Math.min(...seen) + 1 && height < Math.max(...seen) - 1).length;

test('the Working row opens and closes on the shared disclosure motion at PC and phone widths', async ({ page, runtime, scene }) => {
  await page.addInitScript(() => {
    const seen = window as unknown as { disclosureMoves: number };
    seen.disclosureMoves = 0;
    document.addEventListener('transitionrun', event => {
      const note = document.querySelector('[data-working-here] [data-working-note]');
      if (note && note.closest('[data-disclosure-body]') === event.target) seen.disclosureMoves++;
    }, true);
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (keyframes, options) {
      if (typeof options === 'object' && options?.id === 'fold-clip') {
        const note = document.querySelector('[data-working-here] [data-working-note]');
        if (note && note.closest('[data-disclosure-body]')?.contains(this)) seen.disclosureMoves++;
      }
      return animate.call(this, keyframes, options);
    };
  });
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto(`${runtime.origin}/?agent=1&task=${scene.busy}`);
    const row = page.locator('[data-working-here]'), head = row.locator('[data-working-head]');
    await expect(head).toHaveAttribute('aria-expanded', 'false');
    await expect(row.locator('[data-working-note]').first()).toContainText('調査をまとめました');
    await expect(row.locator('[data-work-line]')).toContainText('pnpm vitest run');
    await settleMotion(page, row, true);
    if (width === 390) {
      expect((await row.boundingBox())!.height, 'the phone keeps a full touch target for the row').toBeGreaterThanOrEqual(44);
    }
    const chevron = row.locator('[data-working-chevron] svg');
    const headerFits = await chevron.evaluate(icon => {
      const edge = icon.closest('[data-working-row]')!.firstElementChild!.getBoundingClientRect().right;
      return icon.getBoundingClientRect().right <= Math.min(edge, document.documentElement.clientWidth);
    });
    expect(headerFits, `${width}px disclosure stays inside the working row`).toBe(true);
    expect(await page.evaluate(() => (window as unknown as { disclosureMoves: number }).disclosureMoves), 'nothing slides before a press').toBe(0);
    if (width === 390) {
      const column = page.locator('[data-reader-content]');
      await column.evaluate(area => { area.scrollTop = 24; });
      await expect.poll(() => column.evaluate(area => area.scrollTop)).toBe(24);
    }
    for (const opening of [true, false]) {
      const seen = await frames(row);
      await expect(head).toHaveAttribute('aria-expanded', String(opening));
      await settleMotion(page, row, true);
      expect(between(seen.heights), `${width}px ${opening ? 'opening' : 'closing'} moves over frames`).toBeGreaterThanOrEqual(2);
      expect(against(seen.heights, opening)).toBeLessThanOrEqual(0.5);
      expect(new Set(seen.heads).size, 'the head stays still').toBe(1);
      expect(seen.said.every(Boolean), 'the words are drawn on every frame').toBe(true);
      expect(new Set(seen.copies), 'the words are drawn once on every frame').toEqual(new Set([1]));
      expect(Math.max(...seen.bands), 'no empty band under the words').toBeLessThanOrEqual(1);
    }
    // The lead's own part of the card has the same room over its first line's capitals as under its last line's baseline.
    await page.goto(`${runtime.origin}/?agent=1&task=${scene.single}`);
    const card = page.locator('[data-working-here]').locator('..');
    await expect(card.locator('[data-working-steps]')).toBeVisible();
    const room = await card.evaluate(box => {
      const { top, bottom } = box.getBoundingClientRect();
      return { over: box.querySelector('[data-rail-time]')!.getBoundingClientRect().top - top,
        under: bottom - box.querySelector('[data-work-line] .cap-box')!.getBoundingClientRect().bottom };
    });
    expect(Math.abs(room.over - room.under), `${width}px card's room over ${room.over} and under ${room.under}`).toBeLessThanOrEqual(1);
  }
});

/** Sample the exchanges against the working row, even if the reader scrolls to keep its place. */
const exchangeFrames = (exchanges: Locator) => exchanges.evaluateHandle(button => {
  const row = button.closest('li[data-working-row]')!;
  const sample = () => {
    const { x, y, width, bottom } = button.getBoundingClientRect();
    return { y: y - row.getBoundingClientRect().y, expanded: button.getAttribute('aria-expanded'),
      visible: [y + 2, bottom - 2].every(edge => button.contains(document.elementFromPoint(x + width / 2, edge))) };
  };
  const frames = [sample()];
  let next = requestAnimationFrame(function tick() { frames.push(sample()); next = requestAnimationFrame(tick); });
  return { stop: () => { cancelAnimationFrame(next); return [...frames, sample()]; } };
});

for (const width of [1440, 390]) {
  runningRunsTest(`the turn exchanges stay visible as work starts and progresses at ${width}px`, async ({ page, runtime, scene }) => {
    await page.setViewportSize({ width, height: width === 390 ? 1020 : 900 });
    await page.goto(`${runtime.origin}/?agent=1&task=${scene.busy}`);
    const row = page.locator('li[data-working-row]'), exchanges = row.locator('[data-turn-everyone]');
    const lead = row.locator('[data-working-here]'), note = lead.locator('[data-working-note]');
    const child = row.locator('[data-child-work]').first();
    const memberRun = await scene.queueBusyMember();
    const member = row.locator(`[data-working-run="${memberRun}"]`);
    await expect(exchanges).toHaveAttribute('aria-expanded', 'false');
    await expect(note).toHaveCount(0);
    await exchanges.scrollIntoViewIfNeeded();
    await settleMotion(page, row, true);
    // Past the list's initial settling period, so an abrupt resize would clip the card's foot.
    await page.waitForTimeout(1200);

    const store = new RunStore(scene.root, { busyTimeoutMs: 1000 });
    const runs = store.read(), folder = (task: string) => store.folder(runs.find(run => run.task === task && run.role === 'owner')!.id);
    const leadFolder = folder(scene.busy), childFolder = folder((await child.getAttribute('data-child-work'))!);
    store.close();
    const output = (to: string) => {
      const activity = new OutputActivityReader(AGENT_RUNTIME_ADAPTERS.codex);
      return (...events: object[]) => {
        appendFileSync(join(to, 'stdout.log'), events.map(event => JSON.stringify(event)).join('\n') + '\n');
        activity.poll(to);
      };
    };
    const leadOutput = output(leadFolder), childOutput = output(childFolder);
    const watchUpdate = async (label: string, change: () => Promise<void>) => {
      const probe = await exchangeFrames(exchanges);
      try {
        await change();
        await settleMotion(page, row, true);
        const frames = await probe.evaluate(seen => seen.stop());
        expect(frames.filter(frame => !frame.visible || frame.expanded !== 'false'),
          `${label}: the collapsed exchanges stay visible on every frame`).toEqual([]);
        return frames.map(frame => frame.y);
      } finally { await probe.dispose(); }
    };
    const short = 'Ready to test.';
    for (const [label, text, direction] of [['first note', short, 1], ['longer plan', words, 1], ['shorter update', short, -1]] as const) {
      const heights = await watchUpdate(label, async () => {
        leadOutput({ type: 'item.completed', item: { type: 'agent_message', text } });
        await expect(note).toHaveText(text);
      });
      expect(direction * (heights.at(-1)! - heights[0]!)).toBeGreaterThan(1);
      expect(between(heights), `${label}: the exchanges move through intermediate positions`).toBeGreaterThan(0);
      expect(against(heights, direction === 1)).toBeLessThanOrEqual(0.5);
    }

    const heights = await watchUpdate('first command and context readings', async () => {
      leadOutput({ type: 'item.started', item: { id: 'first-command', type: 'command_execution', command: 'pnpm test:web' } },
        { type: 'context.updated', context: { usedTokens: 28000, windowTokens: 100000 } });
      await expect(lead.locator('[data-work-line]')).toContainText('pnpm test:web');
      await expect(lead.locator('[data-context-meter]')).toContainText('28%');
      childOutput({ type: 'context.updated', context: { usedTokens: 100000, windowTokens: 100000 } });
      await expect(child.locator('[data-context-meter]')).toContainText('100%');
    });
    expect(Math.max(...heights) - Math.min(...heights), 'progress and the first readings leave the exchanges in place').toBeLessThanOrEqual(1);

    const arrival = await watchUpdate('member starts working', async () => {
      await scene.start(memberRun);
      await expect(member).toBeVisible();
      await expect(member).toContainText('Help');
    });
    expect(arrival.at(-1)! - arrival[0]!).toBeGreaterThan(1);
    expect(between(arrival), 'the exchanges move through intermediate positions when a member joins').toBeGreaterThan(0);

    const memberOutput = output(store.folder(memberRun));
    memberOutput({ type: 'item.completed', item: { type: 'agent_message', text: words.slice(0, 230) } });
    const memberHead = member.locator('[data-working-head]');
    await memberHead.click();
    await expect(memberHead).toHaveAttribute('aria-expanded', 'true');
    await settleMotion(page, row, true);
    await exchanges.scrollIntoViewIfNeeded();

    // Hold turn detail reads from BEFORE queuing the follow-up request until AFTER the follow-up Run ends.
    let releaseDetails!: () => void;
    const waitForDetails = new Promise<void>(resolve => { releaseDetails = resolve; });
    const pending: Promise<void>[] = [];
    const hold = async (route: Parameters<Parameters<typeof page.route>[1]>[0]) => {
      const done = waitForDetails.then(() => route.continue());
      pending.push(done);
      await done;
    };
    await page.route('**/task/turns?*', hold);
    let followUpReported!: Locator;
    let followUpSettledBeforeDetails = 0;
    let turnsResponse: Promise<unknown> | null = null;
    try {
      const followUpRun = await scene.queueMemberFollowUp(memberRun);
      const reply = 'The work is complete. ' + 'The history preview and nearby controls maintained their place during every update. '.repeat(3).trimEnd();
      const reported = row.locator('[data-live-person]', { hasText: /The work is complete/ }).locator('button[aria-expanded="true"]');
      const firstFinish = await watchUpdate('member finishes working with follow-up queued and details held', async () => {
        await scene.end(memberRun, reply);
        await expect(member).toHaveCount(0);
        await expect(reported).toBeVisible();
        await expect.poll(() => pending.length).toBeGreaterThan(0);
      });
      expect(firstFinish[0]! - firstFinish.at(-1)!).toBeGreaterThan(1);
      expect(Math.min(...firstFinish), 'member finishes: the exchanges do not move past their settled position in the shrinking card')
        .toBeGreaterThanOrEqual(firstFinish.at(-1)! - 1);

      const followUp = row.locator(`[data-working-run="${followUpRun}"]`);
      await watchUpdate('member starts queued follow-up while details remain held', async () => {
        await scene.start(followUpRun);
        await expect(followUp).toBeVisible();
        await expect(followUp.locator('[data-working-head]')).toHaveAttribute('aria-expanded', 'true');
        await expect(reported).toHaveCount(0);
      });

      const followUpOutput = output(store.folder(followUpRun));
      followUpOutput({ type: 'item.completed', item: { type: 'agent_message', text: words.slice(0, 230) } });
      await expect(followUp.locator('[data-working-note]')).toHaveText(words.slice(0, 230));
      await settleMotion(page, row, true);
      await exchanges.scrollIntoViewIfNeeded();

      const followUpReply = 'The follow-up check is complete. ' + 'The history preview and nearby controls maintained their place during every update. '.repeat(3).trimEnd();
      followUpReported = row.locator('[data-live-person]', { hasText: /The follow-up check is complete/ }).locator('button[aria-expanded="true"]');
      const secondFinish = await watchUpdate('member finishes follow-up while details remain held from before queueing', async () => {
        await scene.end(followUpRun, followUpReply);
        await expect(followUp).toHaveCount(0);
        await expect(followUpReported).toBeVisible();
      });
      followUpSettledBeforeDetails = (await exchanges.boundingBox())!.y - (await row.boundingBox())!.y;
      expect(secondFinish[0]! - secondFinish.at(-1)!).toBeGreaterThan(1);
      expect(Math.min(...secondFinish), 'follow-up finishes: the exchanges do not move past their settled position while details stay held')
        .toBeGreaterThanOrEqual(secondFinish.at(-1)! - 1);
      turnsResponse = page.waitForResponse(res => res.url().includes('/task/turns?') && res.ok());
    } finally {
      releaseDetails();
      await Promise.all(pending);
      await page.unroute('**/task/turns?*', hold);
    }
    const afterDetails = await watchUpdate('delayed turn details arrive after both Runs finished', async () => {
      await turnsResponse;
      await expect(followUpReported).toBeVisible();
    });
    expect(Math.abs(afterDetails.at(-1)! - followUpSettledBeforeDetails), 'reading delayed turn details leaves the exchanges in place')
      .toBeLessThanOrEqual(1);
  });
}

runningRunsTest('moving a new turn into History and ending the last Run preserve disclosure, content and position at PC and phone widths', async ({ page, runtime, scene }) => {
  const store = new RunStore(scene.root, { busyTimeoutMs: 1000 });
  const commands = new ControlTaskCommands(scene.root, { kind: 'human' });
  const taskStore = new ControlTaskStore(scene.root);
  const requests = new TaskRequestService(scene.root);
  const reports = new TaskReportService(scene.root);
  const placements = new PlacementCommands(scene.root);
  const makeOwnedTask = async (title: string) => {
    const made = (await commands.create({ parentId: scene.project, userRequested: true, tasks: [{ title, values: { decide: [{ decide_kind: 'choose', decide_question: 'Which one?', decide_note: 'A or B.' }] } }] })).tasks[0]!;
    const owner = await assignResponsible(scene.root, await taskStore.get(made.id), 'fake');
    const req = await requests.request({
      task: made.id, body: 'Initial work', opId: randomUUID(),
      expectedTaskHash: (await taskStore.get(made.id)).hash, expectedPlacementRevision: owner.revision,
    }, { kind: 'human' }, { kind: 'human' });
    const ownerRunId = (req.outcome as { request: { runId: string } }).request.runId;
    await scene.start(ownerRunId);
    const ownerActor = { kind: 'placement' as const, placementId: owner.id };
    const runActor = (runId: string) => ({ kind: 'run' as const, runId, placementId: owner.id, taskId: made.id, role: 'owner' as const, responsible: true });
    const placeMember = async () => (await placements.placeMember({
      taskId: made.id, placedAs: 'default',
      expectedTaskHash: (await taskStore.get(made.id)).hash,
      expectedResponsibleRevision: store.write(tx => tx.getPlacement(owner.id)!.revision),
    }, ownerActor)).placement;
    const askMember = async (member: { id: string; revision: number }, ownerRun: string, body: string, decision?: 'adopted') => {
      const outcome = (await requests.request({
        task: made.id, agent: member.id, body, ...(decision ? { decision } : {}), opId: randomUUID(),
        expectedTaskHash: (await taskStore.get(made.id)).hash, expectedPlacementRevision: member.revision,
      }, ownerActor, runActor(ownerRun))).outcome as { request: { runId: string } };
      return outcome.request.runId;
    };
    return { id: made.id, owner, ownerRunId, ownerActor, runActor, placeMember, askMember };
  };

  try {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 1020 : 900 });

      // 1. A new turn loads through History while turn details are held: opening a report on the card survives the detail read.
      const moving = await makeOwnedTask(`Moving card placement ${width}`);
      const movingMember = await moving.placeMember();
      const firstMemberRun = await moving.askMember(movingMember, moving.ownerRunId, 'First turn member task');
      await scene.start(firstMemberRun);
      await scene.end(firstMemberRun, 'First turn member reply.');

      await page.goto(`${runtime.origin}/?agent=1&task=${moving.id}`);
      const workingRow = page.locator('li[data-working-row]');
      const exchanges = workingRow.locator('[data-turn-everyone]');
      await expect(exchanges).toBeVisible();
      const previousKey = await workingRow.locator('[data-motion-ground]').getAttribute('data-turn-work');

      let holdHistory = true, holdTurns = true;
      const heldHistory: Array<() => void> = [], heldTurns: Array<() => void> = [];
      const pendingHistory: Promise<void>[] = [], pendingTurns: Promise<void>[] = [];
      const historyHandler = async (route: Parameters<Parameters<typeof page.route>[1]>[0]) => {
        if (!holdHistory) return route.continue();
        const done = new Promise<void>(resolve => heldHistory.push(resolve)).then(() => route.continue().catch(() => {}));
        pendingHistory.push(done);
        await done;
      };
      const turnsHandler = async (route: Parameters<Parameters<typeof page.route>[1]>[0]) => {
        if (!holdTurns) return route.continue();
        const done = new Promise<void>(resolve => heldTurns.push(resolve)).then(() => route.continue().catch(() => {}));
        pendingTurns.push(done);
        await done;
      };
      await page.route('**/task/history?*', historyHandler);
      await page.route('**/task/turns?*', turnsHandler);
      try {
        await reports.report({
          task: moving.id, state: 'waiting', askTo: 'user', title: 'Previous turn done', description: 'Ready for next turn',
          opId: randomUUID(), expectedTaskHash: (await taskStore.get(moving.id)).hash,
        }, moving.ownerActor, moving.runActor(moving.ownerRunId));
        await scene.end(moving.ownerRunId, 'Done first turn');

        const nextReq = await requests.request({
          task: moving.id, body: 'Second turn request', opId: randomUUID(),
          expectedTaskHash: (await taskStore.get(moving.id)).hash,
          expectedPlacementRevision: store.write(tx => tx.getPlacement(moving.owner.id)!.revision),
        }, { kind: 'human' }, { kind: 'human' });
        const nextOwnerRun = (nextReq.outcome as { request: { runId: string } }).request.runId;
        await scene.start(nextOwnerRun);
        const plan = 'Compare the source material with the checklist, record the differences, and review the result before reporting.';
        const ownerFolder = store.folder(nextOwnerRun);
        appendFileSync(join(ownerFolder, 'stdout.log'), JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: plan } }) + '\n');
        new OutputActivityReader(AGENT_RUNTIME_ADAPTERS.codex).poll(ownerFolder);
        const nextMemberRun = await moving.askMember({ id: movingMember.id, revision: store.write(tx => tx.getPlacement(movingMember.id)!.revision) }, nextOwnerRun, 'Second turn member task', 'adopted');
        await scene.start(nextMemberRun);
        const nextReply = 'Next turn report preserved across placement. '.repeat(6).trimEnd();
        await scene.end(nextMemberRun, nextReply);

        // Live run activity arrives over SSE while History is still held; the new turn's work enters with History.
        await expect(workingRow.locator('[data-working-note]')).toHaveText(plan);
        await expect.poll(() => heldHistory.length).toBeGreaterThan(0);
        holdHistory = false;
        while (heldHistory.length) heldHistory.shift()!();

        await expect.poll(() => workingRow.locator('[data-motion-ground]').getAttribute('data-turn-work')).not.toBe(previousKey);
        await expect.poll(() => workingRow.evaluate(el => !!el.closest('[data-turn]'))).toBe(true);
        await expect(workingRow.locator('[data-working-note]')).toHaveText(plan);
        const reportBtn = workingRow.locator('[data-live-person] button[aria-expanded]').first();
        await expect(reportBtn).toContainText('Next turn report preserved');
        await reportBtn.click();
        await expect(reportBtn).toHaveAttribute('aria-expanded', 'true');
        await exchanges.scrollIntoViewIfNeeded();
        await settleMotion(page, workingRow, true);

        const probe = await page.evaluateHandle(() => {
          const sample = () => {
            const row = document.querySelector('li[data-working-row]');
            const flow = row?.querySelector('[data-turn-everyone]');
            const open = row?.querySelector('[data-live-person] button[aria-expanded]')?.getAttribute('aria-expanded');
            return { nested: !!row?.closest('[data-turn]'), open, y: flow ? Math.round(flow.getBoundingClientRect().top) : null };
          };
          const samples = [sample()];
          let raf = requestAnimationFrame(function tick() { samples.push(sample()); raf = requestAnimationFrame(tick); });
          return { stop: () => { cancelAnimationFrame(raf); return [...samples, sample()]; } };
        });
        try {
          holdTurns = false;
          while (heldTurns.length) heldTurns.shift()!();
          await Promise.allSettled(pendingTurns);
          await settleMotion(page, workingRow, true);
          const trace = await probe.evaluate(p => p.stop());
          expect(trace.every(f => f.nested && f.open === 'true'), `${width}px: open report stays open in its turn on every frame`).toBe(true);
          const ys = trace.map(f => f.y).filter((y): y is number => y !== null);
          expect(Math.max(...ys) - Math.min(...ys), `${width}px: heading stays still while turn details settle`).toBeLessThanOrEqual(1);
        } finally { await probe.dispose(); }
      } finally {
        holdHistory = false; holdTurns = false;
        while (heldHistory.length) heldHistory.shift()!();
        while (heldTurns.length) heldTurns.shift()!();
        await Promise.allSettled([...pendingHistory, ...pendingTurns]);
        await page.unroute('**/task/history?*', historyHandler);
        await page.unroute('**/task/turns?*', turnsHandler);
      }

      // 2. When the last Run ends while History and details are held, keep its open report through both reads without a skeleton.
      const ending = await makeOwnedTask(`Last run ending ${width}`);
      let holdEndingTurns = true;
      const heldEndingTurns: Array<() => void> = [];
      const pendingEndingTurns: Promise<void>[] = [];
      const endingTurnsHandler = async (route: Parameters<Parameters<typeof page.route>[1]>[0]) => {
        if (!holdEndingTurns) return route.continue();
        const done = new Promise<void>(resolve => heldEndingTurns.push(resolve)).then(() => route.continue().catch(() => {}));
        pendingEndingTurns.push(done);
        await done;
      };
      try {
        await page.goto(`${runtime.origin}/?agent=1&task=${ending.id}`);
        const feed = page.locator('[data-report-feed]');
        await expect(feed).toHaveAttribute('data-history-ready', 'true');
        await expect(workingRow).toBeVisible();
        const endingMember = await ending.placeMember();
        const endingMemberRun = await ending.askMember(endingMember, ending.ownerRunId, 'Finish check before last run');
        await scene.start(endingMemberRun);
        const settledReply = `Settled member reply while held ${width}. ` + 'Detailed summary that wraps past one line on wide screens as well as phones. '.repeat(3).trimEnd()
          + '\n\nSecond paragraph of the member report body.';
        await scene.end(endingMemberRun, settledReply);
        const memberDoneBtn = workingRow.locator('[data-live-person] button[aria-expanded]').first();
        await expect(memberDoneBtn).toContainText(`Settled member reply while held ${width}`);
        await memberDoneBtn.click();
        await expect(memberDoneBtn).toHaveAttribute('aria-expanded', 'true');
        await expect(workingRow).toContainText('Second paragraph of the member report body.');
        await settleMotion(page, workingRow, true);
        const doneAnchorBeforeY = Math.round((await workingRow.locator('[data-reading-anchor]').first().boundingBox())!.y);

        holdHistory = true;
        holdEndingTurns = true;
        await page.route('**/task/history?*', historyHandler);
        await page.route('**/task/turns?*', endingTurnsHandler);

        const handoffProbe = await page.evaluateHandle((needle: string) => {
          let skeletons = 0, missingFrames = 0;
          const anchorYs: number[] = [];
          let raf = requestAnimationFrame(function tick() {
            if (document.querySelector('[data-report-feed] [data-turn-work-wait]')) skeletons++;
            const feed = document.querySelector('[data-report-feed]');
            if (!feed?.textContent?.includes(needle)) missingFrames++;
            const anchor = document.querySelector<HTMLElement>('[data-report-feed] [data-reading-anchor]');
            if (anchor) anchorYs.push(Math.round(anchor.getBoundingClientRect().y));
            raf = requestAnimationFrame(tick);
          });
          return { stop: () => { cancelAnimationFrame(raf); return { skeletons, missingFrames, anchorYs }; } };
        }, `Settled member reply while held ${width}`);
        try {
          await scene.end(ending.ownerRunId, 'Final owner result');
          await expect.poll(() => heldHistory.length).toBeGreaterThan(0);
          // While History refreshes, the working card stays mounted with the opened member report intact.
          await expect(workingRow).toBeVisible();
          await expect(workingRow).toContainText('Second paragraph of the member report body.');

          holdHistory = false;
          while (heldHistory.length) heldHistory.shift()!();
          const workRow = page.locator('li[data-work-row]').first();
          await expect(workRow).toBeVisible();
          const head = workRow.locator('[data-turn-work-head]');
          // TurnWork and the opened member report must already stand expanded without clicking again.
          await expect(head).toHaveAttribute('aria-expanded', 'true');
          const reportToggle = workRow.locator('[data-turn-open="report"]').first();
          await expect(reportToggle).toHaveAttribute('aria-expanded', 'true');
          await expect(workRow).toContainText('Second paragraph of the member report body.');
          await settleMotion(page, workRow, true);
          const anchorAfterY = Math.round((await workRow.locator('[data-reading-anchor]').first().boundingBox())!.y);
          const probed = await handoffProbe.evaluate(p => p.stop());
          expect(probed.skeletons, `${width}px: no skeleton during last-Run handoff`).toBe(0);
          expect(probed.missingFrames, `${width}px: report body stays in DOM on every frame`).toBe(0);
          expect(Math.abs(anchorAfterY - doneAnchorBeforeY),
            `${width}px: DoneRow reading anchor stays at same screen Y (${doneAnchorBeforeY} -> ${anchorAfterY})`).toBeLessThanOrEqual(4);

          const details = page.waitForResponse(response => response.url().includes('/task/turns?') && response.ok());
          holdEndingTurns = false;
          while (heldEndingTurns.length) heldEndingTurns.shift()!();
          await details;
          await settleMotion(page, workRow, true);
          await expect(head).toHaveAttribute('aria-expanded', 'true');
          await expect(reportToggle).toHaveAttribute('aria-expanded', 'true');
          await expect(workRow).toContainText('Second paragraph of the member report body.');
          const anchorAfterReleaseY = Math.round((await workRow.locator('[data-reading-anchor]').first().boundingBox())!.y);
          expect(Math.abs(anchorAfterReleaseY - anchorAfterY),
            `${width}px: the fetched turn details leave the report at its reading position`).toBeLessThanOrEqual(2);
        } finally { await handoffProbe.dispose(); }
      } finally {
        holdEndingTurns = false; holdHistory = false;
        while (heldEndingTurns.length) heldEndingTurns.shift()!();
        while (heldHistory.length) heldHistory.shift()!();
        await Promise.allSettled([...pendingEndingTurns, ...pendingHistory]);
        await page.unroute('**/task/turns?*', endingTurnsHandler);
        await page.unroute('**/task/history?*', historyHandler);
      }

      // 3. Last active Run ends with a report expanded inside "this turn's exchanges" while scrolled: reading position stays steady.
      const flowEnding = await makeOwnedTask(`Last run flow ending ${width}`);
      await page.goto(`${runtime.origin}/?agent=1&task=${flowEnding.id}`);
      await expect(workingRow).toBeVisible();
      await page.waitForTimeout(300);
      let holdFlowTurns = true;
      const heldFlowTurns: Array<() => void> = [];
      const pendingFlowTurns: Promise<void>[] = [];
      const flowTurnsHandler = async (route: Parameters<Parameters<typeof page.route>[1]>[0]) => {
        if (!holdFlowTurns) return route.continue();
        const done = new Promise<void>(resolve => heldFlowTurns.push(resolve)).then(() => route.continue().catch(() => {}));
        pendingFlowTurns.push(done);
        await done;
      };
      await page.route('**/task/turns?*', flowTurnsHandler);
      try {
        const flowMemberA = await flowEnding.placeMember();
        const flowMemberB = await flowEnding.placeMember();
        const flowRunA = await flowEnding.askMember(flowMemberA, flowEnding.ownerRunId, 'Flow check A before last run');
        await scene.start(flowRunA);
        await scene.end(flowRunA, `Flow member A reply ${width}.\n\n` + Array.from({ length: 10 }, (_, i) => `Paragraph A${i + 1}: Second member report staying closed during handoff.`).join('\n\n'));
        const flowRunB = await flowEnding.askMember(flowMemberB, flowEnding.ownerRunId, 'Flow check B before last run');
        await scene.start(flowRunB);
        await scene.end(flowRunB, `Flow member B reply ${width}.\n\n` + Array.from({ length: 10 }, (_, i) => `Paragraph B${i + 1}: Long flow paragraph to verify reading continuity across last-run handoff.`).join('\n\n') + '\n\nFull flow report body preserved.');
        const flowToggle = workingRow.locator('[data-turn-everyone]');
        await expect(flowToggle).toBeVisible();
        await flowToggle.click();
        await expect(flowToggle).toHaveAttribute('aria-expanded', 'true');
        const flowReport = workingRow.locator('[data-turn-open="report"]').first();
        await expect(flowReport).toBeVisible();
        await flowReport.click();
        await expect(flowReport).toHaveAttribute('aria-expanded', 'true');
        await expect(workingRow).toContainText('Full flow report body preserved.');
        await settleMotion(page, workingRow, true);
        const area = page.locator('[data-reader-content]');
        // The lane heading stays over the exchanges while they pass under it.
        const heading = await area.evaluate(el => {
          const flow = el.querySelector<HTMLElement>('li[data-working-row] [data-turn-flow]')!;
          el.scrollTop += flow.getBoundingClientRect().top - el.getBoundingClientRect().top + 200;
          const top = el.getBoundingClientRect().top, head = flow.querySelector('[data-lane-head]')!.getBoundingClientRect();
          return { flowTop: flow.getBoundingClientRect().top - top, flowBottom: flow.getBoundingClientRect().bottom - top, headTop: head.top - top, headBottom: head.bottom - top };
        });
        expect(heading.flowTop, `${width}px: the exchanges start above the reader's top`).toBeLessThan(-150);
        expect(heading.flowBottom, `${width}px: the exchanges go on past the heading`).toBeGreaterThan(heading.headBottom + 100);
        expect(heading.headBottom, `${width}px: the lane heading stays in sight (${JSON.stringify(heading)})`).toBeGreaterThan(0);
        const scrolledTo = await area.evaluate(el => {
          const target = Math.min(350, Math.max(0, el.scrollHeight - el.clientHeight));
          el.scrollTop = target;
          return el.scrollTop;
        });
        expect(scrolledTo, `${width}px: LiveFlow test scrolled before handoff`).toBeGreaterThan(200);
        await page.waitForTimeout(100);
        const flowAnchorBeforeY = Math.round((await workingRow.locator('[data-turn-whole] [data-reading-anchor]').first().boundingBox())!.y);

        await scene.end(flowEnding.ownerRunId, 'Final owner result from flow');
        const workRow = page.locator('li[data-work-row]').first();
        await expect(workRow).toBeVisible();
        await expect(workRow.locator('[data-turn-work-head]')).toHaveAttribute('aria-expanded', 'true');
        await expect(workRow.locator('[data-turn-open="report"]').first()).toHaveAttribute('aria-expanded', 'true');
        await expect(workRow).toContainText('Full flow report body preserved.');
        await settleMotion(page, workRow, true);
        const flowAnchorAfterY = Math.round((await workRow.locator('[data-turn-whole] [data-reading-anchor]').first().boundingBox())!.y);
        expect(Math.abs(flowAnchorAfterY - flowAnchorBeforeY),
          `${width}px: LiveFlow reading anchor stays at same screen Y (${flowAnchorBeforeY} -> ${flowAnchorAfterY})`).toBeLessThanOrEqual(4);
      } finally {
        holdFlowTurns = false;
        while (heldFlowTurns.length) heldFlowTurns.shift()!();
        await Promise.allSettled(pendingFlowTurns);
        await page.unroute('**/task/turns?*', flowTurnsHandler);
      }

      // 4. When both DoneRow and LiveFlow have the same long report open simultaneously, whichever copy is read keeps outer Y and inner scroll.
      for (const activeSurface of ['live-done', 'live-flow'] as const) {
        const dual = await makeOwnedTask(`Dual open ${activeSurface} ${width}`);
        // Add a prior turn below so outer scroll never hits the document floor after handoff.
        await reports.report({
          task: dual.id, state: 'waiting', askTo: 'user', title: `Prior turn ${width}`,
          description: Array.from({ length: 10 }, (_, i) => `Prior paragraph ${i + 1} keeping room below.`).join('\n\n'),
          opId: randomUUID(), expectedTaskHash: (await taskStore.get(dual.id)).hash,
        }, dual.ownerActor, dual.runActor(dual.ownerRunId));
        await scene.end(dual.ownerRunId, 'Prior turn finished');
        const activeReq = await requests.request({
          task: dual.id, body: 'Active turn work', opId: randomUUID(),
          expectedTaskHash: (await taskStore.get(dual.id)).hash,
          expectedPlacementRevision: store.write(tx => tx.getPlacement(dual.owner.id)!.revision),
        }, { kind: 'human' }, { kind: 'human' });
        const activeOwnerRun = (activeReq.outcome as { request: { runId: string } }).request.runId;
        await scene.start(activeOwnerRun);

        const dualAux = await dual.placeMember();
        const dualAuxRun = await dual.askMember(dualAux, activeOwnerRun, 'Aux member work');
        await scene.start(dualAuxRun);
        await scene.end(dualAuxRun, `Aux reply ${width}.\n\n` + Array.from({ length: 8 }, (_, i) => `Aux paragraph ${i + 1}.`).join('\n\n'));

        await page.goto(`${runtime.origin}/?agent=1&task=${dual.id}`);
        await expect(workingRow).toBeVisible();
        await page.waitForTimeout(300);

        let holdDualTurns = true;
        const heldDualTurns: Array<() => void> = [];
        const pendingDualTurns: Promise<void>[] = [];
        const dualTurnsHandler = async (route: Parameters<Parameters<typeof page.route>[1]>[0]) => {
          if (!holdDualTurns) return route.continue();
          const done = new Promise<void>(resolve => heldDualTurns.push(resolve)).then(() => route.continue().catch(() => {}));
          pendingDualTurns.push(done);
          await done;
        };
        await page.route('**/task/turns?*', dualTurnsHandler);
        try {
          const dualMember = await dual.placeMember();
          const dualRun = await dual.askMember(dualMember, activeOwnerRun, 'Long dual report');
          await scene.start(dualRun);
          const needle = `Marker-${activeSurface}-${width}-P22`;
          const longReply = `Dual report ${activeSurface} ${width}.\n\n` + Array.from({ length: 33 }, (_, i) =>
            `Paragraph ${i + 2}: Continuous reading check across last-run handoff (Marker-${activeSurface}-${width}-P${i + 2}).`,
          ).join('\n\n');
          await scene.end(dualRun, longReply);

          const donePerson = workingRow.locator('[data-live-person]', { hasText: `Dual report ${activeSurface}` });
          const doneBtn = donePerson.locator(':scope > button[data-turn-seat]');
          await expect(doneBtn).toBeVisible();
          await doneBtn.click();
          await expect(doneBtn).toHaveAttribute('aria-expanded', 'true');
          await workingRow.locator('[data-turn-everyone]').click();
          const surfaceAnchor = workingRow.locator(`[data-reading-surface="${activeSurface}"][data-reading-anchor]`).first();
          await expect(surfaceAnchor).toBeVisible();
          await settleMotion(page, workingRow, true);
          expect(await workingRow.locator('[data-reading-anchor]').count()).toBe(2);

          const before = await page.evaluate(({ surface, text, offset }) => {
            const area = document.querySelector<HTMLElement>('[data-reader-content]')!;
            const anchor = document.querySelector<HTMLElement>(`li[data-working-row] [data-reading-surface="${surface}"][data-reading-anchor]`)!;
            const scroller = anchor.closest<HTMLElement>('[data-turn-whole]') ?? anchor;
            area.scrollTop = Math.max(0, area.scrollTop + (scroller.getBoundingClientRect().top - (area.getBoundingClientRect().top + offset)));
            area.dispatchEvent(new Event('scroll', { bubbles: false }));
            const para = [...anchor.querySelectorAll('p')].find(p => p.textContent?.includes(text))!;
            if (scroller.scrollHeight > scroller.clientHeight + 2) {
              scroller.scrollTop = Math.max(0, scroller.scrollTop + (para.getBoundingClientRect().top - scroller.getBoundingClientRect().top) - 40);
              scroller.dispatchEvent(new Event('scroll', { bubbles: false }));
            } else {
              area.scrollTop = Math.max(0, area.scrollTop + (para.getBoundingClientRect().top - area.getBoundingClientRect().top) - offset);
              area.dispatchEvent(new Event('scroll', { bubbles: false }));
            }
            return {
              y: Math.round(para.getBoundingClientRect().top),
              inner: Math.round(scroller.scrollTop),
              paraHeight: Math.round(para.getBoundingClientRect().height),
            };
          }, { surface: activeSurface, text: needle, offset: width === 390 ? 140 : 180 });
          await page.waitForTimeout(100);

          await scene.end(activeOwnerRun, 'Final dual owner result');
          await expect(workingRow).toBeHidden();
          const workRow = page.locator('li[data-work-row]').first();
          await expect(workRow).toBeVisible();
          await expect(workRow.locator('[data-reading-surface="history"][data-reading-anchor]').first()).toBeVisible();
          await settleMotion(page, workRow, true);

          const measureHistory = () => page.evaluate((text: string) => {
            const area = document.querySelector<HTMLElement>('[data-reader-content]')!;
            const areaRect = area.getBoundingClientRect();
            const anchor = document.querySelector<HTMLElement>('li[data-work-row] [data-reading-surface="history"][data-reading-anchor]')!;
            const scroller = anchor.closest<HTMLElement>('[data-turn-whole]') ?? anchor;
            const para = [...anchor.querySelectorAll('p')].find(p => p.textContent?.includes(text))!;
            const paraRect = para.getBoundingClientRect();
            return {
              y: Math.round(paraRect.top),
              inner: Math.round(scroller.scrollTop),
              paraHeight: Math.round(paraRect.height),
              areaTop: Math.round(areaRect.top),
              areaBottom: Math.round(areaRect.bottom),
            };
          }, needle);

          const heldPos = await measureHistory();
          // History's timeline leaves room for participant lanes beside an opened panel, so on phone widths a paragraph
          // handed off from the full-width DoneRow can wrap onto more lines. When wrapping stays the same, keep the
          // paragraph within 4px; when narrower lanes reflow the text, keep the reading passage in view without
          // accumulating reflow drift from paragraphs above the viewport.
          const reflowed = activeSurface === 'live-done' && heldPos.paraHeight !== before.paraHeight;
          if (reflowed) {
            expect(heldPos.y, `${width}px ${activeSurface} stays inside reading viewport (${heldPos.y} in ${heldPos.areaTop}..${heldPos.areaBottom})`).toBeGreaterThanOrEqual(heldPos.areaTop);
            expect(heldPos.y, `${width}px ${activeSurface} stays inside reading viewport (${heldPos.y} in ${heldPos.areaTop}..${heldPos.areaBottom})`).toBeLessThan(heldPos.areaBottom);
            expect(Math.abs(heldPos.y - before.y), `${width}px ${activeSurface} held outer Y after reflow (${before.y} -> ${heldPos.y})`).toBeLessThanOrEqual(60);
          } else {
            expect(Math.abs(heldPos.y - before.y), `${width}px ${activeSurface} held outer Y (${before.y} -> ${heldPos.y})`).toBeLessThanOrEqual(4);
          }
          expect(Math.abs(heldPos.inner - before.inner), `${width}px ${activeSurface} held inner scroll (${before.inner} -> ${heldPos.inner})`).toBeLessThanOrEqual(4);

          holdDualTurns = false;
          while (heldDualTurns.length) heldDualTurns.shift()!();
          await Promise.allSettled(pendingDualTurns);
          await page.waitForTimeout(300);
          const afterPos = await measureHistory();
          const expectedAfterY = reflowed ? heldPos.y : before.y;
          expect(Math.abs(afterPos.y - expectedAfterY), `${width}px ${activeSurface} after outer Y (${expectedAfterY} -> ${afterPos.y})`).toBeLessThanOrEqual(4);
          expect(Math.abs(afterPos.inner - before.inner), `${width}px ${activeSurface} after inner scroll (${before.inner} -> ${afterPos.inner})`).toBeLessThanOrEqual(4);
        } finally {
          holdDualTurns = false;
          while (heldDualTurns.length) heldDualTurns.shift()!();
          await Promise.allSettled(pendingDualTurns);
          await page.unroute('**/task/turns?*', dualTurnsHandler);
        }
      }
    }
  } finally {
    store.close();
  }
});

runningRunsTest('a done person opens on the disclosure step and lights the whole of its row', async ({ page, runtime, scene }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // A slow line: the whole report comes after the first line the card already knows has been drawn.
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const pending: Promise<void>[] = [];
  const resultHandler = async (route: Parameters<Parameters<typeof page.route>[1]>[0]) => {
    const done = held.then(() => route.continue().catch(() => {}));
    pending.push(done);
    await done;
  };
  await page.route('**/commands/run/get?*', resultHandler);
  try {
    await page.goto(`${runtime.origin}/?agent=1&task=${scene.busy}`);
    const row = page.locator('li[data-working-row]');
    await expect(row.locator('[data-turn-everyone]')).toBeVisible();
    const memberRun = await scene.queueBusyMember();
    await scene.start(memberRun);
    const reply = 'Finished the checks for the row. ' + 'The report goes past its first line, so the row opens to all of it. '.repeat(3).trimEnd()
      + '\n\nSecond paragraph of the done report.';
    await scene.end(memberRun, reply);
    const person = row.locator('[data-live-person]', { hasText: /Finished the checks for the row/ }).first();
    const head = person.locator(':scope > button[data-turn-seat]');
    await expect(head).toHaveAttribute('aria-expanded', 'false');
    await settleMotion(page, row, true);
    // The body's and the row's visible heights on every frame until the test stops it (following the compositor clip).
    const sample = () => person.evaluateHandle(element => {
      const box = element.querySelector<HTMLElement>('[data-disclosure-body]')!;
      const clip = box.querySelector<HTMLElement>(':scope > [data-disclosure-clip]');
      const bodyHeight = () => {
        const boxRect = box.getBoundingClientRect();
        if (!clip) return boxRect.height;
        return Math.max(0, Math.min(boxRect.height, clip.getBoundingClientRect().bottom - boxRect.top));
      };
      const rowHeight = () => {
        const boxRect = box.getBoundingClientRect();
        return element.getBoundingClientRect().height - Math.max(0, boxRect.height - bodyHeight());
      };
      const heights = [bodyHeight()], rows = [rowHeight()];
      let frame = requestAnimationFrame(function tick() {
        heights.push(bodyHeight()); rows.push(rowHeight());
        frame = requestAnimationFrame(tick);
      });
      return { stop: () => { cancelAnimationFrame(frame);
        return { body: [...heights, bodyHeight()], row: [...rows, rowHeight()] }; } };
    });
    const measure = () => person.evaluate(async element => {
      const box = element.querySelector<HTMLElement>('[data-disclosure-body]')!;
      const clip = box.querySelector<HTMLElement>(':scope > [data-disclosure-clip]');
      const visible = () => {
        const boxRect = box.getBoundingClientRect();
        return clip ? Math.max(0, Math.min(boxRect.height, clip.getBoundingClientRect().bottom - boxRect.top)) : boxRect.height;
      };
      const moving = () => (box.getAnimations?.({ subtree: true }) ?? []).some(
        move => move.playState === 'running' && move.id === 'fold-clip',
      );
      const drawn = visible();
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(null))));
      return { height: drawn, still: box.style.height === '' && !moving() && Math.abs(drawn - visible()) < 0.5 };
    });
    const between = (heights: number[]) => heights.filter(height => height > Math.min(...heights) + 1 && height < Math.max(...heights) - 1).length;
    /** The largest step against the way the row goes (down while it opens, up while it closes). */
    const against = (heights: number[], opening: boolean) => Math.max(0, ...heights.slice(1).map((height, at) => (opening ? -1 : 1) * (height - heights[at]!)));
    /** The whole way it goes, and its largest frame: a move taken in a frame is one step of the whole way. */
    const range = (heights: number[]) => Math.max(...heights) - Math.min(...heights);
    const jump = (heights: number[]) => Math.max(...heights.slice(1).map((height, at) => Math.abs(height - heights[at]!)));
    // What the frame is painted with, and whether the press or opened body paints over it.
    const paint = () => person.evaluate(element => {
      const press = element.querySelector<HTMLElement>(':scope > button[data-turn-seat]')!;
      const body = element.querySelector<HTMLElement>('[data-disclosure-body]')!;
      return {
        frame: getComputedStyle(element).backgroundColor,
        own: getComputedStyle(press).backgroundColor,
        body: getComputedStyle(body).backgroundColor,
      };
    });
    const CLEAR = 'rgba(0, 0, 0, 0)';
    expect((await paint()).frame, 'unhovered row frame starts clear').toBe(CLEAR);
    // Closed, the row lights as it did, the ink on its frame rather than under the press.
    await head.hover();
    await expect.poll(async () => (await paint()).frame).not.toBe(CLEAR);
    const closedHover = await paint();
    expect(closedHover.own, 'the closed press lays no ink of its own').toBe(CLEAR);
    // Opening, its body unfolds over the frames between, as every disclosure does.
    const opening = await sample();
    await head.click();
    await expect.poll(async () => (await measure()).height).toBeGreaterThan(4);
    await expect.poll(async () => (await measure()).still).toBe(true);
    const unfolded = await opening.evaluate(probe => probe.stop());
    await opening.dispose();
    // The line hands over as the body unfolds: the row only moves down while it opens.
    expect(against(unfolded.row, true), 'opening never takes the row back up').toBeLessThanOrEqual(0.5);
    expect(between(unfolded.body), 'the opening moves over the frames between').toBeGreaterThan(0);
    expect(jump(unfolded.body), 'the opening takes no whole way in one frame').toBeLessThan(range(unfolded.body));
    // The whole report takes the place of the first line known: it moves there over the frames between, rather than at once.
    const waiting = (await measure()).height;
    const arrival = await sample();
    await release();
    await expect(person).toContainText('Second paragraph of the done report.');
    await expect.poll(async () => (await measure()).still).toBe(true);
    const grown = await arrival.evaluate(probe => probe.stop());
    await arrival.dispose();
    await expect(head).toHaveAttribute('aria-expanded', 'true');
    expect((await measure()).height, 'the whole report takes the room').toBeGreaterThan(waiting + 20);
    expect(against(grown.row, true), 'the whole report never takes the row back up').toBeLessThanOrEqual(0.5);
    expect(between(grown.body), 'the whole report moves over the frames between').toBeGreaterThan(0);
    expect(jump(grown.body), 'the whole report takes no whole way in one frame').toBeLessThan(range(grown.body));
    // Pointed at its head, the whole frame lights, the opened body with it, and the ink is laid once.
    await head.hover();
    await expect.poll(async () => (await paint()).frame).toBe(closedHover.frame);
    const openHover = await paint();
    expect(openHover.own, 'the open press lays no ink under the head as well').toBe(CLEAR);
    expect(openHover.body, 'the opened body leaves the frame highlight visible').toBe(CLEAR);
    // Closing, its first line comes back as the body folds away: the row only moves up while it closes.
    const closing = await sample();
    await head.click();
    await expect(head).toHaveAttribute('aria-expanded', 'false');
    await page.waitForTimeout(600);
    const shut = await closing.evaluate(probe => probe.stop());
    await closing.dispose();
    expect(against(shut.row, false), 'closing never takes the row back down').toBeLessThanOrEqual(0.5);
    expect(between(shut.body), 'the closing moves over the frames between').toBeGreaterThan(0);
    expect(jump(shut.body), 'the closing takes no whole way in one frame').toBeLessThan(range(shut.body));
  } finally {
    release();
    await Promise.allSettled(pending);
    await page.unroute('**/commands/run/get?*', resultHandler);
  }
});

runningRunsTest('a live Work row header never overlaps its owner/agent with its live status at phone widths', async ({ page, runtime, scene }) => {
  for (const width of [390, 320, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`${runtime.origin}/?agent=1&task=${scene.queuedOnly}`);
    const head = page.locator('li[data-work-row] [data-work-row-head]').first();
    await expect(head.locator('[data-work-live]')).toBeVisible();
    await expect(head.locator('[data-row-agent]')).toBeVisible();
    await settleMotion(page, head, true);
    // A model name too long for a phone's line: the case in which a head that may wrap does.
    await head.locator('[data-agent-name]').evaluate(el => { el.textContent = 'claude-fable-5-2-extended-thinking'; });

    const layout = await head.evaluate(el => {
      const box = (sel: string) => {
        const node = el.querySelector<HTMLElement>(sel);
        if (!node) return null;
        const r = node.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      };
      const overlaps = (a: ReturnType<typeof box>, b: ReturnType<typeof box>) =>
        !!(a && b && a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5);
      const name = box('[data-row-name]')!;
      const time = box('[data-rail-time]')!;
      const kind = box('[data-row-kind]')!;
      const end = box('[data-row-end]')!;
      const agent = box('[data-row-agent]')!;
      const live = box('[data-work-live]')!;
      const liveSpans = [...el.querySelectorAll<HTMLElement>('[data-work-live] > span')].map(n => {
        const r = n.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      });
      const onKindLine = ['[data-row-party]', '[data-agent-name]', '[data-agent-effort]'].every(sel => {
        const part = box(sel)!;
        const middle = (part.top + part.bottom) / 2;
        return middle > kind.top && middle < kind.bottom;
      });
      return {
        onKindLine,
        kindOverlapsEnd: overlaps(kind, end),
        endOverlapsLive: overlaps(end, live),
        agentOverlapsLive: overlaps(agent, live),
        liveSpansOverlap: liveSpans.length >= 2 && overlaps(liveSpans[0]!, liveSpans[1]!),
        agentOverflow: Math.max(0, agent.right - name.right),
        liveOverflow: Math.max(0, live.right - name.right),
        viewportOverflow: Math.max(0, name.right - window.innerWidth),
        timeOutsideFirstLine: time.top < kind.top - 1 || time.bottom > kind.bottom + 1,
      };
    });
    if (width === 390) expect(layout.onKindLine, `${width}px: kind, party, model and effort share one line`).toBe(true);
    expect(layout.kindOverlapsEnd, `${width}px: kind must not overlap party tag`).toBe(false);
    expect(layout.endOverlapsLive, `${width}px: party tag must not overlap live status`).toBe(false);
    expect(layout.agentOverlapsLive, `${width}px: agent label must not overlap live status`).toBe(false);
    expect(layout.liveSpansOverlap, `${width}px: live status parts must not overlap`).toBe(false);
    expect(layout.agentOverflow, `${width}px: agent label stays inside row name`).toBeLessThanOrEqual(1);
    expect(layout.liveOverflow, `${width}px: live status stays inside row name`).toBeLessThanOrEqual(1);
    expect(layout.viewportOverflow, `${width}px: row name stays inside viewport`).toBeLessThanOrEqual(1);
    expect(layout.timeOutsideFirstLine, `${width}px: rail time stays aligned with the first line`).toBe(false);
  }
});
