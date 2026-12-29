import { createHash } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { test, expect, open, openCoordinator, settleMotion, unseenAnswer } from './fixtures.ts';
import { clearReadCheckpoint } from './read-fixture.ts';
import { configureCoordinator, foldConversation } from './coordinator-fixture.ts';
import type { Runtime } from './server.ts';

// Opening reads every completed reply; folds and positions are presentation only.
test.use({ isolated: true });
const LONG = ['This is a long answer.', ...Array.from({ length: 40 }, (_, at) => `- ${at + 1}: A long answer used to check position while earlier history opens.`), '', 'This is the end of the answer.'].join('\n');
type Turn = { id: string; status: string; answeredAt: string | null; seen: boolean };
const turnsOf = async (page: Page, runtime: Runtime) => (await (await page.request.get(`${runtime.origin}/api/coordinator`)).json()).conversation.turns as Turn[];
const answers = async (page: Page, runtime: Runtime) => (await turnsOf(page, runtime)).map(turn => turn.answeredAt).filter((at): at is string => !!at);
/** Read through what is drawn: from its top (an opening on the dot starts below what else is unread) to its end. */
const readToEnd = async (page: Page) => {
  const box = await scroller(page).boundingBox();
  if (!box) throw Error('Conversation scroller is not visible');
  await toTop(page);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let attempt = 0; attempt < 100; attempt++) {
    await page.mouse.wheel(0, 200);
    if (await scroller(page).evaluate(element => element.scrollHeight - element.scrollTop - element.clientHeight < 2)) return;
  }
  throw Error('Conversation did not reach its end');
};
const scroller = (page: Page) => page.locator('[data-coordinator-panel] [data-card-scroll], [data-coordinator-own-window] [data-card-scroll]').first();
const toTop = (page: Page) => scroller(page).evaluate(element => element.scrollTo({ top: 0 }));
const earlier = (page: Page) => page.locator('[data-earlier]');
const clickInSight = async (page: Page, button: Locator) => {
  await expect(button).toBeInViewport();
  const box = (await button.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
};
/** Sends through serve's API, as another device would; each answered before the next. `long`: which (from 1) answer at length. */
async function send(page: Page, runtime: Runtime, text: string) {
  const { id } = (await (await page.request.get(`${runtime.origin}/api/coordinator`)).json()).conversation;
  const response = await page.request.post(`${runtime.origin}/api/coordinator/messages`, { data: { conversationId: id, id: crypto.randomUUID(), text, attachments: [] } });
  expect(response.ok()).toBe(true);
}
/** Polled often: an answer comes in moments, and expect.poll's own back-off would wait up to a second past each one. */
const answered = (page: Page, runtime: Runtime, count: number) => expect.poll(async () => (await answers(page, runtime)).length, { timeout: 20_000, intervals: [50] }).toBe(count);
/** The latest reply drawn on the page, in its own row: only then can an input read it. */
const drawn = async (page: Page, runtime: Runtime) => {
  const id = (await turnsOf(page, runtime)).at(-1)!.id;
  await expect(page.locator(`[data-coordinator-message="${id}"] [data-ask-answer]`)).toBeVisible({ timeout: 20_000 });
};
async function seed(page: Page, runtime: Runtime, count: number, long: number[] = []) {
  configureCoordinator(runtime.root);
  const file = join(runtime.root, 'long-answer.md'); writeFileSync(file, LONG);
  await open(page, runtime, '?agent=1');
  for (let n = 1; n <= count; n++) {
    // A short answer is the fake's fixed words (markdown-answer), not its report of the run: that holds the workspace's
    // paths, as long as the temporary folder's, and could push an answer's end out of sight.
    await send(page, runtime, long.includes(n) ? `answer-from:${file}` : `markdown-answer number ${n}`);
    await answered(page, runtime, n);
  }
}
/** Server-owned read facts, as after another device has read the first n answers. */
async function readUpTo(page: Page, runtime: Runtime, n: number) {
  const response = await page.request.get(`${runtime.origin}/api/coordinator`);
  const conversation = (await response.json()).conversation;
  const seen = conversation.turns.filter((turn: Turn) => !!turn.answeredAt).slice(0, n).map((turn: Turn) => turn.id);
  if (seen.length) expect((await page.request.post(`${runtime.origin}/api/coordinator/read`, {
    data: { conversationId: conversation.id, seen },
  })).ok()).toBe(true);
  await open(page, runtime);
}
async function fold(page: Page) {
  await foldConversation(page);
  await expect(page.locator('[data-coordinator-panel]')).toHaveCount(0);
}

test('opening on an unread reply shows it under a long message, which opens and closes in place, over requests sent after it', async ({ page, runtime }) => {
  // What is at work goes on moving.
  const settle = () => settleMotion(page, undefined, true);
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(page, runtime, 1);
  await readUpTo(page, runtime, 1);
  await send(page, runtime, `answer-from:${join(runtime.root, 'long-answer.md')}\n\n${'A long request that fills the screen by itself. '.repeat(60)}`);
  await answered(page, runtime, 2);
  const replied = (await turnsOf(page, runtime)).at(-1)!.id;
  await send(page, runtime, `wait:${join(runtime.root, 'never')}`);
  await expect.poll(async () => (await turnsOf(page, runtime)).at(-1)!.status).toBe('running');
  await send(page, runtime, 'markdown-answer waits its turn');
  await openCoordinator(page); await settle();
  await expect(page.locator('[data-coordinator-waiting]')).toHaveCount(1);
  const row = page.locator(`[data-coordinator-message="${replied}"]`);
  await expect(row.locator('[data-ask-answer]')).toBeInViewport();
  const words = row.locator('[data-sent-message]'), top = (await words.boundingBox())!.y;
  const press = row.locator('[data-message-whole]');
  await press.click(); await settle();
  await expect(row.locator('[data-ask-answer]')).not.toBeInViewport();
  expect(Math.abs((await words.boundingBox())!.y - top)).toBeLessThan(2);
  await press.scrollIntoViewIfNeeded(); await settle();
  await press.click(); await settle();
  await expect(words).toBeInViewport({ ratio: 1 });
  await expect(row.locator('[data-ask-answer]')).toBeInViewport();
});

test('a reply that the opening read brings is gone on to, with what the press drew still there', async ({ page, runtime }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(page, runtime, 2, [2]);
  await readUpTo(page, runtime, 1);
  const pressed = page.locator(`[data-coordinator-message="${(await turnsOf(page, runtime)).at(-1)!.id}"]`);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/coordinator', async route => { await held; await route.continue(); });
  try {
    await openCoordinator(page); await settleMotion(page);
    await expect(pressed.locator('[data-sent-message]')).toBeInViewport();
    await pressed.evaluate(element => { (window as unknown as { pressed: Element }).pressed = element; });
    await send(page, runtime, `answer-from:${join(runtime.root, 'long-answer.md')}`);
    await answered(page, runtime, 3);
    release();
    const arrived = page.locator(`[data-coordinator-message="${(await turnsOf(page, runtime)).at(-1)!.id}"]`);
    await expect(arrived.locator('[data-sent-message]')).toBeInViewport({ ratio: 1 });
    await expect(arrived.getByText('This is a long answer.')).toBeInViewport();
    expect(await pressed.evaluate(element => element === (window as unknown as { pressed: Element }).pressed)).toBe(true);
  } finally { release(); }
});

// useThreadPosition has one owner for both widths; a phone's finger reading is in the 390px case below.
test('reading during a delayed opening refresh keeps its position', async ({ page, runtime }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seed(page, runtime, 3, [2, 3]);
  // A checkpoint from seeding can still show the last turn running; opening on that short row exposes the
  // previous answer's end and reads it before the delayed-opening scenario starts. Prepare from the finished data.
  await clearReadCheckpoint(page);
  await readUpTo(page, runtime, 1);
  await openCoordinator(page); await settleMotion(page);
  // The completed history is read without opening its fold.
  await expect(earlier(page)).toContainText('2 earlier messages');
  await expect.poll(async () => (await turnsOf(page, runtime)).every(turn => turn.seen)).toBe(true);
  await fold(page);
  let release!: () => void, requests = 0;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/coordinator', async route => { requests++; await held; await route.continue(); });
  try {
    await openCoordinator(page); await settleMotion(page);
    await expect.poll(() => requests).toBeGreaterThan(0);
    const box = (await scroller(page).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 240);
    await expect.poll(() => scroller(page).evaluate(element => element.scrollTop)).toBeGreaterThan(150);
    await page.waitForTimeout(300);
    const before = await scroller(page).evaluate(element => element.scrollTop);
    await page.waitForTimeout(2500);
    const response = page.waitForResponse(response => response.url().endsWith('/api/coordinator') && response.request().method() === 'GET');
    release();
    await (await response).finished(); await page.waitForTimeout(500);
    const after = await scroller(page).evaluate(element => element.scrollTop);
    await info.attach('delayed-opening-position', { body: JSON.stringify({ before, after }), contentType: 'application/json' });
    expect(Math.abs(after - before)).toBeLessThan(2);
    await expect(page.locator('[data-earlier]')).toHaveAttribute('data-earlier', 'folded');
  } finally { release(); }
});

test('a reply that comes while the conversation is open stays unread until the next input there (initial GET held)', async ({ page, runtime }) => {
  await seed(page, runtime, 1);
  let releaseFirstRead!: () => void;
  let firstReadStarted = false;
  const ready = new Promise<void>(resolve => { releaseFirstRead = resolve; });
  await page.route('**/api/coordinator', async route => {
    if (!new URL(route.request().frame().url()).searchParams.has('agent')) { firstReadStarted = true; await ready; }
    await route.continue();
  });
  try {
    await readUpTo(page, runtime, 1); await openCoordinator(page);
    await expect.poll(() => firstReadStarted).toBe(true);
  } finally { releaseFirstRead(); }
  await expect(page.locator('[data-coordinator-turn]')).toHaveCount(1);
  await settleMotion(page);
  let posted = 0; page.on('request', request => { if (new URL(request.url()).pathname === '/api/coordinator/read') posted++; });
  await send(page, runtime, 'markdown-answer arrives while nobody acts');
  // Sent by the API: nothing happens on the page while the reply arrives and is shown.
  await answered(page, runtime, 2); await drawn(page, runtime);
  await page.waitForTimeout(400);
  expect((await turnsOf(page, runtime)).at(-1)?.seen).toBe(false);
  expect(posted).toBe(0);
  await page.keyboard.press('Shift');
  await expect.poll(async () => (await turnsOf(page, runtime)).at(-1)?.seen).toBe(true);
  const count = posted;
  expect(count).toBeGreaterThan(0);
  await page.waitForTimeout(400);
  expect(posted).toBe(count); // Notification -> GET must not create a write cycle.
});

test('a separate conversation window reads through its own input and document', async ({ page, runtime }) => {
  await seed(page, runtime, 2, [2]); await readUpTo(page, runtime, 1); await openCoordinator(page);
  const opened = page.context().waitForEvent('page');
  await page.getByRole('button', { name: 'Open in a separate window' }).click();
  const own = await opened;
  await expect(own.locator('[data-coordinator-own-window]')).toBeVisible();
  await readToEnd(own);
  await expect.poll(async () => (await turnsOf(page, runtime)).every(turn => turn.seen)).toBe(true);
  await own.close();
  await expect(page.locator('[data-coordinator-panel]')).toBeVisible();
});

const endGap = (page: Page) => scroller(page).evaluate(element => element.scrollHeight - element.scrollTop - element.clientHeight);

test('the input growing under a reply read to its end keeps the end in sight', async ({ page, runtime }) => {
  await seed(page, runtime, 2, [2]);
  await openCoordinator(page); await settleMotion(page);
  // Read to the end by hand, as the reader does: the wheel is what the position takes as their own move.
  const box = (await scroller(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 20_000);
  await expect.poll(() => endGap(page)).toBeLessThan(2);
  const room = () => scroller(page).evaluate(element => element.clientHeight);
  const before = await room();
  await page.locator('[data-one-input]').click();
  for (let line = 0; line < 5; line++) await page.keyboard.press('Shift+Enter');
  await expect.poll(room).toBeLessThan(before - 40);
  await expect.poll(() => endGap(page)).toBeLessThan(2);
});

// A pane made taller than what is left under the words is held at its end by the browser, and drawn there with the pane:
// the words stand where they will from the first frame, rather than gliding there once the pane has grown.
test('maximizing the pane read short of the end puts its words in place at once', async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seed(page, runtime, 2, [2]);
  await openCoordinator(page); await settleMotion(page);
  const edge = page.locator('[data-inbox-chat-edge]');
  await edge.focus();
  for (let step = 0; step < 8; step++) await edge.press('ArrowDown');
  const box = (await scroller(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 20_000);
  await expect.poll(() => endGap(page)).toBeLessThan(2);
  await page.mouse.wheel(0, -100);
  await expect.poll(() => endGap(page)).toBeGreaterThan(90);
  await still(page);
  await scroller(page).evaluate(area => {
    const said = [...area.querySelectorAll('[data-coordinator-said]')].at(-1)!, frames: { room: number; top: number }[] = (window as any).frames = [];
    const read = () => { frames.push({ room: area.clientHeight, top: said.getBoundingClientRect().top }); requestAnimationFrame(read); };
    read();
  });
  const room = await scroller(page).evaluate(area => area.clientHeight);
  await page.locator('[data-coordinator-panel] [data-coordinator-maximize]').click();
  await expect.poll(() => scroller(page).evaluate(area => area.clientHeight)).toBeGreaterThan(room + 100);
  await still(page);
  const frames = await page.evaluate(() => (window as any).frames as { room: number; top: number }[]);
  const last = frames.at(-1)!, tall = frames.filter(frame => frame.room === last.room);
  expect(frames[0]!.top - last.top).toBeGreaterThan(50);
  expect(Math.max(...tall.map(frame => Math.abs(frame.top - last.top)))).toBeLessThan(2);
});

test('folding the latest exchange at the end starts from where it stands rather than swapping in one frame', async ({ page, runtime }) => {
  await seed(page, runtime, 2, [2]);
  await openCoordinator(page); await settleMotion(page);
  const box = (await scroller(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 20_000);
  await expect.poll(() => endGap(page)).toBeLessThan(2);
  await settleMotion(page);
  // Read on the first frame after the press: the row has its other form and still stands at the height it had.
  const latest = scroller(page).locator('[data-coordinator-turn]').last(), height = () => latest.evaluate(row => row.getBoundingClientRect().height);
  const open = await height();
  // The way down to the latest must not show itself while the row closes at the end.
  await scroller(page).evaluate(area => new MutationObserver(() => { if (area.hasAttribute('data-thread-away')) area.dataset.wentAway = ''; })
    .observe(area, { attributeFilter: ['data-thread-away'] }));
  const pressed = await latest.evaluate(row => new Promise<{ form: string | null; moved: number; height: number }>(done => {
    const top = row.getBoundingClientRect().top;
    row.querySelector<HTMLButtonElement>('[data-exchange-toggle]')!.click();
    requestAnimationFrame(() => done({ form: row.getAttribute('data-exchange'), moved: row.getBoundingClientRect().top - top, height: row.getBoundingClientRect().height }));
  }));
  expect(pressed.form).toBe('folded');
  expect(Math.abs(pressed.moved)).toBeLessThan(2);
  expect(Math.abs(pressed.height - open)).toBeLessThan(2);
  await expect.poll(height).toBeLessThan(open - 20);
  await expect.poll(() => endGap(page)).toBeLessThan(2);
  await settleMotion(page);
  await expect(scroller(page)).not.toHaveAttribute('data-went-away');
});

/** How far the last reply's first words, at work or answered, stand under the panel's head. */
const replyStart = (page: Page, reply: string) => scroller(page).evaluate((area, reply) => {
  const head = area.querySelector<HTMLElement>('[data-coordinator-panel-head]')?.offsetHeight ?? 0;
  return Math.round([...area.querySelectorAll(reply)].at(-1)!.getBoundingClientRect().top - area.getBoundingClientRect().top - head);
}, reply);
/** Words given to a message at work one at a time, and the answer that ends it (a long one, unless given). */
function sayFrom(page: Page, runtime: Runtime, name: string) {
  const folder = join(runtime.root, name); mkdirSync(folder);
  const put = (file: string, text: string) => { writeFileSync(join(folder, 'next'), text); renameSync(join(folder, 'next'), join(folder, file)); };
  return { message: `say:${folder}`, say: (n: number, text: string) => put(String(n), text), answer: async (rest = `\n\n${LONG}`) => {
    put('answer', `${name} answered.${rest}`); put('done', '');
    await expect(scroller(page).locator('[data-ask-answer]').last()).toContainText(`${name} answered.`);
    await still(page);
  } };
}

/** Nothing moves the reading any more; a message at work keeps its own mark turning. */
const still = (page: Page) => settleMotion(page, scroller(page), true);
/** The person's own move to the end, from where what comes is followed. */
const goToEnd = async (page: Page) => {
  const box = (await scroller(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 20_000);
  await expect.poll(() => endGap(page)).toBeLessThan(2);
};

/** Words at work that fill the panel, their start under its head, with the end still in sight. */
async function fillPanel(page: Page, work: ReturnType<typeof sayFrom>) {
  let lines = 0;
  await expect(async () => {
    work.say(++lines, Array.from({ length: lines }, (_, at) => `- ${at + 1}: read`).join('\n'));
    await expect(scroller(page).locator('[data-working-words] li')).toHaveCount(lines);
    await still(page);
    expect(await replyStart(page, '[data-working-words]')).toBe(8);
  }).toPass({ intervals: [0] });
  expect(await endGap(page)).toBeLessThan(48);
}

test('a long answer is read from its start as the line of its work over it leaves', async ({ page, runtime }) => {
  await seed(page, runtime, 2, [2]);
  await openCoordinator(page); await settleMotion(page);
  const work = sayFrom(page, runtime, 'filling-words');
  await send(page, runtime, work.message);
  await expect(scroller(page).locator('[data-coordinator-turn=running]')).toHaveCount(1);
  await goToEnd(page);
  await fillPanel(page, work);
  await work.answer();
  await expect.poll(() => replyStart(page, '[data-ask-answer]')).toBe(8);
});

// What waits under it may reach over the whole panel, so that at the end the message at work is out of sight above.
for (const [waiting, messages, lines] of [['another message', 1, 0], ['three messages', 3, 0], ['a message longer than the panel', 1, 60]] as const)
  test(`a long answer is read from its start with ${waiting} waiting under it`, async ({ page, runtime }) => {
    await seed(page, runtime, 2, [2]);
    await openCoordinator(page); await settleMotion(page);
    const first = sayFrom(page, runtime, 'first'), under = Array.from({ length: messages }, (_, at) => sayFrom(page, runtime, `under-${at}`));
    await send(page, runtime, first.message);
    await expect(scroller(page).locator('[data-coordinator-turn=running]')).toHaveCount(1);
    for (const [at, each] of under.entries()) {
      await send(page, runtime, [each.message, ...Array.from({ length: lines }, (_, line) => `Line ${line + 1}`)].join('\n'));
      await expect(scroller(page).locator('[data-coordinator-waiting]')).toHaveCount(at + 1);
    }
    await goToEnd(page);
    await first.answer();
    await expect.poll(() => replyStart(page, '[data-ask-answer]')).toBe(8);
    for (const each of under) await each.answer();
  });

test('a short answer after long working words is shown to its end', async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1684, height: 900 });
  await seed(page, runtime, 2, [2]);
  await openCoordinator(page); await settleMotion(page);
  const work = sayFrom(page, runtime, 'long-words');
  await send(page, runtime, work.message);
  await expect(scroller(page).locator('[data-coordinator-turn=running]')).toHaveCount(1);
  await goToEnd(page);
  await fillPanel(page, work);
  await work.answer('');
  expect(await endGap(page)).toBeLessThan(2);
});

test('working words read on to their end stay where they are read as they become the answer', async ({ page, runtime }) => {
  await seed(page, runtime, 2, [2]);
  await openCoordinator(page); await settleMotion(page);
  const work = sayFrom(page, runtime, 'read-on');
  await send(page, runtime, work.message);
  work.say(1, `read-on answered.\n\n${LONG}`);
  await expect(scroller(page).locator('[data-working-words]')).toHaveCount(1);
  await still(page);
  await goToEnd(page);
  await still(page);
  const before = await replyStart(page, '[data-working-words]');
  expect(before).toBeLessThan(-40);
  await work.answer();
  expect(await replyStart(page, '[data-ask-answer]')).toBe(before);
});

test('another answer than the working words read on to their end is read from its start', async ({ page, runtime }) => {
  await seed(page, runtime, 2, [2]);
  await openCoordinator(page); await settleMotion(page);
  const work = sayFrom(page, runtime, 'other-words');
  await send(page, runtime, work.message);
  work.say(1, LONG);
  await expect(scroller(page).locator('[data-working-words]')).toHaveCount(1);
  await still(page);
  await goToEnd(page);
  // Past their start, however much of them the pane shows.
  expect(await replyStart(page, '[data-working-words]')).toBeLessThan(0);
  await work.answer();
  await expect.poll(() => replyStart(page, '[data-ask-answer]')).toBe(8);
});

test('a long answer is read from its start after the input grew under the working words', async ({ page, runtime }) => {
  await seed(page, runtime, 2, [2]);
  await openCoordinator(page); await settleMotion(page);
  const work = sayFrom(page, runtime, 'grown-input');
  await send(page, runtime, work.message);
  await expect(scroller(page).locator('[data-coordinator-turn=running]')).toHaveCount(1);
  await goToEnd(page);
  await fillPanel(page, work);
  // The next message being written makes the panel lower, which takes the start of the words out of sight.
  await page.locator('[data-one-input]').fill(Array.from({ length: 8 }, (_, at) => `Line ${at + 1}`).join('\n'));
  await expect.poll(() => replyStart(page, '[data-working-words]')).toBeLessThan(0);
  await still(page);
  await work.answer();
  await expect.poll(() => replyStart(page, '[data-ask-answer]')).toBe(8);
});

test('an answer that comes over working words moves the thread one way only', async ({ page, runtime }) => {
  await seed(page, runtime, 2, [2]);
  await openCoordinator(page); await settleMotion(page);
  const work = sayFrom(page, runtime, 'one-way');
  await send(page, runtime, work.message);
  await expect(scroller(page).locator('[data-coordinator-turn=running]')).toHaveCount(1);
  await goToEnd(page);
  work.say(1, '- 1: read');
  await expect(scroller(page).locator('[data-working-words] li')).toHaveCount(1);
  await still(page);
  // On a slow computer each frame covers more of the way, and one drawn from a wrong place shows.
  await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await scroller(page).evaluate(area => {
    const said = [...area.querySelectorAll('[data-coordinator-said]')].at(-1)!, tops: number[] = (window as any).tops = [];
    const read = () => { tops.push(said.getBoundingClientRect().top); requestAnimationFrame(read); };
    read();
  });
  await work.answer();
  await expect.poll(() => replyStart(page, '[data-ask-answer]')).toBe(8);
  const tops = await page.evaluate(() => (window as any).tops as number[]);
  expect(tops[0]! - tops.at(-1)!).toBeGreaterThan(40);
  let least = Infinity, back = 0;
  for (const top of tops) { least = Math.min(least, top); back = Math.max(back, top - least); }
  expect(back).toBeLessThan(2);
});

test('working words that shrink at the end let the words above down from where they stood', async ({ page, runtime }) => {
  // A Task the message has already reached, so a slip stands under the words and makes its own way as they change.
  await page.route('**/api/coordinator', async route => {
    const reply = await route.fetch(), body = await reply.json();
    const running = body.conversation.turns.find((turn: Turn) => turn.status === 'running');
    if (!running) return route.fulfill({ response: reply, json: body });
    running.written = [{ task: 'T112', record: 'synthetic', kind: 'request_accepted', toState: null, words: 'Told to it.' }];
    await route.fulfill({ response: reply, json: { ...body, revision: createHash('sha256').update(JSON.stringify(body.conversation)).digest('hex') } });
  });
  await seed(page, runtime, 2, [2]);
  await openCoordinator(page); await settleMotion(page);
  const folder = join(runtime.root, 'working-words'); mkdirSync(folder);
  const say = (n: number, text: string) => { writeFileSync(join(folder, 'next'), text); renameSync(join(folder, 'next'), join(folder, String(n))); };
  await send(page, runtime, `say:${folder}`);
  say(1, 'Reading the files one by one and checking how the screen moves. '.repeat(8));
  const words = scroller(page).locator('[data-working-words]');
  await expect(words).toContainText('one by one');
  const slips = scroller(page).locator('[data-coordinator-turn]').last().locator('[data-coordinator-handoff]');
  await expect(slips).toBeVisible();
  const box = (await scroller(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 20_000);
  await expect.poll(() => endGap(page)).toBeLessThan(2);
  // The work under way keeps its own mark turning; only what moves the reading and the slip has to be over.
  await expect.poll(() => page.evaluate(() => document.getAnimations().filter(each => each.id === 'reading-glide' || each.id === 'words-room').length)).toBe(0);
  // Read as the shorter words are first drawn: after the app's own observers, before the frame is painted.
  await scroller(page).evaluate(area => {
    const thread = area.querySelector('[data-coordinator-thread]')!;
    const turn = [...thread.querySelectorAll('[data-coordinator-turn]')].at(-1)!;
    const said = turn.querySelector('[data-coordinator-said]')!, words = () => turn.querySelector<HTMLElement>('[data-working-words]')!;
    const before = { top: said.getBoundingClientRect().top, height: words().offsetHeight };
    const watch = new MutationObserver(() => {
      if (!words().textContent?.includes('Done reading.')) return;
      watch.disconnect();
      (window as any).shrunk = { moved: said.getBoundingClientRect().top - before.top, by: before.height - words().offsetHeight };
    });
    watch.observe(thread, { childList: true, subtree: true, characterData: true });
  });
  say(2, 'Done reading.');
  const shrunk = await (await page.waitForFunction(() => (window as any).shrunk as { moved: number; by: number })).jsonValue();
  expect(shrunk.by).toBeGreaterThan(20);
  expect(Math.abs(shrunk.moved)).toBeLessThan(2);
  await expect.poll(() => endGap(page)).toBeLessThan(2);
  const textStyle = (paragraph: Locator) => paragraph.evaluate(element => {
    const { fontSize, lineHeight } = getComputedStyle(element);
    return { fontSize, lineHeight };
  });
  const toggle = slips.locator('button[aria-expanded]');
  const closedWidth = await toggle.evaluate(button => button.clientWidth);
  const rightEdge = (item: Locator) => item.evaluate(element => element.getBoundingClientRect().right);
  expect(await rightEdge(slips.locator('[data-handoff-open-task]'))).toBeLessThan(await rightEdge(slips));
  await toggle.click();
  expect(await textStyle(slips.locator('p'))).toEqual(await textStyle(words.locator('p')));
  expect(await toggle.evaluate(button => button.clientWidth)).toBe(closedWidth);
  writeFileSync(join(folder, 'done'), '');
  // A read still on its way through the route when the server stops would fail the test as it ends.
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test.describe('explicit sends and incoming answers share the reading position', () => {
  test.use({ fixedTime: false, writeGraceMs: 5000 });
  // The phone's sheet alone takes its room through React (CoordinatorCard's setFootSize); the position's owner has no width.
  test('own send moves immediately, incoming answers respect reading, closed stays closed (390px)', async ({ page, runtime }, info) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 390, height: 900 });
    await seed(page, runtime, 3, [2, 3]);
    await readUpTo(page, runtime, 3);
    await openCoordinator(page); await settleMotion(page);
    const box = (await scroller(page).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 200);
    await expect.poll(() => scroller(page).evaluate(element => element.scrollTop)).toBeGreaterThan(150);
    const input = page.locator('[data-one-input]');
    await input.fill('markdown-answer OWN-LATEST');
    await page.locator('[data-coordinator-card] [data-ask-send]').click();
    // Before the five-second transport grace expires, the user's send already chooses the latest row.
    await expect.poll(() => endGap(page), { timeout: 2000 }).toBeLessThan(2);
    await expect(scroller(page).locator('[data-coordinator-local]')).toContainText('OWN-LATEST');
    const latestBeforeAnswer = await scroller(page).evaluate(element => element.scrollTop);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -240);
    await expect.poll(() => endGap(page)).toBeGreaterThan(150);
    await page.waitForTimeout(200);
    const reading = await scroller(page).evaluate(element => element.scrollTop);
    await answered(page, runtime, 4);
    // Drawn here: an answer that moved the reading would have done it by now.
    await expect(scroller(page).locator('[data-coordinator-turn]').filter({ hasText: 'OWN-LATEST' }).locator('[data-ask-answer]')).toHaveCount(1);
    await page.waitForTimeout(300);
    expect(Math.abs(await scroller(page).evaluate(element => element.scrollTop) - reading)).toBeLessThan(2);
    // Latest readers follow the reply in place of its running placeholder: a short one is in sight whole, under what
    // it answers.
    await scroller(page).evaluate(element => { element.scrollTop = element.scrollHeight; });
    const gate = join(runtime.root, 'position-answer-now');
    await send(page, runtime, `wait:${gate}`);
    await expect(scroller(page).locator('[data-coordinator-turn=running]')).toHaveCount(1);
    await expect.poll(() => endGap(page)).toBeLessThan(2);
    writeFileSync(gate, '');
    await answered(page, runtime, 5);
    const latest = scroller(page).locator('[data-coordinator-turn]').last();
    await expect(latest.locator('[data-sent-message]')).toBeInViewport();
    await expect(latest.locator('[data-ask-answer]')).toBeInViewport();
    await info.attach('send-and-reading-position', { body: JSON.stringify({ latestBeforeAnswer, reading }), contentType: 'application/json' });
    await fold(page);
    const closedAt = await page.evaluate(() => scrollY);
    await input.fill('markdown-answer CLOSED-SEND');
    await page.locator('[data-coordinator-card] [data-ask-send]').click();
    // This checks serve's answer count, independently of the browser/Playwright transport being
    // used to draw the conversation. The original trace spent 15s receiving one stale APIRequest
    // response. Keep the same 20s/50ms bound, including send grace, and read the real HTTP owner.
    const deadline = performance.now() + 20_000;
    await expect.poll(async () => {
      const response = await fetch(`${runtime.origin}/api/coordinator`, {
        signal: AbortSignal.timeout(Math.max(1, Math.ceil(deadline - performance.now()))),
      });
      expect(response.ok).toBe(true);
      const { conversation } = await response.json();
      expect(performance.now()).toBeLessThanOrEqual(deadline);
      return conversation.turns.filter((turn: Turn) => !!turn.answeredAt).length;
    }, { timeout: 20_000, intervals: [50] }).toBe(6);
    // Told here (its notice says the answer): an answer that opened the conversation would have by now.
    await expect(unseenAnswer(page)).toBeVisible();
    await page.waitForTimeout(300);
    await expect(page.locator('[data-coordinator-panel]')).toHaveCount(0);
    expect(await page.evaluate(() => scrollY)).toBe(closedAt);
  });
});

// Closed/input-only leaves replies unread; opening reads all while preserving the history fold.
test.describe('send, answer, close and open again', () => {
  test.use({ fixedTime: false });
  test('opening reads folded history, input alone stays unread, and another device synchronizes', async ({ page, runtime }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 412, height: 915 });
    await seed(page, runtime, 2);
    await readUpTo(page, runtime, 2);
    await openCoordinator(page); await settleMotion(page);
    const input = page.locator('[data-one-input]');
    const sendHere = async (text: string) => { await input.fill(text); await page.locator('[data-coordinator-card] [data-ask-send]').click(); };
    await sendHere('markdown-answer IN-SIGHT');
    await answered(page, runtime, 3);
    // Shown, it is read by the next input on the page.
    await drawn(page, runtime);
    await page.keyboard.press('Shift');
    await expect.poll(async () => (await turnsOf(page, runtime)).at(-1)?.seen).toBe(true);
    // Two answers come while it is closed: the first folds, the latest stays shown.
    const gate = join(runtime.root, 'closed markdown-answer');
    await sendHere(`wait:${gate}`);
    await expect(page.locator('[data-coordinator-turn=running]')).toHaveCount(1);
    await fold(page);
    writeFileSync(gate, '');
    await answered(page, runtime, 4);
    await send(page, runtime, 'markdown-answer LATEST');
    await answered(page, runtime, 5);
    await expect(unseenAnswer(page)).toBeVisible();
    expect((await turnsOf(page, runtime)).slice(-2).map(turn => turn.seen)).toEqual([false, false]);
    await openCoordinator(page); await settleMotion(page);
    await expect.poll(async () => (await turnsOf(page, runtime)).every(turn => turn.seen)).toBe(true);
    await expect(earlier(page)).toContainText('4 earlier messages');
    await expect(page.locator('[data-coordinator-turn]')).toHaveCount(1);
    await expect(page.locator('[data-coordinator-turn]')).toContainText('LATEST');
    await toTop(page); await page.waitForTimeout(300);
    await clickInSight(page, earlier(page).locator('button')); await settleMotion(page);
    await expect(page.locator('[data-earlier]')).toHaveCount(0);
    await expect(page.locator('[data-coordinator-turn]')).toHaveCount(5);
    await fold(page);
    await input.fill('Draft only, do not send');
    await send(page, runtime, 'markdown-answer READ-ON-OTHER-DEVICE'); await answered(page, runtime, 6);
    await expect(unseenAnswer(page)).toBeVisible();
    expect((await turnsOf(page, runtime)).at(-1)?.seen).toBe(false);
    const otherContext = await page.context().browser()!.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
    try {
      const other = await otherContext.newPage();
      await open(other, runtime); await openCoordinator(other);
      await expect.poll(async () => (await turnsOf(page, runtime)).every(turn => turn.seen)).toBe(true);
      await expect(unseenAnswer(page)).toHaveCount(0);
      await expect(page.locator('[data-coordinator-panel]')).toHaveCount(0);
    } finally { await otherContext.close(); }
  });
});
