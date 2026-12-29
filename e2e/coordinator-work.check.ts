import { activeCoordinatorRuns } from '@alpacawork/backend/test-dist/coordinator/requests.js';
import { fixtureAgentSetting, installAgentStub } from '../tests/helpers/agent-stub.ts';
import { writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { writeFixtureConfig } from './fixture-writes.ts';
import { test, expect, open, openCoordinator, settleMotion, writeCoordinator } from './fixtures.ts';
import { readyCoordinator, foldConversation } from './coordinator-fixture.ts';

function configureWorkAgent(root: string) {
  const agent = new URL('../tests/fixtures/fake-work-agent.mjs', import.meta.url).pathname;
  const existing = parse(readFileSync(join(root, 'config.yaml'), 'utf8'));
  installAgentStub(root, 'claude', [process.execPath, agent]);
  const setting = fixtureAgentSetting('claude');
  setting.params.model = ['opus'];
  setting.params.effort = ['medium'];
  writeFixtureConfig(root, stringify({ ...existing, agents: { ...existing.agents, fake: setting } }),
    { coordinator: [{ agent: 'fake', values: { model: 'opus', effort: 'medium' } }] });
}

test.use({ isolated: true, fixedTime: false });
test('observed work reaches folded and open conversation without rereading it', async ({ page, runtime }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  configureWorkAgent(runtime.root);
  let reads = 0;
  page.on('request', request => { if (request.method() === 'GET' && new URL(request.url()).pathname === '/api/coordinator') reads++; });
  await open(page, runtime);
  await writeCoordinator(page);
  await readyCoordinator(page, runtime);
  await page.keyboard.insertText('Show the observed work');
  await page.locator('[data-ask-send]').click();
  const pill = page.locator('[data-coordinator-pill]');
  await expect(pill).toContainText('New task');
  const first = await (await page.request.get(runtime.origin + '/api/coordinator')).json();
  await openCoordinator(page);
  // Open, the step itself is read as it was run on the work line, the seconds at its end, without the rounded name.
  const steps = page.locator('[data-coordinator-turn=running] [data-working-steps]');
  await expect(steps).toContainText('alpacawork task new --title test');
  await expect(steps.locator('[data-work-seconds]')).toHaveText(/^\d+s$/);
  await page.locator('[data-coordinator-turn=running] [data-exchange-toggle]').click();
  await expect(page.locator('[data-exchange-outcome]')).toContainText('New task');
  await page.locator('[data-coordinator-turn=running] [data-exchange-toggle]').click();
  // Opening the conversation intentionally refreshes it; measure only subsequent stdout-only changes.
  const beforeReads = reads;
  const gate = (stage: string) => writeFileSync(join(runtime.root, `work-${stage}`), '');
  gate('end');
  gate('unknown');
  await expect.poll(async () => {
    const { RunStore } = await import('@alpacawork/runs');
    const store = new RunStore(runtime.root, { busyTimeoutMs: 1000 }, true);
    try {
      const run = activeCoordinatorRuns(store.connection, first.conversation.id).filter(run => run.state === 'running').at(-1);
      const activity = run ? JSON.parse(readFileSync(join(store.folder(run.id), 'activity.json'), 'utf8')) : null;
      return activity?.doing ? { tool: activity.doing.toolName, command: activity.doing.command } : null;
    } finally { store.close(); }
  }).toEqual({ tool: 'Bash', command: null });
  // A command without the agent's words shows its own start, a `cd` and all, however it goes on.
  await expect(steps).toContainText('cd /missing && printf SKIPPED \\');
  // A press lists every step so far, read from the Run's output, and another folds them back to the one line.
  const listed = page.locator('[data-coordinator-turn=running] [data-run-steps=open] [data-run-step]');
  await steps.click();
  await expect(steps).toHaveAttribute('aria-expanded', 'true');
  await expect(steps).toContainText('2 steps so far');
  await expect(listed).toHaveCount(2);
  // Opened, it reads in full, the fallback on its next line too.
  await listed.nth(1).locator('button').click();
  await expect(listed.nth(1).locator('[data-run-step-input]')).toContainText('|| printf FALLBACK');
  await steps.click();
  await expect(listed).toHaveCount(0);
  const ended = await (await page.request.get(runtime.origin + '/api/coordinator')).json();
  expect(ended.revision).toBe(first.revision);
  expect(reads).toBe(beforeReads);
  gate('update');
  await expect(steps).toContainText('alpacawork task update --task T1 --title changed');
  expect(reads).toBe(beforeReads);
  await foldConversation(page);
  await expect(pill).toContainText('Task update');
  // A resumed/new subscription receives current work with the index; it needs no separate stream or polling.
  await page.reload();
  await expect(pill).toContainText('Task update');
  gate('finish');
  await expect(pill).toContainText('Finished checking the work display');
});

/** A long answer's turn at work, its last step under way, in the open conversation at PC width; `finish` ends it. */
async function longWork(page: import('@playwright/test').Page, runtime: { root: string; origin: string }) {
  await page.setViewportSize({ width: 1440, height: 900 });
  configureWorkAgent(runtime.root);
  await open(page, runtime);
  await writeCoordinator(page);
  await readyCoordinator(page, runtime);
  await page.keyboard.insertText('Answer at length');
  await page.locator('[data-ask-send]').click();
  await openCoordinator(page);
  const gate = (stage: string) => writeFileSync(join(runtime.root, `work-${stage}`), '');
  for (const stage of ['end', 'unknown', 'update']) gate(stage);
  const running = page.locator('[data-coordinator-turn=running]');
  await expect(running.locator('[data-working-steps]')).toContainText('alpacawork task update');
  return { running, area: page.locator('[data-coordinator-panel] [data-card-scroll]'), finish: () => gate('finish') };
}
/** The person's own move by `delta` over the conversation. */
async function wheel(page: import('@playwright/test').Page, area: import('@playwright/test').Locator, delta: number) {
  const box = (await area.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, delta);
}

test('a long answer is read from its start, and what is read stays where it was as what is below resizes', async ({ page, runtime }) => {
  test.setTimeout(120_000);
  const { area, finish } = await longWork(page, runtime);
  // Following the end: by the person's own move, as one who waits for the answer does.
  await wheel(page, area, 2000);
  await expect.poll(() => area.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(2);
  // The answer is read a moment after the Run's work has ended, as over a slower connection.
  await page.route(url => url.pathname === '/api/coordinator', async route => { await new Promise(done => setTimeout(done, 300)); await route.continue(); });
  finish();
  await expect(page.locator('[data-coordinator-turn=running]')).toHaveCount(0);
  await expect(area.locator('[data-ask-answer]')).toHaveCount(1);
  await settleMotion(page, page.locator('[data-coordinator-panel]'), true);
  // The answer came in longer than the conversation: what it answers and its start stay in sight, its end below.
  const place = await page.evaluate(() => {
    const area = document.querySelector<HTMLElement>('[data-coordinator-panel] [data-card-scroll]')!, box = area.getBoundingClientRect();
    const said = [...area.querySelectorAll('[data-sent-message]')].at(-1)!.getBoundingClientRect();
    const first = area.querySelector('[data-ask-answer] p')!.getBoundingClientRect();
    return { said: said.top >= box.top, start: first.bottom <= box.bottom, end: area.scrollHeight - area.clientHeight - area.scrollTop > 48 };
  });
  expect(place).toEqual({ said: true, start: true, end: true });
  // Read 150px above the end of what is below it, that shrinks by more and grows back (the browser holds the reading at
  // the shrunken end meanwhile): the same words are read where they were, not taken for the person's own move.
  const resize = (height: number) => page.evaluate(height => {
    const thread = document.querySelector('[data-coordinator-panel] [data-coordinator-turn]:last-child')!;
    let room = thread.querySelector<HTMLElement>('[data-test-room]');
    if (!room) { room = document.createElement('div'); room.setAttribute('data-test-room', ''); thread.appendChild(room); }
    room.style.height = `${height}px`;
  }, height);
  const settled = () => settleMotion(page, page.locator('[data-coordinator-panel]'), true);
  await resize(300); await settled();
  await wheel(page, area, 3000);
  await expect.poll(() => area.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(2);
  await wheel(page, area, -150); await settled();
  const read = () => page.evaluate(() => {
    const area = document.querySelector<HTMLElement>('[data-coordinator-panel] [data-card-scroll]')!;
    const top = area.getBoundingClientRect().top + 60;
    const line = [...area.querySelectorAll('[data-ask-answer] p')].find(p => p.getBoundingClientRect().bottom > top)!;
    return { words: line.textContent, at: Math.round(line.getBoundingClientRect().top) };
  });
  const before = await read();
  await resize(0); await settled();
  await resize(300); await settled();
  expect(await read(), 'read where it was').toEqual(before);
});

test('an opened log, a step opened in it and the focus there stay as they are when the answer comes', async ({ page, runtime }) => {
  test.setTimeout(120_000);
  const { running, finish } = await longWork(page, runtime);
  await running.locator('[data-working-steps]').click();
  const step = running.locator('[data-run-step] button').first();
  await step.focus();
  await page.keyboard.press('Enter');
  await expect(running.locator('[data-run-step-open] [data-run-step-input]')).toBeVisible();
  const turn = page.locator('[data-coordinator-message]').filter({ has: page.locator('[data-run-steps=open]') });
  finish();
  await expect(turn.locator('[data-ask-answer]')).toBeVisible();
  await expect(turn.locator('[data-answer-steps] > button[aria-expanded=true]')).toBeVisible();
  await expect(turn.locator('[data-run-step-open] [data-run-step-input]')).toBeVisible();
  expect(await turn.locator('[data-run-step] button').first().evaluate(button => button === document.activeElement), 'the focus stays').toBe(true);
  // The work has ended: nothing in it is left at work.
  await expect(turn.locator('[data-run-step=running]')).toHaveCount(0);
  await expect(turn.locator('[data-work-mark]')).toHaveCount(0);
});

test('a sent message goes to the end, under what was said; nothing moves under a held hand; a press goes back down', async ({ page, runtime }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  configureWorkAgent(runtime.root);
  const gate = (stage: string) => join(runtime.root, `work-${stage}`);
  for (const stage of ['end', 'unknown', 'update', 'finish']) writeFileSync(gate(stage), '');
  await open(page, runtime);
  await writeCoordinator(page);
  await readyCoordinator(page, runtime);
  await page.keyboard.insertText('Answer at length');
  await page.locator('[data-ask-send]').click();
  await openCoordinator(page);
  await expect(page.locator('[data-ask-answer]')).toHaveCount(1);
  const panel = page.locator('[data-coordinator-panel]'), area = panel.locator('[data-card-scroll]');
  const down = page.locator('[data-coordinator-to-latest]');
  const end = () => area.evaluate(element => Math.round(element.scrollHeight - element.clientHeight - element.scrollTop));
  // Read back, then sent: the conversation goes to its end, the sent words at its foot under the answer before them.
  await wheel(page, area, -400);
  await expect(down).toBeVisible();
  rmSync(gate('finish'));
  await readyCoordinator(page, runtime);
  await page.locator('[data-one-input]').click();
  await page.keyboard.insertText('Then briefly');
  await page.locator('[data-ask-send]').click();
  await expect(page.locator('[data-coordinator-turn=running] [data-working-steps]')).toBeVisible();
  await settleMotion(page, panel, true);
  expect(await end(), 'at the end').toBeLessThan(2);
  const foot = await area.evaluate(element => {
    const box = element.getBoundingClientRect(), said = [...element.querySelectorAll('[data-sent-message]')].at(-1)!.getBoundingClientRect();
    const answer = [...element.querySelectorAll('[data-ask-answer]')].at(-1)!.getBoundingClientRect();
    return { said: said.bottom <= box.bottom && said.top > box.top + box.height / 3, answerAbove: answer.bottom > box.top };
  });
  expect(foot, 'the sent words at the foot, the answer before them in sight').toEqual({ said: true, answerAbove: true });
  await expect(down).toBeHidden();
  // A hand held on the conversation: its answer comes in under it, and nothing moves until it is let go.
  const box = (await area.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  // Where the sent words are drawn on the screen: what the hand is over.
  const drawn = () => area.evaluate(element => Math.round([...element.querySelectorAll('[data-sent-message]')].at(-1)!.getBoundingClientRect().top));
  const held = await drawn();
  writeFileSync(gate('finish'), '');
  await expect(page.locator('[data-ask-answer]')).toHaveCount(2);
  await page.waitForTimeout(600);
  expect(await drawn(), 'unmoved while held').toBe(held);
  await page.mouse.up();
  await expect.poll(end, { message: 'let go, the end is followed' }).toBeLessThan(2);
  // Read back, the way down shows; pressed, the reading is at the end again and it goes.
  await wheel(page, area, -600);
  await expect(down).toBeVisible();
  await down.click();
  await expect.poll(end).toBeLessThan(2);
  await expect(down).toBeHidden();
  // A right press opens the context menu, and its release never comes: it is no hand left on the conversation.
  rmSync(gate('finish'));
  await readyCoordinator(page, runtime);
  await page.locator('[data-one-input]').click();
  await page.keyboard.insertText('Once more');
  await page.locator('[data-ask-send]').click();
  await expect(page.locator('[data-coordinator-turn=running] [data-working-steps]')).toBeVisible();
  await settleMotion(page, panel, true);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down({ button: 'right' });
  writeFileSync(gate('finish'), '');
  await expect(page.locator('[data-ask-answer]')).toHaveCount(3);
  await expect.poll(end, { message: 'followed after a right press' }).toBeLessThan(2);
});

test('steps folded over a waiting message until the conversation fits its pane bring it up once', async ({ page, runtime }) => {
  test.setTimeout(120_000);
  const { running, area } = await longWork(page, runtime), panel = page.locator('[data-coordinator-panel]');
  const { id } = (await (await page.request.get(`${runtime.origin}/api/coordinator`)).json()).conversation;
  await page.request.post(`${runtime.origin}/api/coordinator/messages`, { data: { conversationId: id, id: crypto.randomUUID(), text: 'And the next one', attachments: [] } });
  await expect(page.locator('[data-coordinator-message]')).toHaveCount(2);
  const over = () => area.evaluate(element => element.scrollHeight - element.clientHeight);
  // Opened, the steps take the conversation a little past its pane; folded, it fits.
  await running.locator('[data-working-steps]').click(); await settleMotion(page, panel, true);
  const past = () => page.evaluate(() => {
    const area = document.querySelector('[data-coordinator-panel] [data-card-scroll]')!;
    return area.querySelector('[data-coordinator-thread]')!.getBoundingClientRect().bottom + area.scrollTop - area.getBoundingClientRect().bottom;
  });
  await expect.poll(async () => {
    const { width, height } = page.viewportSize()!, by = Math.round(await past()) - 40;
    if (Math.abs(by) > 5) { await page.setViewportSize({ width, height: height + by }); await settleMotion(page, panel, true); }
    return Math.abs(await past() - 40);
  }).toBeLessThan(6);
  expect(await over()).toBeGreaterThan(0);
  await wheel(page, area, 3000);
  // The seconds go on, and the end in sight is followed again.
  await page.waitForTimeout(1500);
  const tops = await page.evaluate(() => new Promise<number[]>(resolve => {
    const waits = [...document.querySelectorAll('[data-coordinator-message]')].at(-1)!, frames: number[] = [], channel = new MessageChannel(), start = performance.now();
    const later = () => requestAnimationFrame(() => channel.port2.postMessage(0));
    channel.port1.onmessage = () => { frames.push(waits.getBoundingClientRect().top); if (performance.now() - start < 1200) later(); else resolve(frames); };
    document.querySelector<HTMLElement>('[data-coordinator-turn=running] [data-working-steps]')!.click(); later();
  }));
  expect(await over(), 'folded, it fits').toBeLessThan(1);
  const by = tops.slice(1).map((top, index) => top - tops[index]!);
  expect(tops[0]! - tops.at(-1)!, 'what waits came up').toBeGreaterThan(20);
  expect(Math.max(0, ...by), 'it never goes back down').toBeLessThan(1);
});
