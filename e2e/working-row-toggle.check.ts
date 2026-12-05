/**
 * The Working row opens and closes as every History row does (history-row-toggle): its body unfolds over the
 * shared disclosure step, so the row grows over several frames rather than at once, only grows while it opens and only
 * shrinks while it closes, its head (time, who, ⌄) stays still, and its words are drawn on every frame of the way,
 * once (never a folding copy over an unfolding one), with no empty band under them on the way; the step under them
 * switches at once and keeps the row from moving against its press. Before any press it stands still: its folded lines
 * are drawn where they are, not slid out as the page comes.
 */
import { join } from 'node:path';
import { appendFileSync, writeFileSync } from 'node:fs';
import type { Locator } from '@playwright/test';
import { RunStore } from '@alpacawork/runs';
import { OutputActivityReader } from '@alpacawork/backend/test-dist/runs/activity.js';
import { AGENT_RUNTIME_ADAPTERS } from '@alpacawork/backend/test-dist/agents/registry.js';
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
  const said = () => [...item.querySelectorAll('[data-working-note]')].some(note => {
    const box = note.getBoundingClientRect(), clip = note.closest('[data-disclosure-body]')?.getBoundingClientRect();
    return box.height >= 1 && (!clip || clip.height >= Math.min(box.height, 1));
  });
  const copies = () => item.querySelectorAll('[data-working-note]').length;
  // What the lead's body shows under the end of its words: nothing, on any frame.
  const band = () => {
    const body = item.querySelector<HTMLElement>('[data-working-person] [data-disclosure-body]')!;
    const note = body.querySelector('[data-working-note]')!;
    // The words are seen down to their end or to the first clip round them, whichever comes first.
    let seen = note.getBoundingClientRect().bottom;
    for (let clip = note.parentElement; clip; clip = clip.parentElement) {
      if (getComputedStyle(clip).overflowY !== 'visible') seen = Math.min(seen, clip.getBoundingClientRect().bottom);
      if (clip === body) break;
    }
    return Math.max(0, Math.round(body.getBoundingClientRect().bottom - seen));
  };
  const heights = [item.getBoundingClientRect().height], heads = [head()], seen = [said()], counts = [copies()], bands = [band()], start = performance.now();
  const frame = () => {
    heights.push(item.getBoundingClientRect().height); heads.push(head()); seen.push(said()); counts.push(copies()); bands.push(band());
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
    let followUpReported!: ReturnType<typeof row.getByRole>;
    let followUpSettledBeforeDetails = 0;
    let turnsResponse: Promise<unknown> | null = null;
    try {
      const followUpRun = await scene.queueMemberFollowUp(memberRun);
      const reply = 'The work is complete. ' + 'The history preview and nearby controls maintained their place during every update. '.repeat(3).trimEnd();
      const reported = row.getByRole('button', { name: /The work is complete/, expanded: true });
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
      followUpReported = row.getByRole('button', { name: /The follow-up check is complete/, expanded: true });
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
