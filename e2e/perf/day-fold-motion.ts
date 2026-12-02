/**
 * Opening and closing the home list's day folds (Your turn's Today, Yesterday and Earlier), on fixed data: 64 review rows,
 * 4 of today, 12 of yesterday and 48 over the 8 days before that. Each press is measured over a fixed window with the shared
 * list probe (rAF frame gaps, Long Animation Frames, CDP layout/style/script, React commits, what Element.animate drew).
 * `--counts` adds per-component renders (names need a `--mode profiling` build); keep it apart from timing runs.
 * Run after a build; serve and browser are stopped in finally, and the whole run expires after 18 minutes.
 *
 *   node --import ./e2e/guard-loader.mjs e2e/perf/day-fold-motion.ts /abs/out.json [--throttle 4] [--rounds 3] [--widths 1440,390] [--counts]
 */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { start } from '../server.ts';
import { seedTimelineScroll } from '../fixture/timeline-scroll.ts';
import { installProbe, measurer } from './list-motion-probe.ts';
import { setStrips } from './bar-entries.ts';

const { values: args, positionals } = parseArgs({ allowPositionals: true, options: {
  throttle: { type: 'string', default: '1' }, rounds: { type: 'string', default: '3' }, widths: { type: 'string', default: '1440,390' },
  trace: { type: 'boolean', default: false }, film: { type: 'boolean', default: false }, profile: { type: 'boolean', default: false },
  counts: { type: 'boolean', default: false },
} });
const output = resolve(positionals[0] ?? '/tmp/day-fold-motion.json'); mkdirSync(dirname(output), { recursive: true });

const HOUR = 3_600_000, DAY = 24 * HOUR;
/** The rows' reports, in UTC days (the browser reads them in UTC): 4 today, 12 yesterday, 6 a day on the 8 days before that. */
const now = Date.now(), midnight = Math.floor(now / DAY) * DAY;
const reportedAt = (n: number) => n < 4 ? midnight + (now - midnight) * (n + 1) / 5
  : n < 16 ? midnight - (n - 3) * 1.5 * HOUR
  : midnight - DAY - (1 + Math.floor((n - 16) / 6)) * DAY + ((n - 16) % 6 + 1) * 3 * HOUR;
const timesOf = (n: number) => { const reported = reportedAt(n);
  return { created: new Date(reported - 3 * HOUR).toISOString(), working: new Date(reported - 2 * HOUR).toISOString(), reported: new Date(reported).toISOString() }; };

const results: unknown[] = []; const browser = await chromium.launch();
const expiry = setTimeout(() => { console.error('day-fold-motion expired'); process.exit(3); }, 18 * 60_000);
try { for (const width of args.widths.split(',').map(Number)) {
  const runtime = await start(undefined, root => seedTimelineScroll(root, timesOf), resolve('.local/day-fold-runtime', basename(output) + '-' + width + '-' + Date.now()));
  const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: true, isMobile: width < 700, locale: 'en-US', timezoneId: 'UTC', serviceWorkers: 'block' });
  try {
    const page = await context.newPage();
    if (args.counts) await page.addInitScript(countRenders);
    await installProbe(page);
    const run = await measurer(page, context, { output, width, throttle: Number(args.throttle), film: args.film, trace: args.trace, profile: args.profile }, results);
    await page.goto(runtime.origin + '/?agent=1&zoom=1800000');
    await page.locator('[data-time-tree]').waitFor();
    if (width < 700) await setStrips(page, true);
    await page.locator('[data-time-clock]').waitFor();
    await page.waitForTimeout(1800);
    const list = page.locator('[data-time-tree]');
    const press = (fold: string, open: boolean) => async () => {
      const button = page.locator(`[data-list-fold="review/${fold}"]`);
      assert.equal(await button.getAttribute('aria-expanded'), String(!open), `${fold} starts ${open ? 'closed' : 'open'}`);
      await button.click();
      await page.locator(`[data-list-fold="review/${fold}"][aria-expanded="${open}"]`).waitFor();
    };
    for (let round = 0; round < Number(args.rounds); round++) {
      await list.evaluate(el => { el.scrollTop = 0; }); await page.waitForTimeout(400);
      const counted = async (name: string, work: () => Promise<unknown>) => {
        if (args.counts) await page.evaluate(() => { window.dayFoldCounts = {}; });
        const result = await run(name + '-' + round, 900, work) as unknown as Record<string, unknown>;
        if (args.counts) result.renders = await page.evaluate(() => window.dayFoldCounts);
      };
      await counted('today-close', press('today', false));
      await counted('today-open', press('today', true));
      await counted('yesterday-close', press('yesterday', false));
      await counted('yesterday-open', press('yesterday', true));
      await counted('earlier-open', press('earlier', true));
      await counted('earlier-close', press('earlier', false));
    }
  } finally { await context.close(); await runtime.stop(); }
} } finally { clearTimeout(expiry); await browser.close(); }
// The counts were added to the results after `run` wrote them: write them again.
if (args.counts) writeFileSync(output, JSON.stringify({ ...JSON.parse(readFileSync(output, 'utf8')), counts: true, results }, null, 2));

declare global { interface Window { dayFoldCounts: Record<string, number> } }
/** Per-component renders in each window, by name: a component drawn anew or again (not one React kept as it was). */
function countRenders() {
  type Fiber = { tag: number; type: unknown; flags: number; alternate: Fiber | null; child: Fiber | null; sibling: Fiber | null };
  window.dayFoldCounts = {};
  const componentTags = new Set([0, 1, 11, 14, 15]);
  const named = (value: unknown): string => {
    if (typeof value === 'function') return value.name || 'Anonymous';
    if (value && typeof value === 'object') {
      if ('displayName' in value && typeof value.displayName === 'string') return value.displayName;
      if ('type' in value) return named(value.type);
      if ('render' in value) return named(value.render);
    }
    return 'Anonymous';
  };
  const walk = (fiber: Fiber) => {
    if (componentTags.has(fiber.tag) && (!fiber.alternate || (fiber.flags & 1))) {
      const name = named(fiber.type);
      window.dayFoldCounts[name] = (window.dayFoldCounts[name] ?? 0) + 1;
    }
    if (fiber.alternate && fiber.alternate.child === fiber.child) return;
    for (let child = fiber.child; child; child = child.sibling) walk(child);
  };
  // The list probe defines the hook after this (and fails to, harmlessly): its commit count is kept here.
  Object.defineProperty(window, '__REACT_DEVTOOLS_GLOBAL_HOOK__', { value: {
    renderers: new Map(), supportsFiber: true, isDisabled: false, checkDCE() {},
    inject() { return 1; }, onCommitFiberRoot(_id: number, root: { current: Fiber }) { if (window.listMotion) window.listMotion.commits++; walk(root.current); },
    onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, onScheduleFiberRoot() {},
  } });
}
