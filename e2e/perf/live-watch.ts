/**
 * Watching a Task at work: the detail of the perf workspace's longest History (history-flow-scene.ts) stays open while its
 * owner's and member's Runs write what they do as an agent would, a step starting or ending with its output counted,
 * every `--every` ms each. Nothing is pressed: what is measured is what the screen redraws on its own for `--span` ms.
 * `quiet` holds the same screen with no writes, as the floor. The same script runs against any built checkout
 * (`--release`), so before and after differ only there.
 *
 *   node --import ./e2e/guard-loader.mjs e2e/perf/live-watch.ts --release <built checkout> --out /abs/out.json
 *     [--surface detail|list] [--width 1440] [--throttle 4] [--rounds 3] [--span 9000] [--every 700] [--counts] [--profile]
 *     [--comment-on T12 [--comment-every 1400]]
 *
 * `--comment-on` also writes your comment on another task through serve every `--comment-every` ms in each `live` window,
 * so that task's own row changes while the Runs work: what one task's update redraws elsewhere on the screen.
 *
 * `--surface list` watches the same work from the list at desktop width, with the detail closed.
 * `--counts` adds per-component renders (names need a `--mode profiling` build) and `--profile` the hottest functions:
 * they cost time, so read times from a run without them. MOTION_TRACE=1 keeps a trace per window.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, expect } from '@playwright/test';
import { stringify } from 'yaml';
import type { RunActivity } from '@alpacawork/contract/run';
import { openControlDatabase } from '@alpacawork/db';
import { copyWorkspace, createOriginal, profiles, stopAutomaticRequests } from '../../scripts/dev-fixtures/fixture.ts';
import { fixtureAgentSetting } from '../../tests/helpers/agent-stub.ts';
import { installProbe, measurer } from './motion-probe.ts';
import { commentThroughServe, startPackagedServer } from './packaged-server.ts';
import { hold, seedHistoryFlow } from './history-flow-scene.ts';

const { values: args } = parseArgs({ options: {
  release: { type: 'string' }, out: { type: 'string' }, width: { type: 'string', default: '1440' }, throttle: { type: 'string', default: '4' },
  rounds: { type: 'string', default: '3' }, span: { type: 'string', default: '9000' }, every: { type: 'string', default: '700' },
  surface: { type: 'string', default: 'detail' }, counts: { type: 'boolean' }, profile: { type: 'boolean' }, cache: { type: 'string' },
  'comment-on': { type: 'string' }, 'comment-every': { type: 'string', default: '1400' },
} });
if (!args.release || !args.out) throw new Error('--release and --out are required');
const release = resolve(args.release), output = resolve(args.out), span = Number(args.span), every = Number(args.every), width = Number(args.width);
const surface = args.surface, detail = surface === 'detail';
if (!detail && (surface !== 'list' || width < 700)) throw new Error('Use detail or a desktop-width list');
const updatesPerRun = Math.ceil(span / every) - 1, commentOn = args['comment-on'], commentEvery = Number(args['comment-every']);
const commentsPerWindow = commentOn ? Math.ceil(span / commentEvery) - 1 : 0;
if (!Number.isFinite(updatesPerRun) || every <= 0 || updatesPerRun < 2) throw new Error('The window must fit at least two updates per Run');
if (commentOn && !(commentEvery > 0 && commentsPerWindow >= 1)) throw new Error('The window must fit at least one comment');
mkdirSync(dirname(output), { recursive: true });
const original = createOriginal({ ...profiles.perf, seed: 'synthetic-v1' }, args.cache ?? join(process.env.HOME!, '.cache/alpacawork-fixtures'));
const results: unknown[] = [];
const expiry = setTimeout(() => { console.error('live-watch expired'); process.exit(3); }, 20 * 60_000);
const browser = await chromium.launch();
const browserVersion = browser.version();
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'live-watch-'))), root = join(dir, 'root');
let held: ReturnType<typeof hold> | undefined, served: Awaited<ReturnType<typeof startPackagedServer>> | undefined;
try {
  copyWorkspace(original.root, root);
  // This profile gives the fixture a normal working row, with an inert executable and automatic launches disabled.
  writeFileSync(join(root, 'config.yaml'), stringify({
    agents: { fixture: { ...fixtureAgentSetting('claude'), command: '/usr/bin/false' } } }));
  stopAutomaticRequests(root);
  const scene = seedHistoryFlow(root);
  // All historical requests already finished and their returns were handled before the current turn.
  const db = openControlDatabase(root, { busyTimeoutMs: 1000 });
  try {
    db.exec(`BEGIN IMMEDIATE;
      INSERT INTO returns(id, request_id, to_task_id, outcome, boundary_run_id, created_at)
        SELECT 'live-watch-return-' || runs.id, requests.id, sender.task_id, 'succeeded', runs.id, json_extract(runs.record, '$.ended_at')
        FROM runs JOIN requests ON requests.id = runs.request_id
          JOIN placements AS sender ON sender.id = json_extract(requests.author, '$.placementId')
        WHERE runs.state = 'succeeded' AND NOT EXISTS (SELECT 1 FROM returns WHERE request_id = requests.id);
      INSERT INTO return_resolutions(return_id, reason, at)
        SELECT id, 'migrated_handled', created_at FROM returns;
      COMMIT;
      PRAGMA wal_checkpoint(TRUNCATE);`);
  } finally { db.close(); }
  const going = held = hold(root, [scene.owner, scene.member]);
  const workers = [{ run: scene.owner, role: 'Owner' }, { run: scene.member, role: 'Member' }].map(worker => ({ ...worker,
    events: 0, buckets: [] as [number, number][], steps: [] as NonNullable<RunActivity['steps']>, note: '' }));
  /** One step of a Run's work as its agent writes it: the step starts, or ends with its output counted this second. */
  const write = (worker: typeof workers[number]) => {
    const n = ++worker.events, now = new Date(), second = Math.floor(now.getTime() / 1000), started = n % 2 === 1;
    worker.buckets = worker.buckets.filter(([at]) => second - at < 60);
    if (!started) worker.buckets.push([second, 40 + (n * 37) % 160]);
    const step = Math.ceil(n / 2), at = now.toISOString();
    if (started) {
      worker.steps = [...worker.steps.slice(-5), { id: `s${step}`, at, tool: 'Bash', kind: 'command', text: `pnpm test step ${step}`,
        more: 0, about: null, state: 'running', result: null }];
    } else {
      worker.steps[worker.steps.length - 1] = { ...worker.steps.at(-1)!, state: 'done' };
    }
    worker.note = `${worker.role} step ${step} ${started ? 'started' : 'finished'}`;
    going.write(worker.run, { at, kind: started ? 'tool_start' : 'tool_end', toolName: 'Bash', doing: started ? { at, toolName: 'Bash', command: null } : null,
      note: { at, text: worker.note }, context: null, ...(worker.buckets.length ? { output: { buckets: worker.buckets, lastActivityAt: second } } : {}),
      steps: worker.steps,
      stepEvents: n, stepsStarted: step });
  };
  workers.forEach(write);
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
  const card = reader.locator('[data-working-row]');
  const row = page.locator(`[data-row="${scene.task}"][data-row-section="doing"]`);
  const speed = row.locator('[data-token-speed]');
  const visibleNotes = () => Promise.all(workers.map(worker => expect(card.getByText(worker.note, { exact: true })).toBeVisible()));
  await page.goto(new URL(detail ? `?agent=1&task=${scene.task}` : '?agent=1', app.url).toString());
  if (detail) await reader.locator('[data-report-feed][data-history-ready="true"]').waitFor({ timeout: 60000 });
  else await expect(reader).toHaveCount(0);
  // The three-column list can start with In progress folded: open it so the working row is on screen.
  if (width >= 700) {
    const doing = page.locator('[data-inbox-section="doing"] button[aria-expanded]').first();
    await doing.waitFor();
    if (await doing.getAttribute('aria-expanded') === 'false') await doing.click();
  }
  await expect(row).toBeVisible();
  if (width >= 700) await expect(speed).toBeVisible();
  if (detail) await visibleNotes();
  await page.waitForTimeout(2000);
  const run = async (name: string, writes: boolean) => {
    await page.evaluate(() => { (window as any).watchRenders = {}; (window as any).watchOrigins = {}; (window as any).watchHooks = {}; (window as any).watchCost = {}; });
    let timer: ReturnType<typeof setInterval> | undefined, commenter: ReturnType<typeof setInterval> | undefined, sent = 0, comments = 0;
    const posting: Promise<void>[] = [];
    const before = workers.map(worker => worker.events);
    const result = await measure(name, span, async () => {
      if (writes) timer = setInterval(() => {
        write(workers[sent++ % workers.length]!);
        if (sent === updatesPerRun * workers.length) clearInterval(timer);
      }, every / workers.length);
      if (writes && commentOn) commenter = setInterval(() => {
        posting.push(commentThroughServe(app.url, commentOn, `Note ${name} ${++comments}`, 'Elsewhere'));
        if (comments === commentsPerWindow) clearInterval(commenter);
      }, commentEvery);
    }).finally(() => { clearInterval(timer); clearInterval(commenter); });
    await Promise.all(posting);
    if (args.counts) Object.assign(result, await page.evaluate(() => ({ renders: (window as any).watchRenders, origins: (window as any).watchOrigins, hooks: (window as any).watchHooks, cost: (window as any).watchCost })));
    // Check delivery outside the timed window so waiting for the final update does not alter its measurements.
    result.valid = false;
    const activity = workers.map((worker, i) => ({ role: worker.role, sent: worker.events - before[i]!, note: worker.note }));
    result.activity = activity;
    if (commentOn) result.comments = comments;
    try {
      if (activity.some(worker => worker.sent !== (writes ? updatesPerRun : 0))) throw new Error(`${name}: wrong number of updates`);
      if (comments !== (writes ? commentsPerWindow : 0)) throw new Error(`${name}: wrong number of comments`);
      await expect(row).toBeVisible();
      const began = performance.now();
      if (detail) await visibleNotes();
      if (writes && width >= 700) await expect(speed).toHaveText(/^[1-9]/);
      result.deliveryCheckMs = Math.round(performance.now() - began);
      result.valid = true;
    } finally {
      writeFileSync(output, JSON.stringify({ version: 1, browser: browserVersion, release, surface, throttle: Number(args.throttle), span, every, results }, null, 2));
    }
  };
  for (let round = 0; round < Number(args.rounds); round++) {
    await run(`quiet-${round}`, false);
    await run(`live-${round}`, true);
  }
  await page.screenshot({ path: `${output}.${width}.png` });
  await context.close();
} finally { await served?.close(); held?.release(); rmSync(dir, { recursive: true, force: true }); clearTimeout(expiry); await browser.close(); }
