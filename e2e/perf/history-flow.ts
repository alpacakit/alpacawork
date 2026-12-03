/**
 * History read as turns, on the perf workspace's longest History with turns given on top (history-flow-scene.ts): opening
 * and closing a report, an instruction and the work folded under a report, the work of the turn still going as its Run
 * writes, a record arriving while History is open (your comment), and wheeling down the long History. Each is measured
 * with the shared motion-probe.ts. The same script runs against any built checkout (`--release`), so before and after
 * differ only there.
 *
 *   node --import ./e2e/guard-loader.mjs e2e/perf/history-flow.ts --release <built checkout> --out /abs/out.json
 *     [--widths 1440,390] [--throttle 1] [--rounds 3] [--counts] [--layers] [--profile]
 *
 * `--layers` takes the composited layers once History is drawn, before the rounds. `--counts` adds per-component renders
 * (names need a `--mode profiling` build) and `--profile` the hottest functions of each window: they cost time, so read
 * times from a run without them. MOTION_TRACE=1 keeps a trace per window.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { copyWorkspace, createOriginal, profiles } from '../../scripts/dev-fixtures/fixture.ts';
import { installProbe, measurer } from './motion-probe.ts';
import { startPackagedServer } from './packaged-server.ts';
import { hold, seedHistoryFlow } from './history-flow-scene.ts';
import { commandHeaders } from '../../tests/helpers/command-fetch.ts';

const { values: args } = parseArgs({ options: {
  release: { type: 'string' }, out: { type: 'string' }, widths: { type: 'string', default: '1440,390' },
  throttle: { type: 'string', default: '1' }, rounds: { type: 'string', default: '3' },
  counts: { type: 'boolean' }, layers: { type: 'boolean' }, profile: { type: 'boolean' }, cache: { type: 'string' },
} });
if (!args.release || !args.out) throw new Error('--release and --out are required');
const release = resolve(args.release), output = resolve(args.out);
mkdirSync(dirname(output), { recursive: true });
const original = createOriginal({ ...profiles.perf, seed: 'synthetic-v1' }, args.cache ?? join(process.env.HOME!, '.cache/alpacawork-fixtures'));
const results: unknown[] = [], layers: unknown[] = [];
const save = () => writeFileSync(output, JSON.stringify({ version: 1, release, throttle: Number(args.throttle), results, layers }, null, 2));
const expiry = setTimeout(() => { console.error('history-flow expired'); process.exit(3); }, 40 * 60_000);
const browser = await chromium.launch();
try {
  for (const width of args.widths.split(',').map(Number)) {
    // A fresh copy per width: what arrives stays in it.
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'history-flow-'))), root = join(dir, 'root');
    // Whatever started before a failure is stopped and the copy removed.
    let held: ReturnType<typeof hold> | undefined, served: Awaited<ReturnType<typeof startPackagedServer>> | undefined;
    try {
      copyWorkspace(original.root, root);
      const scene = seedHistoryFlow(root);
      const going = held = hold(root, [scene.owner, scene.member]);
      going.output(scene.owner, 'Reading the notes');
      const app = served = await startPackagedServer(release, root);
      const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: true, isMobile: width < 700, locale: 'en-US', serviceWorkers: 'block' });
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      page.on('pageerror', e => console.error('pageerror', e.message));
      await installProbe(page);
      if (args.counts) await page.addInitScript(() => {
        const hook = (window as any).__REACT_DEVTOOLS_GLOBAL_HOOK__, commit = hook.onCommitFiberRoot;
        (window as any).flowRenders = {};
        const name = (value: any): string => typeof value === 'function' ? value.displayName || value.name : value?.displayName || name(value?.type || value?.render || (() => 'Anonymous'));
        const walk = (fiber: any) => {
          if ([0, 1, 11, 14, 15].includes(fiber.tag) && (!fiber.alternate || fiber.flags & 1)) {
            const key = name(fiber.type); (window as any).flowRenders[key] = ((window as any).flowRenders[key] || 0) + 1;
          }
          if (fiber.alternate && fiber.alternate.child === fiber.child) return;
          for (let child = fiber.child; child; child = child.sibling) walk(child);
        };
        hook.onCommitFiberRoot = (...params: any[]) => { commit(...params); walk(params[1].current); };
      });
      // CSS transitions are absent from Element.animate: what each one moved, as it starts.
      await page.addInitScript(() => {
        (window as any).flowCSS = [];
        const record = (event: Event) => {
          if (!(event.target instanceof Element)) return;
          (window as any).flowCSS.push({ type: event.type, target: event.target.getAttributeNames().filter(n => n.startsWith('data-')).join(',') || event.target.tagName.toLowerCase(),
            property: (event as TransitionEvent).propertyName ?? (event as AnimationEvent).animationName });
        };
        document.addEventListener('transitionrun', record, true);
        document.addEventListener('animationstart', record, true);
      });
      const measure = await measurer(page, context, { output, width, throttle: Number(args.throttle), profile: args.profile }, results);
      const run = async (name: string, work: () => Promise<unknown>, valid: () => Promise<boolean>, span = 750) => {
        await page.evaluate(() => { (window as any).flowCSS = []; (window as any).flowRenders = {}; });
        const result = await measure(name, span, work);
        Object.assign(result, { css: await page.evaluate(() => (window as any).flowCSS),
          ...(args.counts ? { renders: await page.evaluate(() => (window as any).flowRenders) } : {}), valid: await valid() });
        save();
      };
      const reader = page.locator('aside[data-reader-mode]'), area = reader.locator('[data-reader-content]');
      await page.goto(new URL('?agent=1&task=T2', app.url).toString());
      await reader.locator('[data-report-feed][data-history-ready="true"]').waitFor({ timeout: 60000 });
      await page.waitForTimeout(1500);
      if (args.layers) {
        const cdp = await context.newCDPSession(page);
        const drawn = new Promise<number>(done => cdp.once('LayerTree.layerTreeDidChange', event => done(event.layers?.length ?? 0)));
        await cdp.send('LayerTree.enable');
        layers.push({ width, layers: await drawn, elements: await page.evaluate(() => document.querySelectorAll('*').length),
          feed: await reader.locator('[data-report-feed]').evaluate(feed => feed.querySelectorAll('*').length) });
        await cdp.send('LayerTree.disable');
        save();
      }
      const row = (key: string) => reader.locator(`li[data-report-key="${key}"]`);
      const toggle = (key: string) => row(key).locator('button[aria-expanded]').first();
      const expanded = async (key: string) => await toggle(key).getAttribute('aria-expanded') === 'true';
      const press = (key: string) => toggle(key).evaluate((el: HTMLElement) => el.click());
      /** Brings a row to the middle of the Reader and lets it settle there. */
      const center = async (key: string) => {
        await toggle(key).evaluate(el => el.scrollIntoView({ block: 'center' }));
        await page.waitForTimeout(500);
      };
      const shut = async (key: string) => { if (await expanded(key)) { await press(key); await page.waitForTimeout(500); } };
      const report = 'log:T2:history-flow-report-19', instruction = 'request:history-flow-request-19';
      const workHead = reader.locator('[data-turn-work="history-flow-request-19"] [data-turn-work-head]');
      for (let round = 0; round < Number(args.rounds); round++) {
        await shut(report); await shut(instruction);
        await center(report);
        await run(`report-open-${round}`, () => press(report), () => expanded(report));
        await run(`report-close-${round}`, () => press(report), async () => !await expanded(report));
        await center(instruction);
        await run(`instruction-open-${round}`, () => press(instruction), () => expanded(instruction));
        await run(`instruction-close-${round}`, () => press(instruction), async () => !await expanded(instruction));
        // The work folded under the report: only where it hangs folded (before, it stood open under every report).
        await press(report); await page.waitForTimeout(600);
        if (await workHead.count()) {
          await workHead.evaluate(el => el.scrollIntoView({ block: 'center' })); await page.waitForTimeout(500);
          await run(`work-open-${round}`, () => workHead.evaluate((el: HTMLElement) => el.click()), async () => await workHead.getAttribute('aria-expanded') === 'true');
          await run(`work-close-${round}`, () => workHead.evaluate((el: HTMLElement) => el.click()), async () => await workHead.getAttribute('aria-expanded') === 'false');
        }
        await shut(report);
        // The turn still at work, at the top, as its Run writes what it is doing: four outputs 300ms apart.
        await area.evaluate(el => { el.scrollTop = 0; }); await page.waitForTimeout(600);
        await run(`live-${round}`, async () => {
          for (let n = 0; n < 4; n++) { going.output(scene.owner, `Round ${round}: step ${n + 1} of the work`); await page.waitForTimeout(300); }
        }, async () => (await reader.locator('[data-working-row]').count()) === 1);
        // What arrives is your comment, written through serve as the screen writes (serve sees no write it did not make).
        const arrived = `Arrived ${width}-${round}`, landed = () => reader.locator('li[data-report-key]').filter({ hasText: arrived });
        const { task: current } = await (await fetch(new URL('/api/task/view?task=T2', app.url))).json() as { task: { hash: string } };
        const comment = { task: 'T2', title: arrived, description: 'Three entries changed since the last result.\n\n- One\n- Two\n- Three', expectedTaskHash: current.hash };
        await run(`report-arrival-${round}`, async () => {
          const sent = await fetch(new URL('/api/commands/task/comment', app.url), { method: 'POST', body: JSON.stringify(comment),
            headers: Object.fromEntries(commandHeaders(comment, { 'content-type': 'application/json' })) });
          if (!sent.ok) throw new Error(`comment: ${sent.status} ${await sent.text()}`);
          await landed().waitFor();
        }, async () => await landed().count() === 1);
        // Wheeling the real scroller down the long History: twelve steps of 400px, 60ms apart.
        await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
        await area.evaluate(el => { el.scrollTop = 0; }); await page.waitForTimeout(600);
        const box = (await area.boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await run(`scroll-${round}`, async () => {
          for (let n = 0; n < 12; n++) { await page.mouse.wheel(0, 400); await page.waitForTimeout(60); }
        }, async () => await area.evaluate(el => el.scrollTop) > 2400);
      }
      await page.screenshot({ path: `${output}.${width}.png` });
      await context.close();
    } finally { await served?.close(); held?.release(); rmSync(dir, { recursive: true, force: true }); }
  }
} finally { clearTimeout(expiry); await browser.close(); save(); }
