/**
 * Watching a Task at work: the detail of the perf workspace's longest History (history-flow-scene.ts) stays open while its
 * owner's and member's Runs write what they do as an agent would, a step starting or ending with its output counted,
 * every `--every` ms each. Nothing is pressed: what is measured is what the screen redraws on its own for `--span` ms.
 * `quiet` holds the same screen with no writes, as the floor. The same script runs against any built checkout
 * (`--release`), so before and after differ only there.
 *
 *   node --import ./e2e/guard-loader.mjs e2e/perf/live-watch.ts --release <built checkout> --out /abs/out.json
 *     [--width 1440] [--throttle 4] [--rounds 3] [--span 9000] [--every 700] [--counts] [--profile]
 *
 * `--counts` adds per-component renders (names need a `--mode profiling` build) and `--profile` the hottest functions:
 * they cost time, so read times from a run without them. MOTION_TRACE=1 keeps a trace per window.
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

const { values: args } = parseArgs({ options: {
  release: { type: 'string' }, out: { type: 'string' }, width: { type: 'string', default: '1440' }, throttle: { type: 'string', default: '4' },
  rounds: { type: 'string', default: '3' }, span: { type: 'string', default: '9000' }, every: { type: 'string', default: '700' },
  counts: { type: 'boolean' }, profile: { type: 'boolean' }, cache: { type: 'string' },
} });
if (!args.release || !args.out) throw new Error('--release and --out are required');
const release = resolve(args.release), output = resolve(args.out), span = Number(args.span), every = Number(args.every), width = Number(args.width);
mkdirSync(dirname(output), { recursive: true });
const original = createOriginal({ ...profiles.perf, seed: 'synthetic-v1' }, args.cache ?? join(process.env.HOME!, '.cache/alpacawork-fixtures'));
const results: unknown[] = [];
const expiry = setTimeout(() => { console.error('live-watch expired'); process.exit(3); }, 20 * 60_000);
const browser = await chromium.launch();
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'live-watch-'))), root = join(dir, 'root');
let held: ReturnType<typeof hold> | undefined, served: Awaited<ReturnType<typeof startPackagedServer>> | undefined;
try {
  copyWorkspace(original.root, root);
  const scene = seedHistoryFlow(root);
  const going = held = hold(root, [scene.owner, scene.member]);
  /** One step of a Run's work as its agent writes it: the step starts, or ends with its output counted this second. */
  const counted = new Map<string, [number, number][]>(), events = new Map<string, number>();
  const write = (run: string) => {
    const n = (events.get(run) ?? 0) + 1, now = new Date(), second = Math.floor(now.getTime() / 1000), started = n % 2 === 1;
    events.set(run, n);
    const buckets = (counted.get(run) ?? []).filter(([at]) => second - at < 60);
    if (!started) buckets.push([second, 40 + (n * 37) % 160]);
    counted.set(run, buckets);
    const step = Math.ceil(n / 2), at = now.toISOString();
    going.write(run, { at, kind: started ? 'tool_start' : 'tool_end', toolName: 'Bash', doing: started ? { at, toolName: 'Bash', command: null } : null,
      note: { at, text: `Step ${step} of the work` }, context: null, ...(buckets.length ? { output: { buckets, lastActivityAt: second } } : {}),
      steps: Array.from({ length: Math.min(step, 6) }, (_, i) => ({ id: `s${step - i}`, at, tool: 'Bash', kind: 'command' as const,
        text: `pnpm test step ${step - i}`, more: 0, about: null, state: i === 0 && started ? 'running' as const : 'done' as const, result: null })),
      stepEvents: n, stepsStarted: step });
  };
  write(scene.owner); write(scene.member);
  const app = served = await startPackagedServer(release, root);
  const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: true, isMobile: width < 700, locale: 'en-US', serviceWorkers: 'block' });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', e => console.error('pageerror', e.message));
  await installProbe(page);
  if (args.counts) await page.addInitScript(() => {
    const hook = (window as any).__REACT_DEVTOOLS_GLOBAL_HOOK__, commit = hook.onCommitFiberRoot;
    (window as any).watchRenders = {}; (window as any).watchOrigins = {}; (window as any).watchHooks = {}; (window as any).watchCost = {};
    const name = (value: any): string => typeof value === 'function' ? value.displayName || value.name : value?.displayName || name(value?.type || value?.render || (() => 'Anonymous'));
    const add = (bag: string, key: string) => { (window as any)[bag][key] = ((window as any)[bag][key] || 0) + 1; };
    // An origin is a component that rendered while the component above it did not: what its own state, store or
    // context woke, the start of each redraw.
    const walk = (fiber: any, above: boolean) => {
      let rendered = above;
      if ([0, 1, 11, 14, 15].includes(fiber.tag)) {
        rendered = !fiber.alternate || !!(fiber.flags & 1);
        if (rendered) {
          add('watchRenders', name(fiber.type));
          // Its props unchanged under a parent that rendered: woken by its own state, store or context all the same.
          if (fiber.alternate && (!above || fiber.memoizedProps === fiber.alternate.memoizedProps)) {
            add('watchOrigins', name(fiber.type));
            // A profiling build times each render with all it drew below (actualDuration): what this waking cost.
            if (!above && typeof fiber.actualDuration === 'number')
              (window as any).watchCost[name(fiber.type)] = ((window as any).watchCost[name(fiber.type)] || 0) + fiber.actualDuration;
            // Which of its hooks changed (by order), and what the new value looks like: the subscription that woke it.
            for (let hook = fiber.memoizedState, was = fiber.alternate.memoizedState, n = 0; hook && was; hook = hook.next, was = was.next, n++) {
              if (hook.memoizedState === was.memoizedState || fiber.tag === 1) continue;
              const value = hook.memoizedState, shape = value && typeof value === 'object' ? Object.keys(value).slice(0, 6).join(',') : typeof value;
              add('watchHooks', `${name(fiber.type)}#${n} ${shape}`);
            }
          }
        }
      }
      if (fiber.alternate && fiber.alternate.child === fiber.child) return;
      for (let child = fiber.child; child; child = child.sibling) walk(child, rendered);
    };
    hook.onCommitFiberRoot = (...params: any[]) => { commit(...params); walk(params[1].current, false); };
  });
  const measure = await measurer(page, context, { output, width, throttle: Number(args.throttle), profile: args.profile }, results);
  const reader = page.locator('aside[data-reader-mode]');
  await page.goto(new URL('?agent=1&task=T2', app.url).toString());
  await reader.locator('[data-report-feed][data-history-ready="true"]').waitFor({ timeout: 60000 });
  await page.waitForTimeout(2000);
  const run = async (name: string, writes: boolean) => {
    await page.evaluate(() => { (window as any).watchRenders = {}; (window as any).watchOrigins = {}; (window as any).watchHooks = {}; (window as any).watchCost = {}; });
    let timer: ReturnType<typeof setInterval> | undefined, half: ReturnType<typeof setTimeout> | undefined;
    const result = await measure(name, span, async () => {
      if (writes) timer = setInterval(() => { write(scene.owner); half = setTimeout(() => write(scene.member), every / 2); }, every);
    });
    clearInterval(timer); clearTimeout(half);
    if (args.counts) Object.assign(result, await page.evaluate(() => ({ renders: (window as any).watchRenders, origins: (window as any).watchOrigins, hooks: (window as any).watchHooks, cost: (window as any).watchCost })));
    writeFileSync(output, JSON.stringify({ version: 1, release, throttle: Number(args.throttle), span, every, results }, null, 2));
  };
  for (let round = 0; round < Number(args.rounds); round++) {
    await run(`quiet-${round}`, false);
    await run(`live-${round}`, true);
  }
  await page.screenshot({ path: `${output}.${width}.png` });
  await context.close();
} finally { await served?.close(); held?.release(); rmSync(dir, { recursive: true, force: true }); clearTimeout(expiry); await browser.close(); }
