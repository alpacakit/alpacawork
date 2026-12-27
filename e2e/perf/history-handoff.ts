/**
 * An open History while work changes hands, measured every frame. Run after build:
 *
 *   node --import ./e2e/guard-loader.mjs e2e/perf/history-handoff.ts /abs/out [--widths 1440,390] [--gaps 0.4]
 *     [--scenes handoff] [--checks open,closed] [--reading] [--film] [--throttle 4] [--dark]
 *
 * `handoff`: the worker ends its Run, `gap` seconds later the server routes its return and queues the owner's
 * continuation, `gap` seconds later that Run starts (`0.4:0.1` gives the two waits apart). The work goes on all along,
 * so the card at work should stay the same element, unfaded and in place. `one-of-two`: one of two workers ends.
 * `review`, `question` and `failed`: the owner's continuation ends the work that way. `send`: from the review, the
 * person sends words, which wait `gap` seconds before their Run starts. `limit`: the worker ends when no further
 * automatic wake is allowed. `child-silent` and `child-fail`: the owner waits on a child task instead of a worker, whose
 * Run ends without a report or fails. `child-queued`: that child's Run waits in the queue, then starts.
 * `child-handoff`, `child-handoff-two` and `grandchild-handoff`: the same hand-over as `handoff`, in the child the owner
 * waits on (alone, or beside a second one) or in that child's child. `own-with-child`: the owner's worker hands over
 * while a child runs.
 *
 * `--reading` scrolls down into the earlier turns first, so the text being read should not move.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium, type Page } from '@playwright/test';
import { ControlStore } from '@alpacawork/db';
import { appendChecklistEvent } from '@alpacawork/backend/test-dist/control/checklist-events.js';
import { setScopedSettings } from '../../tests/helpers/scoped-settings.ts';
import { handOver, handoffWorkspace, serveScene, sleep, stagedScene } from './handoff-world.ts';

const { values: args, positionals } = parseArgs({ allowPositionals: true, options: {
  widths: { type: 'string', default: '1440,390' }, gaps: { type: 'string', default: '0.4' }, scenes: { type: 'string', default: 'handoff' },
  checks: { type: 'string', default: 'open' }, reading: { type: 'boolean', default: false }, film: { type: 'boolean', default: false },
  dpr: { type: 'string', default: '1' }, throttle: { type: 'string', default: '1' }, dark: { type: 'boolean', default: false },
} });
const output = resolve(positionals[0] ?? '/tmp/history-handoff');
mkdirSync(output, { recursive: true });

/** Writes checklist events of the measured Task. */
function writeChecks(root: string, taskId: string, write: (add: (item: number, event: { kind: string; detail: object }) => void) => void) {
  const control = new ControlStore(root);
  try {
    control.write(db => {
      const row = db.prepare('SELECT id FROM tasks WHERE external_id = ?').get(taskId) as { id: string };
      const at = new Date().toISOString();
      write((item, event) => appendChecklistEvent(db, String(row.id), { item, at, run: null, because: null, ...event } as never));
    });
  } finally { control.close(); }
}

const CHECKS = ['行が同じ場所に残る', '枠が薄くならない', '下の行が動かない'];
const verdict = (kind: 'ok' | 'ng', generation: number, note?: string) => ({ kind,
  detail: { version: 1, generation, receivedVersion: 1, receivedGeneration: generation, how: 'self', via: kind, ...note ? { note } : {} } });

/** Items of the live turn's checks, one of them still failing. */
const addChecks = (root: string, taskId: string) => writeChecks(root, taskId, add => CHECKS.forEach((text, at) => {
  add(at + 1, { kind: 'added', detail: { text, pass: '画面で確かめる', how: 'self', path: null, source: { kind: 'none' } } });
  if (at === 0) add(at + 1, verdict('ng', 0, 'まだ動く'));
}));

/** Every item passed, as a done report needs. */
const passChecks = (root: string, taskId: string) => writeChecks(root, taskId, add => CHECKS.forEach((_, at) => add(at + 1, verdict('ok', at === 0 ? 1 : 0))));

/**
 * The child that owns one scene: a Task with earlier turns in its History, whose owner asked a worker and ended its Run.
 */
async function world(scene: string): Promise<void> {
  const workspace = await handoffWorkspace(), { root, driver } = workspace;
  // Another Task's Run holds the one slot, so serve never launches a queued Run of the measured Task itself.
  await driver.task('設定画面の入力欄の並びを直す');
  const task = await driver.task('一覧の行がちらつく原因を調べて直す');
  const as = (runId: string) => ({ ...task, runId, run: { ...task.run!, runId } });
  const finish = (on: typeof task, title: string) => driver.report(on, { state: 'done', title,
    description: '変えた所と、確かめた結果をまとめました。\n\n- 一覧の行は同じ場所に残ります\n- 件数は変わりません\n- 幅 1440 と 390 で確かめました' });
  const turn = async (words: string) => {
    const runId = await driver.instruct(task, words);
    await driver.start(runId);
    return as(runId);
  };
  await finish(task, '最初の案を作りました');
  await driver.end(task.runId);
  await driver.accept(task, task.runId);
  for (let at = 1; at <= 5; at++) {
    const on = await turn(`${at} 回目の直しをお願いします`);
    await finish(on, `${at} 回目の直しを入れました`);
    await driver.end(on.runId);
    await driver.accept(task, on.runId);
  }
  const owner = await turn('まだ動くので、原因を調べて直してください');
  await driver.report(owner, { state: 'doing', title: '原因を調べています', description: '作業者に再現を頼みました', estimateMinutes: 90 });
  addChecks(root, task.id);
  const nested = scene.endsWith('-handoff') || scene === 'child-handoff-two';
  const delegated = scene.startsWith('child-') || nested;
  const child = delegated || scene === 'own-with-child' ? await driver.task('子のタスク', owner, scene !== 'child-queued') : null;
  if (scene === 'child-handoff-two') await driver.task('もう1つの子のタスク', owner);
  const worker = delegated ? '' : await driver.member(owner);
  const second = scene === 'one-of-two' ? await driver.member(owner) : null;
  // The Task whose work changes hands, below the measured one, and the worker it asked.
  let below = { task: '', worker: '' };
  if (nested) {
    const at = scene === 'grandchild-handoff' ? await driver.task('孫のタスク', child!) : child!;
    below = { task: at.id, worker: await driver.member(at) };
    await driver.end(at.runId);
    if (at !== child) await driver.end(child!.runId);
  }
  await driver.end(owner.runId);
  let next = '';
  // The scenes that begin with the owner back at work, or with the review it asked for.
  const prepare = async () => {
    if (['review', 'question', 'failed', 'send'].includes(scene)) next = await handOver(workspace, task.id, worker, '0');
    if (scene === 'review' || scene === 'send') passChecks(root, task.id);
    if (scene === 'send') {
      await finish(as(next), '直しました');
      await driver.end(next);
    }
    if (scene === 'limit') setScopedSettings(root, { 'limits.automatic_per_placement': 0 });
  };
  const act = async (name: string, gap: string) => {
    const [first] = gap.split(':').map(Number) as [number];
    if (name === 'handoff' || name === 'own-with-child') await handOver(workspace, task.id, worker, gap);
    else if (nested) await handOver(workspace, below.task, below.worker, gap);
    else if (name === 'one-of-two' && second) await driver.end(worker);
    else if (name === 'limit') await driver.end(worker);
    else if (name === 'review') {
      await finish(as(next), '直しました');
      await sleep(first * 1000);
      await driver.end(next);
    } else if (name === 'question') {
      await driver.report(as(next), { state: 'waiting', askTo: 'user', title: 'どちらにしますか', description: 'A か B' });
      await sleep(first * 1000);
      await driver.end(next);
    } else if (name === 'failed') await driver.end(next, '', true);
    else if (name === 'send') {
      const runId = await driver.instruct(task, 'こちらも見てください');
      await sleep(first * 1000);
      await driver.start(runId);
    } else if (name === 'child-silent' || name === 'child-fail') {
      // Only the end of the Run is written; the router does the rest on its own.
      driver.release(child!.runId);
      driver.store.write(tx => tx.finish({ ...tx.get(child!.runId)!, ...(name === 'child-fail' ? { state: 'failed', reason: 'exit' } as const
        : { state: 'succeeded', reason: null } as const), ended_at: new Date().toISOString() },
        name === 'child-fail' ? { state: 'missing', text: null } : { state: 'present', text: 'done' }));
    } else if (name === 'child-queued') await driver.start(child!.runId);
    else throw new Error(`Unknown scene ${name}`);
  };
  await serveScene(workspace, { id: task.id }, act, prepare);
}

/** A part as drawn: which element it is (numbered as each is first seen), its top and height, and how opaque. */
type Part = [element: number, top: number, height: number, opacity: number];
type Frame = { at: number; parts: Record<string, Part>; says: string };
async function record(page: Page, id: string) {
  await page.evaluate(task => {
    const frames: Frame[] = [];
    let on = true, seen = 0;
    const ids = new WeakMap<Element, number>();
    const feed = () => document.querySelector('[data-report-feed]')!;
    const area = feed().closest('[data-reader-content]')!;
    // Read for the first frame and kept: the live turn, the turns below it and the text being read.
    const liveTurn = feed().querySelector('[data-working-row]')?.closest('li[data-turn]')?.getAttribute('data-turn') ?? null;
    const turns = [...feed().querySelectorAll('li[data-turn]')].map(each => each.getAttribute('data-turn')!).filter(key => key !== liveTurn);
    const reading = [...feed().querySelectorAll('li[data-report-key], li[data-reply-of]')]
      .find(each => each.getBoundingClientRect().top >= area.getBoundingClientRect().top + 40);
    const opacity = (element: Element) => {
      let value = 1;
      for (let node: Element | null = element; node && node !== area; node = node.parentElement) value *= Number(getComputedStyle(node).opacity);
      return Math.round(value * 100) / 100;
    };
    const channel = new MessageChannel();
    const read = () => {
      const parts: Frame['parts'] = {};
      const put = (name: string, element: Element | null | undefined) => {
        if (!element) return;
        let id = ids.get(element);
        if (id === undefined) ids.set(element, id = ++seen);
        const box = element.getBoundingClientRect();
        parts[name] = [id, Math.round(box.top * 10) / 10, Math.round(box.height * 10) / 10, opacity(element)];
      };
      const now = feed();
      // The card at work, or the plain work row drawn in its place.
      const card = now.querySelector('[data-working-row]') ?? now.querySelector('[data-work-row]');
      put('card', card);
      card?.querySelectorAll('[data-working-person]').forEach((line, at) => put(at ? `person ${at + 1}` : 'person', line));
      card?.querySelectorAll('[data-child-work]').forEach((line, at) => put(at ? `child ${at + 1}` : 'child', line));
      // The measured Task's own row under In progress in the list.
      put('list row', document.querySelector(`[data-inbox-doing-body] [data-row="${task}"]`));
      put('checks', now.querySelector('[data-working-turn-checks]'));
      put('details', card?.querySelector('[data-turn-everyone]'));
      // A turn's first row, not the turn's box: a move glides the rows, and the box stands at its new place at once.
      turns.slice(0, 2).forEach((key, at) => {
        const turn = now.querySelector(`li[data-turn="${key}"]`);
        put(`below ${at + 1}`, turn?.querySelector('[data-motion-key]') ?? turn);
      });
      if (reading?.isConnected) put('reading', reading);
      const says = card ? (card as HTMLElement).innerText.replace(/\s+/g, ' ').slice(0, 90) : '';
      frames.push({ at: performance.now(), parts, says: `${card?.hasAttribute('data-working-row') ? '[card]' : card ? '[row]' : '[none]'} ${says}` });
    };
    channel.port1.onmessage = read;
    const tick = () => { if (!on) return; channel.port2.postMessage(0); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    (window as unknown as { handoff: unknown }).handoff = { frames, stop: () => { on = false; } };
  }, id);
  return () => page.evaluate(() => {
    const each = (window as unknown as { handoff: { frames: Frame[]; stop(): void } }).handoff;
    each.stop();
    return each.frames;
  });
}

/** What each part did over the frames: elements it was, frames without it, faintest drawing, travel and turns back. */
function judge(frames: Frame[]) {
  const names = ['card', 'person', 'person 2', 'child', 'child 2', 'checks', 'details', 'below 1', 'below 2', 'reading', 'list row'];
  const parts = Object.fromEntries(names.flatMap(name => {
    const seen = frames.flatMap(frame => frame.parts[name] ? [frame.parts[name]] : []);
    if (!seen.length) return [];
    let turns = 0, direction = 0;
    for (let i = 1; i < seen.length; i++) {
      const delta = seen[i]![1] - seen[i - 1]![1];
      if (Math.abs(delta) <= 1) continue;
      if (direction && Math.sign(delta) !== direction) turns++;
      direction = Math.sign(delta);
    }
    const heights = seen.map(part => Math.round(part[2])).filter((height, at, all) => at === 0 || Math.abs(height - all[at - 1]!) > 1);
    return [[name, {
      elements: new Set(seen.map(part => part[0])).size, absent: frames.length - seen.length,
      opacity: Math.min(...seen.map(part => part[3])), away: Math.round(Math.max(...seen.map(part => Math.abs(part[1] - seen[0]![1])))),
      moved: Math.round(seen.at(-1)![1] - seen[0]![1]), turns,
      heights: heights.length > 8 ? [...heights.slice(0, 4), '…', ...heights.slice(-3)] : heights,
    }]];
  }));
  const says = frames.map(frame => [Math.round(frame.at - frames[0]!.at), frame.says] as const)
    // The clock in a line is not a change of what it says.
    .filter(([, line], at, all) => at === 0 || line.replace(/\d+/g, '0') !== all[at - 1]![1].replace(/\d+/g, '0'));
  return { frames: frames.length, parts, says };
}

if (process.env.ALPACAWORK_HANDOFF_SCENE) await world(process.env.ALPACAWORK_HANDOFF_SCENE);
else await measure();

async function measure() {
// A screencast frame has the browser's own pixels, not those of a page's emulated scale.
const browser = await chromium.launch({ channel: 'chromium',
  args: args.film && args.dpr !== '1' ? [`--force-device-scale-factor=${args.dpr}`] : [] });
const expiry = setTimeout(() => { console.error('history-handoff expired'); process.exit(3); }, 15 * 60_000);
const results: Record<string, unknown>[] = [];
try {
  for (const width of args.widths.split(',').map(Number)) for (const checks of args.checks.split(','))
    for (const gap of args.gaps.split(',')) for (const name of args.scenes.split(',')) {
      const made = await stagedScene<{ id: string }>(fileURLToPath(import.meta.url), { ALPACAWORK_HANDOFF_SCENE: name });
      const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width < 700, isMobile: width < 700,
        deviceScaleFactor: Number(args.dpr), colorScheme: args.dark ? 'dark' : 'light', locale: 'ja-JP', timezoneId: 'Asia/Tokyo', serviceWorkers: 'block' });
      try {
        const page = await context.newPage();
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(String(error)));
        page.on('console', message => { if ((message.type() === 'error' || message.type() === 'warning') && !message.text().startsWith('Service Worker registration blocked')) errors.push(message.text()); });
        await page.goto(`${made.origin}/?agent=1&task=${made.id}`);
        await page.locator('[data-report-feed][data-history-ready=true] li[data-turn]').first().waitFor();
        await page.waitForTimeout(2500);
        const toggle = page.locator('[data-working-turn-checks] button[aria-expanded]').first();
        if (await toggle.count() && (await toggle.getAttribute('aria-expanded') === 'true') !== (checks === 'open')) await toggle.click();
        // The pointer left on the pressed head would raise a tooltip over what is filmed.
        await page.mouse.move(0, 0);
        if (args.reading) await page.locator('[data-reader-content]:has([data-report-feed])').evaluate(area => { area.scrollTop = 420; });
        await page.waitForTimeout(800);
        const id = `${width}-checks-${checks}-gap${gap}-${name}${args.reading ? '-reading' : ''}${args.throttle === '1' ? '' : `-cpu${args.throttle}`}${args.dark ? '-dark' : ''}`;
        const shots: { at: number; data: string }[] = [];
        const cdp = await context.newCDPSession(page);
        // Where the card stood as the filming began, to cut a video down to it.
        const card = args.film ? await page.locator('[data-working-row]').boundingBox() : null;
        if (args.film) {
          cdp.on('Page.screencastFrame', shot => {
            shots.push({ at: shot.metadata.timestamp ?? 0, data: shot.data });
            void cdp.send('Page.screencastFrameAck', { sessionId: shot.sessionId }).catch(() => {});
          });
          await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, everyNthFrame: 1 });
          await page.waitForTimeout(200);
        }
        if (args.throttle !== '1') await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(args.throttle) });
        const stop = await record(page, made.id);
        await page.waitForTimeout(400);
        const began = Date.now() / 1000;
        await made.act(name, gap);
        await page.waitForTimeout(1500);
        const frames = await stop();
        if (args.throttle !== '1') await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
        if (args.film) {
          await cdp.send('Page.stopScreencast');
          const dir = join(output, 'film', id);
          mkdirSync(dir, { recursive: true });
          const box = await page.locator('[data-reader-content]:has([data-report-feed])').boundingBox();
          writeFileSync(join(dir, 'meta.json'), JSON.stringify({ box, card, began }));
          for (const shot of shots) writeFileSync(join(dir, `${String(Math.max(0, Math.round((shot.at - began) * 1000))).padStart(5, '0')}.jpg`),
            Buffer.from(shot.data, 'base64'));
        }
        const judged = judge(frames);
        results.push({ id, errors, ...judged });
        writeFileSync(join(output, `${id}.frames.json`), JSON.stringify(frames));
        console.log(id, JSON.stringify({ frames: judged.frames, errors: errors.length }));
        for (const [part, value] of Object.entries(judged.parts)) console.log(`  ${part}`, JSON.stringify(value));
        for (const [at, line] of judged.says) console.log(`  ${at}ms ${line}`);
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
