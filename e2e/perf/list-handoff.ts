/**
 * The In progress list while work changes hands, measured every frame. Run after build:
 *
 *   node --import ./e2e/guard-loader.mjs e2e/perf/list-handoff.ts /abs/out [--widths 1440,390] [--gaps 0.4] [--rows 6]
 *     [--rest open|closed] [--scenes handoff,send,arrive,arrive-start,finish,child-silent,child-fail] [--film]
 *
 * `handoff`: the worker of the third row ends its Run, `gap` seconds later the server routes its return and queues the
 * owner's continuation, `gap` seconds later that Run starts (`0.4:0.1` gives the two waits apart). The task has work all along, so nothing in the list should
 * move. `send`, `arrive` and `finish` change the list for real: the person sends words to the fifth row, asks for a new
 * task, and the second row reports for review. `arrive-start` is `arrive` with the new row's text changing while the
 * rows are still moving: its Run waits in the queue and starts `gap` seconds later. `child-silent` and `child-fail`: the
 * third row waits on a child task alone, whose Run ends without a report or fails; only the end of the Run is written,
 * as a Run's manager writes it, and the server applies and routes it.
 *
 * Each scene lives in a child of this script, which owns the workspace and serve and holds the return router between a
 * Run's end and its continuation; this process only watches the screen, so the recording never waits for a write.
 * Each frame is read after it was drawn (a message posted from requestAnimationFrame).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium, type Page } from '@playwright/test';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { handOver, handoffWorkspace, serveScene, sleep, stagedScene } from './handoff-world.ts';

const { values: args, positionals } = parseArgs({ allowPositionals: true, options: {
  widths: { type: 'string', default: '1440,390' }, gaps: { type: 'string', default: '0.4' }, rows: { type: 'string', default: '6' },
  rest: { type: 'string', default: 'open' }, scenes: { type: 'string', default: 'handoff' }, film: { type: 'boolean', default: false },
  // Closer to a busy desktop: device pixels per CSS pixel, a CPU slowed this many times, the pointer on a row.
  dpr: { type: 'string', default: '1' }, throttle: { type: 'string', default: '1' }, hover: { type: 'string', default: '' },
} });
const output = resolve(positionals[0] ?? '/tmp/list-handoff');
mkdirSync(output, { recursive: true });

const TITLES = [
  '設定画面の入力欄の並びを直す', '通知の許可を頼む時機を見直す', '一覧の行がちらつく原因を調べて直す',
  '添付した画像の拡大表示を作る', '検索の結果に日付の区切りを入れる', '使い方の案内を短くする', 'ログの出し方をそろえる',
  '古い接続の後始末を足す',
];

async function scene(rows: number, delegated: boolean) {
  const workspace = await handoffWorkspace(), { project, root, driver } = workspace;
  const waiting = [];
  for (let at = 0; at < 4; at++) {
    const made = await driver.task(`確認を頼んだ依頼 ${at + 1}`);
    await driver.report(made, { state: 'waiting', askTo: 'user', title: 'どちらにしますか', description: 'A か B' });
    await driver.end(made.runId);
    waiting.push(made);
  }
  await new ControlTaskCommands(root, { kind: 'human' }).create({ parentId: project, userRequested: true,
    tasks: [{ title: 'まだ始めていない依頼' }] });
  // Made from the bottom row up: the latest one is listed first.
  const doing = [];
  let target!: Awaited<ReturnType<typeof driver.task>>, targetWorker = '', targetChild = '';
  for (let row = rows; row >= 1; row--) {
    const made = await driver.task(TITLES[row - 1]!);
    await driver.report(made, { state: 'doing', title: '作業を始めました', description: '進めています', estimateMinutes: 90 });
    if (row === 3) {
      target = made;
      if (delegated) targetChild = (await driver.task('子のタスク', made)).runId;
      else targetWorker = await driver.member(made);
      await driver.end(made.runId);
    }
    doing.unshift(made);
  }
  return { workspace, doing, target, targetWorker, targetChild };
}

/** The child that owns one scene: it performs the change the parent names. */
async function world(rows: number, delegated: boolean): Promise<void> {
  const { workspace, doing, target, targetWorker, targetChild } = await scene(rows, delegated), { driver } = workspace;
  const act = async (name: string, gap: string) => {
    const [first] = gap.split(':').map(Number) as [number];
    if (name === 'handoff') await handOver(workspace, target.id, targetWorker, gap);
    else if (name === 'send') {
      await driver.instruct(doing[Math.min(4, rows - 1)]!, 'こちらも見てください');
    } else if (name === 'arrive') {
      await driver.task('新しく頼んだ依頼');
    } else if (name === 'arrive-start') {
      const made = await driver.task('新しく頼んだ依頼', undefined, false);
      await sleep(first * 1000);
      await driver.start(made.runId);
    } else if (name === 'child-silent' || name === 'child-fail') {
      driver.release(targetChild);
      driver.store.write(tx => tx.finish({ ...tx.get(targetChild)!, ...(name === 'child-fail' ? { state: 'failed', reason: 'exit' } as const
        : { state: 'succeeded', reason: null } as const), ended_at: new Date().toISOString() },
        name === 'child-fail' ? { state: 'missing', text: null } : { state: 'present', text: 'done' }));
    } else if (name === 'finish') {
      const done = doing[1]!;
      await driver.report(done, { state: 'waiting', askTo: 'user', title: '直しました', description: '確かめてください' });
      await driver.end(done.runId);
    } else throw new Error(`Unknown scene ${name}`);
  };
  await serveScene(workspace, { ids: doing.map(made => made.id) }, act);
}

const staged = (rows: number, name: string) => stagedScene<{ ids: string[] }>(fileURLToPath(import.meta.url),
  { ALPACAWORK_HANDOFF_ROWS: String(rows), ALPACAWORK_HANDOFF_DELEGATED: name.startsWith('child-') ? '1' : '' });

type Frame = { at: number; count: string; items: Record<string, [number, number, string]> };
type Move = { at: number; on: string; keyframes: string };
/** Where each part of the list is drawn: [top, opacity, text]. */
async function record(page: Page) {
  await page.evaluate(() => {
    const frames: Frame[] = [];
    let on = true;
    // Every motion a script starts in the list, so one that nothing seen calls for shows itself.
    const moves: Move[] = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (this: Element, keyframes, options) {
      if (this.closest('[data-inbox-list]')) moves.push({ at: performance.now(),
        on: this.getAttribute('data-row') ?? this.getAttribute('data-motion-key') ?? this.tagName.toLowerCase(),
        keyframes: JSON.stringify(keyframes) });
      return animate.call(this, keyframes, options);
    };
    const channel = new MessageChannel();
    const read = () => {
      const items: Frame['items'] = {};
      const put = (name: string, element: Element | null, edge: 'top' | 'bottom' = 'top', text = '') => {
        if (!element) return;
        let key = name;
        for (let n = 2; key in items; n++) key = `${name}#${n}`;
        items[key] = [Math.round(element.getBoundingClientRect()[edge] * 10) / 10,
          Math.round(Number(getComputedStyle(element).opacity) * 100) / 100, text];
      };
      const list = document.querySelector('[data-inbox-list]')!;
      for (const row of list.querySelectorAll('[data-inbox-doing-body] [data-row]'))
        put(`row ${row.getAttribute('data-row')}`, row, 'top', (row as HTMLElement).innerText.replace(/\s+/g, ' '));
      const card = list.querySelector('[data-inbox-doing-card]');
      // While the card's edge glides, the edge is drawn by its moving corners, not by the card's box.
      const corners = card?.querySelector('[data-surface-edge] > div:last-child');
      put('card-bottom', corners ?? card ?? null, 'bottom');
      put('rest-toggle', list.querySelector('[data-inbox-doing-rest]'));
      put('mode-bar', list.querySelector('[data-inbox-mode-bar]'));
      [...list.querySelectorAll('[data-inbox-section=review] [data-row]')].slice(0, 3)
        .forEach((row, at) => put(`review ${at + 1}`, row));
      const count = (list.querySelector('[data-inbox-doing-head]') as HTMLElement | null)?.innerText.replace(/\s+/g, ' ') ?? '';
      frames.push({ at: performance.now(), count, items });
    };
    channel.port1.onmessage = read;
    const tick = () => { if (!on) return; channel.port2.postMessage(0); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    (window as unknown as { handoff: unknown }).handoff = { frames, moves,
      stop: () => { on = false; Element.prototype.animate = animate; } };
  });
  return () => page.evaluate(() => {
    const each = (window as unknown as { handoff: { frames: Frame[]; moves: Move[]; stop(): void } }).handoff;
    each.stop();
    return { frames: each.frames, moves: each.moves };
  });
}

/**
 * What a part did over the frames: how far it went from where it began, how far past the places it began and ended at,
 * how often it turned back, and the one-frame jumps (it left and was back in the next frame).
 */
function judge(frames: Frame[]) {
  const names = [...new Set(frames.flatMap(frame => Object.keys(frame.items)))];
  const parts = names.map(name => {
    const seen = frames.map(frame => frame.items[name]?.[0]);
    const ys = seen.filter((y): y is number => y !== undefined);
    let turns = 0, direction = 0, blips = 0, blip = 0, step = 0, faded = 1;
    for (let i = 1; i < ys.length; i++) {
      const delta = ys[i]! - ys[i - 1]!;
      step = Math.max(step, Math.abs(delta));
      if (Math.abs(delta) > 1) {
        if (direction && Math.sign(delta) !== direction) turns++;
        direction = Math.sign(delta);
      }
      if (i + 1 < ys.length && Math.abs(delta) > 2 && Math.abs(ys[i + 1]! - ys[i - 1]!) < 1) { blips++; blip = Math.max(blip, Math.abs(delta)); }
    }
    for (const frame of frames) faded = Math.min(faded, frame.items[name]?.[1] ?? 1);
    const low = Math.min(ys[0]!, ys.at(-1)!), high = Math.max(ys[0]!, ys.at(-1)!);
    return { name, from: ys[0]!, to: ys.at(-1)!, away: Math.max(...ys.map(y => Math.abs(y - ys[0]!))),
      over: Math.max(...ys.map(y => Math.max(low - y, y - high, 0))), turns, blips, blip, step,
      missing: seen.length - ys.length, faded };
  });
  const counts = frames.map(frame => frame.count.replace(/\D+/g, ' ').trim().split(' ')[0]!)
    .filter((count, at, all) => at === 0 || count !== all[at - 1]);
  const orders = frames.map(frame => Object.entries(frame.items).filter(([name]) => name.startsWith('row '))
    .sort((a, b) => a[1][0] - b[1][0]).map(([name]) => name.slice(4)));
  const settled = [orders[0]!, orders.at(-1)!].map(order => order.join(' '));
  return { frames: frames.length, counts, first: settled[0], last: settled[1],
    away: Math.max(...parts.map(part => part.away)), over: Math.max(...parts.map(part => part.over)), turns: parts.reduce((sum, part) => sum + part.turns, 0),
    blips: parts.reduce((sum, part) => sum + part.blips, 0), blip: Math.max(...parts.map(part => part.blip)),
    step: Math.max(...parts.map(part => part.step)), missing: parts.reduce((sum, part) => sum + part.missing, 0),
    parts };
}

if (process.env.ALPACAWORK_HANDOFF_ROWS) await world(Number(process.env.ALPACAWORK_HANDOFF_ROWS), !!process.env.ALPACAWORK_HANDOFF_DELEGATED);
else await measure();

async function measure() {
// A screencast frame has the browser's own pixels, not those of a page's emulated scale.
const browser = await chromium.launch({ channel: 'chromium',
  args: args.film && args.dpr !== '1' ? [`--force-device-scale-factor=${args.dpr}`] : [] });
const expiry = setTimeout(() => { console.error('list-handoff expired'); process.exit(3); }, 15 * 60_000);
const results: Record<string, unknown>[] = [];
try {
  for (const rows of args.rows.split(',').map(Number)) for (const width of args.widths.split(',').map(Number))
    for (const gap of args.gaps.split(',')) for (const name of args.scenes.split(',')) {
      const made = await staged(rows, name);
      const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width < 700, isMobile: width < 700,
        deviceScaleFactor: Number(args.dpr),
        locale: 'ja-JP', timezoneId: 'Asia/Tokyo', serviceWorkers: 'block' });
      try {
        const page = await context.newPage();
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(String(error)));
        page.on('console', message => { if ((message.type() === 'error' || message.type() === 'warning') && !message.text().startsWith('Service Worker registration blocked')) errors.push(message.text()); });
        await page.goto(made.origin + '/?agent=1');
        await page.locator('[data-inbox-doing-toggle]').click();
        await page.locator(`[data-inbox-doing-body] [data-row="${made.ids[0]}"]`).waitFor();
        if (args.rest === 'open' && rows > 5) await page.locator('[data-inbox-doing-rest]').click();
        await page.waitForTimeout(2500);
        const id = `${width}-${rows}rows-${args.rest}-gap${gap}-${name}`;
        const shots: { at: number; data: string }[] = [];
        const cdp = await context.newCDPSession(page);
        if (args.film) {
          cdp.on('Page.screencastFrame', shot => {
            shots.push({ at: shot.metadata.timestamp ?? 0, data: shot.data });
            void cdp.send('Page.screencastFrameAck', { sessionId: shot.sessionId }).catch(() => {});
          });
          // JPEG encodes fast enough to keep most frames.
          await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, everyNthFrame: 1 });
          await page.waitForTimeout(200);
        }
        // Where the card stood as the filming began, to cut a video down to it.
        const card = args.film ? await page.locator('[data-inbox-doing-card]').boundingBox() : null;
        if (args.hover) await page.locator('[data-inbox-doing-body] [data-row]').nth(Number(args.hover) - 1).hover();
        if (args.throttle !== '1') await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(args.throttle) });
        const stop = await record(page);
        await page.waitForTimeout(400);
        const began = Date.now() / 1000;
        await made.act(name, gap);
        await page.waitForTimeout(1500);
        const { frames, moves } = await stop();
        if (args.throttle !== '1') await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
        if (args.film) {
          await cdp.send('Page.stopScreencast');
          const dir = join(output, 'film', id);
          mkdirSync(dir, { recursive: true });
          const box = await page.locator('[data-inbox-task-list]').boundingBox();
          writeFileSync(join(dir, 'meta.json'), JSON.stringify({ box, card, began }));
          for (const shot of shots) writeFileSync(join(dir, `${String(Math.max(0, Math.round((shot.at - began) * 1000))).padStart(5, '0')}.jpg`),
            Buffer.from(shot.data, 'base64'));
        }
        const judged = judge(frames);
        results.push({ id, errors, ...judged });
        writeFileSync(join(output, `${id}.frames.json`), JSON.stringify(frames));
        writeFileSync(join(output, `${id}.moves.json`), JSON.stringify(moves.map(each => ({ ...each, at: Math.round(each.at - frames[0]!.at) }))));
        const { parts: _parts, first, last, ...summary } = judged;
        console.log(id, JSON.stringify({ ...summary, sameOrder: first === last, errors: errors.length }));
        await page.screenshot({ path: join(output, `${id}.png`), animations: 'disabled' });
      } finally {
        await context.close();
        await made.close();
      }
    }
} finally {
  writeFileSync(join(output, 'results.json'), JSON.stringify(results, null, 1));
  clearTimeout(expiry);
  await browser.close();
}
}
