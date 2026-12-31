/**
 * The Working row and the History row that takes its place keep the turn's exchanges, an opened report and the reading
 * position while Runs start, progress and end.
 */
import { join } from 'node:path';
import { appendFileSync } from 'node:fs';
import type { Locator } from '@playwright/test';
import { RunStore } from '@alpacawork/runs';
import { OutputActivityReader } from '@alpacawork/backend/test-dist/runs/activity.js';
import { AGENT_RUNTIME_ADAPTERS } from '@alpacawork/backend/test-dist/agents/registry.js';
import { runningRunsTest } from './fixture/running-runs.ts';
import { expect, settleMotion } from './fixtures.ts';

const words = '調査をまとめました。History の各項目の開閉を確かめ、作業者の出力欄も同じ部品で開閉させます。'.repeat(6);

/**
 * Sample the exchanges against the working row, even if the reader scrolls to keep its place. Whether they show is read
 * from the clips around them: while a clip animates, a hit test answers from an earlier frame's clip than the painted one.
 */
const exchangeFrames = (exchanges: Locator) => exchanges.evaluateHandle(button => {
  const row = button.closest('li[data-working-row]')!;
  const showsWithin = (around: Element, top: number, bottom: number) => {
    const { clipPath, overflowY } = getComputedStyle(around), box = around.getBoundingClientRect();
    const inset = clipPath.match(/^inset\(([^)]*?)(?: round .*)?\)$/)?.[1]?.split(' ').map(parseFloat);
    if (!inset && overflowY === 'visible') return true;
    return top >= box.top + (inset?.[0] ?? 0) - 1 && bottom <= box.bottom - (inset?.[2] ?? inset?.[0] ?? 0) + 1;
  };
  const sample = () => {
    const { y, bottom } = button.getBoundingClientRect();
    let visible = y >= 0 && bottom <= innerHeight;
    for (let around = button.parentElement; visible && around; around = around.parentElement) visible = showsWithin(around, y, bottom);
    return { y: y - row.getBoundingClientRect().y, expanded: button.getAttribute('aria-expanded'), visible };
  };
  const frames = [sample()];
  let next = requestAnimationFrame(function tick() { frames.push(sample()); next = requestAnimationFrame(tick); });
  return { stop: () => { cancelAnimationFrame(next); return [...frames, sample()]; } };
});

runningRunsTest('the turn exchanges stay visible as work starts and progresses at 390px', async ({ page, runtime, scene }) => {
  await page.setViewportSize({ width: 390, height: 1020 });
  await page.goto(`${runtime.origin}/?agent=1&task=${scene.busy}`);
  const row = page.locator('li[data-working-row]'), exchanges = row.locator('[data-turn-everyone]');
  const lead = row.locator('[data-working-here]'), note = lead.locator('[data-working-note]');
  // Folded, the card shows its newest child; the one at work is an older one.
  const child = row.locator('[data-child-work]').filter({ hasText: 'A child at work' });
  // The sheet at full height: at half, the exchanges start against its foot and any new row takes them below the screen.
  await page.locator('aside[data-reader-mode] [data-reader-grow]').click();
  const memberRun = await scene.queueBusyMember();
  const member = row.locator(`[data-working-run="${memberRun}"]`);
  await expect(exchanges).toHaveAttribute('aria-expanded', 'false');
  await expect(note).toHaveCount(0);
  await row.getByRole('button', { name: /more subtask/ }).click();
  await expect(child).toBeVisible();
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
  for (const [label, text] of [['first note', short], ['longer plan', words], ['shorter update', short]] as const) {
    await watchUpdate(label, async () => {
      leadOutput({ type: 'item.completed', item: { type: 'agent_message', text } });
      await expect(note).toHaveText(text);
    });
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

  await watchUpdate('member starts working', async () => {
    await scene.start(memberRun);
    await expect(member).toBeVisible();
    await expect(member).toContainText('Help');
  });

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
  // Only those still at work stand in the card; a finished reply is counted on the exchange history row.
  const reports = row.locator('[data-live-flow-reports]');
  let followUpSettledBeforeDetails = 0;
  let turnsResponse: Promise<unknown> | null = null;
  try {
    const followUpRun = await scene.queueMemberFollowUp(memberRun);
    const reply = 'The work is complete. ' + 'The history preview and nearby controls maintained their place during every update. '.repeat(3).trimEnd();
    await watchUpdate('member finishes working with follow-up queued and details held', async () => {
      await scene.end(memberRun, reply);
      await expect(member).toHaveCount(0);
      await expect(reports).toContainText('2');
      await expect.poll(() => pending.length).toBeGreaterThan(0);
    });

    const followUp = row.locator(`[data-working-run="${followUpRun}"]`);
    await watchUpdate('member starts queued follow-up while details remain held', async () => {
      await scene.start(followUpRun);
      await expect(followUp).toBeVisible();
      await expect(followUp.locator('[data-working-head]')).toHaveAttribute('aria-expanded', 'true');
    });

    const followUpOutput = output(store.folder(followUpRun));
    followUpOutput({ type: 'item.completed', item: { type: 'agent_message', text: words.slice(0, 230) } });
    await expect(followUp.locator('[data-working-note]')).toHaveText(words.slice(0, 230));
    await settleMotion(page, row, true);
    await exchanges.scrollIntoViewIfNeeded();

    const followUpReply = 'The follow-up check is complete. ' + 'The history preview and nearby controls maintained their place during every update. '.repeat(3).trimEnd();
    await watchUpdate('member finishes follow-up while details remain held from before queueing', async () => {
      await scene.end(followUpRun, followUpReply);
      await expect(followUp).toHaveCount(0);
      await expect(reports).toContainText('3');
    });
    followUpSettledBeforeDetails = (await exchanges.boundingBox())!.y - (await row.boundingBox())!.y;
    turnsResponse = page.waitForResponse(res => res.url().includes('/task/turns?') && res.ok());
  } finally {
    releaseDetails();
    await Promise.all(pending);
    await page.unroute('**/task/turns?*', hold);
  }
  const afterDetails = await watchUpdate('delayed turn details arrive after both Runs finished', async () => {
    await turnsResponse;
    await expect(reports).toContainText('3');
  });
  expect(Math.abs(afterDetails.at(-1)! - followUpSettledBeforeDetails), 'reading delayed turn details leaves the exchanges in place')
    .toBeLessThanOrEqual(1);
});

runningRunsTest('the Working card does not vanish at once when its Run ends after the report', async ({ page, runtime, scene }) => {
  await page.goto(`${runtime.origin}/?agent=1&task=${scene.single}`);
  const card = page.locator('li[data-working-row]'), report = page.locator('[data-report-key]').filter({ hasText: 'Filter fixed' });
  await expect(card).toBeVisible();
  // Past the list's initial settling period, in which a change is drawn without moving.
  await page.waitForTimeout(1200);
  await scene.reportDone('Filter fixed');
  await expect(report).toBeVisible();
  await settleMotion(page, report, true);
  // Every frame: where the report stands, and whether the card above it is still drawn.
  const probe = await report.evaluateHandle(row => {
    const sample = () => ({ y: row.getBoundingClientRect().y, card: !!document.querySelector('[data-report-feed] li[data-working-row]') });
    const frames = [sample()];
    let next = requestAnimationFrame(function tick() { frames.push(sample()); next = requestAnimationFrame(tick); });
    return { stop: () => { cancelAnimationFrame(next); return frames; } };
  });
  await scene.end(scene.singleRun);
  await expect(card).toHaveCount(0);
  await settleMotion(page, report, true);
  const frames = await probe.evaluate(seen => seen.stop());
  const from = frames[0]!.y, to = frames.at(-1)!.y;
  expect(from - to, 'the report moves up into the card\'s place').toBeGreaterThan(50);
  expect(frames.filter(frame => frame.card && frame.y < from - 5 && frame.y > to + 5).length,
    'the card is still drawn while the report is on its way up').toBeGreaterThan(0);
});

runningRunsTest('the rows under one that leaves the Working card move up into its place, uncut, as a question arrives', async ({ page, runtime, scene }) => {
  await page.goto(`${runtime.origin}/?agent=1&task=${scene.busy}`);
  const under = page.locator('li[data-working-row] [data-child-work]').first();
  await expect(under).toBeVisible();
  // Past the list's initial settling period, in which a change is drawn without moving.
  await page.waitForTimeout(1200);
  const probe = await under.evaluateHandle(row => {
    const sample = () => {
      const { y, bottom } = row.getBoundingClientRect();
      return { y: y - row.closest('li[data-working-row]')!.getBoundingClientRect().y,
        cut: bottom - row.closest('[data-motion-content]')!.getBoundingClientRect().bottom };
    };
    const frames = [sample()];
    let next = requestAnimationFrame(function tick() { frames.push(sample()); next = requestAnimationFrame(tick); });
    return { stop: () => { cancelAnimationFrame(next); return frames; } };
  });
  // The question's History row arrives as the member's row, above the child's, leaves.
  await scene.askBusy();
  await scene.end(scene.busyMember);
  await expect(page.locator(`[data-working-run="${scene.busyMember}"]`)).toHaveCount(0);
  await settleMotion(page, under, true);
  const frames = await probe.evaluate(seen => seen.stop());
  const from = frames[0]!.y, to = frames.at(-1)!.y;
  expect(from - to, 'the child\'s row moves up into the member\'s place').toBeGreaterThan(40);
  expect(frames.filter(({ y }) => y < from - 5 && y > to + 5).length, 'it is drawn on the way there').toBeGreaterThan(0);
  expect(Math.max(...frames.map(({ cut }) => cut)), 'the card never cuts it off').toBeLessThanOrEqual(1);
});

runningRunsTest('a live Work row header never overlaps its owner/agent with its live status at phone widths', async ({ page, runtime, scene }) => {
  await scene.holdQueuedOnly();
  for (const width of [390, 320]) {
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

runningRunsTest('a held queued turn keeps its NG check inside the WorkRow tray and collapses cleanly without duplication', async ({ page, runtime, scene }) => {
  await scene.holdQueuedOnly();
  scene.checkEvent(scene.queuedOnly, 1, { added: 'Verify turn check collapses cleanly' });
  scene.checkEvent(scene.queuedOnly, 1, { ng: 'Still failing' });
  for (let id = 2; id <= 8; id++) scene.checkEvent(scene.queuedOnly, id, { added: `Pending check ${id}` });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${runtime.origin}/?agent=1&task=${scene.queuedOnly}`);
  const workRow = page.locator('li[data-work-row]').first();
  const tray = workRow.locator('[data-turn-footer-tray]');
  const toggle = tray.locator('[data-turn-check-toggle="working"]');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(tray.locator('[data-turn-check-row="C1"]')).toBeVisible();
  await expect(page.locator('[data-turn-check-preview]')).toHaveCount(0);
  // Checks sit inside WorkRow's tray rather than floating outside the turn list.
  await expect(page.locator('[data-working-turn-checks]')).toHaveCount(1);
  await expect(tray.locator('[data-turn-work-head]')).toHaveCount(0);
  await settleMotion(page, workRow, true);

  // Sample every animation frame during collapse and reopen: zero duplicate check rows and no preview strip.
  const probe = await tray.evaluateHandle(el => {
    const sample = () => {
      const ids = [...el.querySelectorAll<HTMLElement>('[data-turn-check-row]')].map(r => r.dataset.turnCheckRow);
      return { total: ids.length, unique: new Set(ids).size, preview: el.querySelectorAll('[data-turn-check-preview]').length };
    };
    const frames = [sample()];
    let next = requestAnimationFrame(function tick() { frames.push(sample()); next = requestAnimationFrame(tick); });
    return { stop: () => { cancelAnimationFrame(next); return [...frames, sample()]; } };
  });
  // What folds is under the heading, which has a body of its own.
  const body = tray.locator('[data-working-turn-checks] [data-disclosure-body]:not(:has([data-turn-check-toggle]))').first();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(body).toHaveAttribute('data-open', 'false');
  await settleMotion(page, workRow, true);
  expect((await body.boundingBox())!.height).toBeLessThan(1);

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(body).toHaveAttribute('data-open', 'true');
  await settleMotion(page, workRow, true);
  expect((await body.boundingBox())!.height).toBeGreaterThan(20);
  await expect(tray.locator('[data-turn-check-row="C1"]')).toBeVisible();
  const frames = await probe.evaluate(seen => seen.stop());
  await probe.dispose();
  expect(frames.filter(f => f.total !== f.unique || f.preview > 0), 'no duplicate rows or preview on any frame').toEqual([]);

  // The steps are slowed to be read.
  await page.addStyleTag({ content: ':root { --motion-sweep: 2000ms !important; }' });

  // With one passed, the list folds in its middle: the hidden rows stand before the last shown one, which passed.
  scene.checkEvent(scene.queuedOnly, 8, { ok: 'Passes' });
  await expect(tray.locator('[data-turn-check-row]').last()).toHaveAttribute('data-turn-check-row', 'C8');
  await expect(tray.locator('[data-motion-gone]')).toHaveCount(0);
  // A row on its way is drawn once more while it leaves.
  const more = tray.locator('[data-turn-check-more]');
  const rows = tray.locator('[data-turn-check-row]:not([data-motion-gone] *)');
  await expect(rows).toHaveCount(6);
  const shown = await rows.evaluateAll(seen => seen.map(row => (row as HTMLElement).dataset.turnCheckRow));

  // Opened and folded again, the rows behind "more" are none of the list's: the next verdict draws none of them leaving.
  await more.click();
  await expect(rows).toHaveCount(8);
  await settleMotion(page, workRow, true);
  await more.click();
  await expect(rows).toHaveCount(6);
  scene.checkEvent(scene.queuedOnly, 4, { ng: 'Check the new result' });

  // The verdict lights its row on the ground a hover takes, before the row takes its place.
  const lit = rows.filter({ has: page.locator('[data-row-light]') });
  await expect(lit).toHaveAttribute('data-turn-check-row', 'C4');
  const grounds = await lit.evaluate(row => {
    const box = (element: Element, pseudo?: string) => {
      const { inset, width, height, borderRadius } = getComputedStyle(element, pseudo);
      return [inset, width, height, borderRadius];
    };
    return { light: box(row.querySelector('[data-row-light]')!), hover: box(row, '::after') };
  });
  expect(grounds.light).toEqual(grounds.hover);
  const leaving = tray.locator('[data-motion-gone] [data-turn-check-row]');
  await expect(leaving.first()).toBeAttached();
  for (const id of await leaving.evaluateAll(gone => gone.map(row => (row as HTMLElement).dataset.turnCheckRow))) expect(shown).toContain(id);
  await expect(rows.nth(1)).toHaveAttribute('data-turn-check-row', 'C4');
});

runningRunsTest('a check being checked half fills its circle and then becomes the verdict without moving anything round it', async ({ page, runtime, scene }) => {
  for (let id = 1; id <= 4; id++) scene.checkEvent(scene.single, id, { added: `Pending check ${id}` });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${runtime.origin}/?agent=1&task=${scene.single}`);
  const card = page.locator('[data-working-turn-checks]');
  const row = (id: string) => card.locator(`[data-turn-check-row="${id}"]:not([data-motion-gone] *)`);
  await expect(row('C4')).toBeVisible();
  await settleMotion(page, card, true);

  // Every frame of each change: the mark keeps its place and size, and its row its height.
  const watch = (id: string) => row(id).evaluateHandle(el => {
    const sample = () => {
      const mark = el.querySelector('[data-check-mark]')!.getBoundingClientRect(), own = el.getBoundingClientRect();
      return [mark.width, mark.height, mark.left - own.left, mark.top - own.top, own.height].map(size => Math.round(size * 10) / 10).join(' ');
    };
    const seen = new Set([sample()]);
    let next = requestAnimationFrame(function tick() { seen.add(sample()); next = requestAnimationFrame(tick); });
    return { stop: () => { cancelAnimationFrame(next); return [...seen]; } };
  });
  const mark = (id: string) => row(id).locator('[data-check-mark]');
  const starting = await watch('C1');
  scene.beginChecks('C1', 'C2');
  await expect(mark('C1')).toHaveAttribute('data-check-mark', 'checking');
  await expect(mark('C2')).toHaveAttribute('data-check-mark', 'checking');
  await expect(card.locator('[data-turn-check-counts] [data-check-mark="checking"]')).toHaveCount(1);
  // Work under way moves elsewhere; its marks stand still.
  expect(await card.locator('[data-check-mark="checking"]').evaluateAll(marks => marks.flatMap(each => each.getAnimations({ subtree: true }).filter(move => move.effect!.getTiming().iterations === Infinity)).length)).toBe(0);
  await expect(mark('C1').locator('svg')).toHaveCount(1);
  expect(await starting.evaluate(seen => seen.stop()), 'the start moves nothing').toHaveLength(1);

  const ending = await watch('C1');
  scene.checkEvent(scene.single, 1, { ok: 'Passes' });
  await expect(mark('C1')).toHaveAttribute('data-check-mark', 'ok');
  await expect(mark('C1').locator('[data-check-mark] > [aria-hidden]')).toHaveCount(0);
  expect(await ending.evaluate(seen => seen.stop()), 'the verdict moves nothing in its row').toHaveLength(1);
  await expect(mark('C2')).toHaveAttribute('data-check-mark', 'checking');

  // An NG checked again gains its tag within the line, and every count says it as its mark does: under way.
  scene.checkEvent(scene.single, 2, { ng: 'Fails' });
  await expect(mark('C2')).toHaveAttribute('data-check-mark', 'ng');
  await settleMotion(page, card, true);
  const again = await watch('C2'), counts = card.locator('[data-turn-check-counts]').first();
  const counted = () => counts.locator(':scope > *').allInnerTexts().then(all => all.map(each => each.trim()));
  await expect.poll(counted).toEqual(['Passed 1', 'Failed 1', 'Not checked yet 2']);
  scene.beginChecks('C2');
  await expect(mark('C2')).toHaveAttribute('data-check-mark', 'checking');
  await expect(row('C2').locator('[data-turn-check-tag="ng"]')).toBeVisible();
  await expect.poll(counted).toEqual(['Passed 1', 'Checking 1', 'Not checked yet 2']);
  await expect(mark('C2').locator('svg')).toHaveCount(1);
  expect(await again.evaluate(seen => seen.stop()), 'the second look moves nothing in its row').toHaveLength(1);

  // Opened, the mark becomes the verdict where it stands, and what is under it glides to make room for the reason.
  await row('C3').click();
  const stage = page.locator('[data-check-stage]'), now = stage.locator('[data-check-mark]').first(), details = stage.locator('[data-check-details]');
  scene.beginChecks('C3');
  await expect(now).toHaveAttribute('data-check-mark', 'checking');
  await expect(now.locator('svg')).toHaveCount(1);
  const making = await details.evaluateHandle(el => {
    const tops = [el.getBoundingClientRect().top];
    let next = requestAnimationFrame(function tick() { tops.push(el.getBoundingClientRect().top); next = requestAnimationFrame(tick); });
    return { stop: () => { cancelAnimationFrame(next); return tops; } };
  });
  scene.checkEvent(scene.single, 3, { ok: 'Passes' });
  await expect(stage.locator('[data-verdict-note="ok"]')).toBeVisible();
  await expect(now).toHaveAttribute('data-check-mark', 'ok');
  await settleMotion(page, stage, true);
  const tops = await making.evaluate(seen => seen.stop()), room = tops.at(-1)! - tops[0]!;
  expect(room).toBeGreaterThan(20);
  expect(tops.some(top => top - tops[0]! > room * 0.1 && top - tops[0]! < room * 0.9), 'the details glide').toBe(true);
});

runningRunsTest('the overview heading keeps to one line whatever its counts are, so nothing under it shifts', async ({ page, runtime, scene }) => {
  for (let id = 1; id <= 34; id++) {
    scene.checkEvent(scene.single, id, { added: `Check ${id}` });
    scene.checkEvent(scene.single, id, id > 26 ? { ok: 'Passes' } : { ng: 'Fails' });
  }
  const heading = page.locator('[data-inbox-widget="checklist"] [data-widget-caption]'), checking = heading.locator('[data-widget-checking]');
  /** The heading's height, and which of its counts are seen, each of them whole. */
  const seen = () => heading.evaluate(el => {
    const line = el.querySelector('[data-widget-check-counts]')!, box = line.getBoundingClientRect();
    const counts = [...line.children].map(each => ({ text: each.textContent, at: each.getBoundingClientRect() })).filter(({ at }) => at.top < box.bottom);
    return { height: el.getBoundingClientRect().height, counts: counts.map(({ text }) => text), whole: counts.every(({ at }) => at.left >= box.left - 0.5 && at.right <= box.right + 0.5) };
  });
  const widths = [1280, 1440, 1520, 1600, 1720], heights = new Set<number>();
  await page.setViewportSize({ width: 1720, height: 800 });
  await page.goto(`${runtime.origin}/?agent=1&task=${scene.single}`);
  const measure = async (counts: number) => {
    for (const width of widths) {
      await page.setViewportSize({ width, height: 800 });
      await expect.poll(async () => (await seen()).whole, { message: `at ${width}px` }).toBe(true);
      const now = await seen();
      heights.add(now.height);
      // What gives way is how many passed; the counts that need the reader stay.
      expect(now.counts.length, `at ${width}px: ${now.counts.join(' | ')}`).toBeGreaterThanOrEqual(counts);
    }
  };
  await expect(heading.locator('[data-widget-ng]')).toHaveText('NG 26');
  await measure(1);
  await scene.beginChecks('C1', 'C2', 'C3', 'C4');
  await expect(checking).toHaveAttribute('title', 'Checking 4');
  await measure(2);
  await scene.beginChecks('C5', 'C6', 'C7', 'C8', 'C9', 'C10', 'C11', 'C12');
  await expect(checking).toHaveAttribute('title', 'Checking 12');
  await measure(2);
  expect([...heights]).toHaveLength(1);
});

runningRunsTest('an NG looked at again keeps its name and its reason as they are while the new check begins and ends', async ({ page, runtime, scene }) => {
  for (let id = 1; id <= 3; id++) scene.checkEvent(scene.single, id, { added: `Pending check ${id}, in words that reach the end of a line` });
  const fail = (id: number) => scene.checkEvent(scene.single, id, { ng: 'The last column is cut' });
  fail(1);
  fail(2);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${runtime.origin}/?agent=1&task=${scene.single}`);

  // The overview: the tag of the NG comes into a place kept for it, so the name wraps the same throughout.
  const line = page.locator('[data-summary-line="C2"]'), name = line.locator('[data-widget-row-title]'), mark = line.locator('[data-check-mark]');
  await expect(mark).toHaveAttribute('data-check-mark', 'ng');
  const size = () => name.evaluate(el => { const { width, height } = el.getBoundingClientRect(); return `${width} ${height}`; }), still = await size();
  await scene.beginChecks('C2');
  await expect(mark).toHaveAttribute('data-check-mark', 'checking');
  expect(await size()).toBe(still);
  fail(2);
  await expect(mark).toHaveAttribute('data-check-mark', 'ng');
  expect(await size()).toBe(still);

  // Opened: the line of the new check comes and goes over the reason, which glides whole.
  await page.locator('[data-turn-check-row="C1"]').click();
  const stage = page.locator('[data-check-stage]');
  await expect(stage.locator('[data-verdict-note="ng"]')).toBeVisible();
  await settleMotion(page, stage, true);
  const watch = () => stage.locator('[data-verdict-note="ng"]').evaluateHandle(note => {
    const seen: { shown: number; top: number }[] = [];
    // As drawn: how much of it its clips let through, and where it stands.
    const sample = () => {
      const { top, bottom } = note.getBoundingClientRect();
      let foot = bottom;
      for (let up = note.parentElement; up && !up.matches('[data-check-stage]'); up = up.parentElement)
        if (getComputedStyle(up).overflowY === 'clip') foot = Math.min(foot, up.getBoundingClientRect().bottom);
      seen.push({ shown: Math.round(foot - top), top });
    };
    sample();
    let next = requestAnimationFrame(function tick() { sample(); next = requestAnimationFrame(tick); });
    const rests = async () => { do await new Promise(requestAnimationFrame); while (seen.at(-1)!.top === seen[0]!.top || new Set(seen.slice(-12).map(each => each.top)).size > 1); };
    return { rests, stop: () => { cancelAnimationFrame(next); return seen; } };
  });
  for (const change of [() => scene.beginChecks('C1'), () => fail(1)]) {
    const frames = await watch();
    await change();
    await frames.evaluate(seen => seen.rests());
    const seen = await frames.evaluate(each => each.stop()), way = seen.at(-1)!.top - seen[0]!.top;
    expect(Math.abs(way)).toBeGreaterThan(20);
    expect(new Set(seen.map(each => each.shown)).size, 'the reason stays whole').toBe(1);
    expect(seen.some(each => (each.top - seen[0]!.top) / way > 0.1 && (each.top - seen[0]!.top) / way < 0.9), 'it glides').toBe(true);
  }
});

for (const [behind, read] of [['checklist', /\/checklist\?/], ['history of the check', /\/deliverable\/get\?.*item=/]] as const)
  runningRunsTest(`a result that comes to an opened check while the ${behind} is still to be read shows no other state between`, async ({ page, runtime, scene }) => {
    scene.checkEvent(scene.single, 1, { added: 'Never checked before' });
    scene.checkEvent(scene.single, 2, { added: 'Passed before' });
    scene.checkEvent(scene.single, 2, { ok: 'Passes' });
    await scene.beginChecks('C1', 'C2');
    const stage = page.locator('[data-check-stage]');
    for (const [id, before] of [[1, 'checking'], [2, 'ok']] as const) {
      await page.goto(`${runtime.origin}/?agent=1&task=${scene.single}`);
      await page.locator(`[data-turn-check-row="C${id}"]`).click();
      await expect(stage.locator(`[data-check-mark="${before}"]`)).toBeVisible();
      // The mark of the agent at work goes on moving, so the stage rests once only endless motion is left.
      await expect.poll(() => page.evaluate(() => document.getAnimations().filter(each => each.playState === 'running' && each.effect!.getComputedTiming().endTime !== Infinity).length)).toBe(0);
      const states = await page.evaluateHandle(() => {
        const seen: string[] = [];
        const sample = () => {
          const said = ['[data-check-stage]', '[role="tab"][aria-selected="true"]'].map(place =>
            [...document.querySelectorAll(`${place} [data-check-mark]`)].map(mark => mark.getAttribute('data-check-mark')).join('+')).join(' / ');
          if (seen.at(-1) !== said) seen.push(said);
        };
        sample();
        let next = requestAnimationFrame(function tick() { sample(); next = requestAnimationFrame(tick); });
        return { stop: () => { cancelAnimationFrame(next); return seen; } };
      });
      let late = 0;
      await page.route(read, async route => { late++; await new Promise(done => setTimeout(done, 600)); await route.continue(); });
      scene.checkEvent(scene.single, id, { ng: 'Fails' });
      await expect(stage.locator('[data-verdict-note="ng"]')).toBeVisible();
      await expect.poll(() => late).toBeGreaterThan(0);
      await page.waitForTimeout(1200);
      await page.unroute(read);
      const seen = await states.evaluate(each => each.stop());
      for (const place of [0, 1]) expect([...new Set(seen.map(each => each.split(' / ')[place]))], seen.join(' → ')).toEqual([before, 'ng']);
    }
  });

runningRunsTest('counts that take a second line in a narrow card glide the checks under them down', async ({ page, runtime, scene }) => {
  for (let id = 1; id <= 4; id++) scene.checkEvent(scene.single, id, { added: `Pending check ${id}` });
  await page.setViewportSize({ width: 412, height: 900 });
  await page.goto(`${runtime.origin}/?agent=1&task=${scene.single}`);
  const card = page.locator('[data-working-turn-checks]'), toggle = card.locator('[data-turn-check-toggle]');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(card.locator('[data-turn-check-row="C4"]')).toBeVisible();
  await settleMotion(page, card, true);
  const list = await card.evaluateHandle(el => {
    const under = el.querySelector('[data-turn-check-row]')!.closest('[data-disclosure-body]')!;
    const top = () => under.getBoundingClientRect().top - el.getBoundingClientRect().top;
    const tops = [top()];
    let next = requestAnimationFrame(function tick() { tops.push(top()); next = requestAnimationFrame(tick); });
    const rests = async () => { do await new Promise(requestAnimationFrame); while (tops.at(-1) === tops[0] || new Set(tops.slice(-12)).size > 1); };
    return { rests, stop: () => { cancelAnimationFrame(next); return tops; } };
  });
  scene.checkEvent(scene.single, 1, { ok: 'Passes' });
  scene.checkEvent(scene.single, 2, { ng: 'Fails' });
  scene.beginChecks('C3');
  await expect(card.locator('[data-turn-check-counts] > *')).toHaveCount(4);
  await expect(card.locator('[data-check-mark="ng"]').first()).toBeVisible();
  // The mark of the agent at work goes on moving, so the list itself says when it rests.
  await list.evaluate(seen => seen.rests());
  const tops = await list.evaluate(seen => seen.stop()), room = tops.at(-1)! - tops[0]!;
  expect(room, 'the counts took another line').toBeGreaterThan(8);
  expect(tops.some(top => top - tops[0]! > room * 0.1 && top - tops[0]! < room * 0.9), 'the checks glide').toBe(true);
});
