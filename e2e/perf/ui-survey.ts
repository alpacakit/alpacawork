/**
 * The three-column screen's everyday operations, one window each, on the common synthetic perf workspace: reloading,
 * opening the other tasks, folding a section, scrolling the list, opening and switching tasks (rows on desktop; next and
 * previous on both), scrolling History and opening an entry and the work under it, the right column (desktop) or the phone
 * tabs, the state and project menus, search, the chat, typing, a record arriving on another task, resizing and pinning the
 * rail (desktop) or turning the phone, and coming back to a page frozen for `--hidden-ms` while records arrived. Each window is measured with the shared
 * motion-probe.ts, and records the CSS transitions/animations that started and the element count. The same script runs
 * against any built checkout (`--release`), so before and after differ only there.
 *
 *   node --import ./e2e/guard-loader.mjs e2e/perf/ui-survey.ts --release <built checkout> --out /abs/out.json
 *     [--widths 1440,390] [--throttle 1] [--rounds 3] [--counts] [--hidden-ms 15000] [--only next-task,state-menu]
 *
 * `--counts` adds per-component renders (names need a `--mode profiling` build), the elements whose style was computed
 * again, the API reads and how many of them answered the same as before; read times from a run without it.
 * MOTION_TRACE=1 keeps a trace per window. `--only` keeps the windows whose names start with one of the given prefixes.
 * Summarise with ui-survey-summary.ts.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, type Locator } from '@playwright/test';
import { copyWorkspace, createOriginal, profiles } from '../../scripts/dev-fixtures/fixture.ts';
import { installProbe, measurer } from './motion-probe.ts';
import { commentThroughServe, startPackagedServer, untilServeIdle } from './packaged-server.ts';

const { values: args } = parseArgs({ options: {
  release: { type: 'string' }, out: { type: 'string' }, widths: { type: 'string', default: '1440,390' },
  throttle: { type: 'string', default: '1' }, rounds: { type: 'string', default: '3' }, counts: { type: 'boolean' },
  'hidden-ms': { type: 'string', default: '15000' }, only: { type: 'string' }, cache: { type: 'string' },
} });
if (!args.release || !args.out) throw new Error('--release and --out are required');
const release = resolve(args.release), output = resolve(args.out), throttle = Number(args.throttle), only = args.only?.split(',');
const wanted = (name: string) => !only || only.some(prefix => name.startsWith(prefix));
mkdirSync(dirname(output), { recursive: true });
const original = createOriginal({ ...profiles.perf, seed: 'synthetic-v1' }, args.cache ?? join(process.env.HOME!, '.cache/alpacawork-fixtures'));
const results: unknown[] = [], errors: string[] = [];
const save = () => writeFileSync(output, JSON.stringify({ version: 1, release, throttle, results, errors }, null, 2));
const expiry = setTimeout(() => { console.error('ui-survey expired'); process.exit(3); }, 60 * 60_000);
const browser = await chromium.launch();
try {
  for (const width of args.widths.split(',').map(Number)) {
    const phone = width < 700;
    // A fresh copy per width: what arrives stays in it.
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ui-survey-'))), root = join(dir, 'root');
    let served: Awaited<ReturnType<typeof startPackagedServer>> | undefined;
    try {
      copyWorkspace(original.root, root);
      const app = served = await startPackagedServer(release, root);
      console.log(`${width} serve idle after ${await untilServeIdle(app.pid)}ms`);
      const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: phone, isMobile: phone, deviceScaleFactor: phone ? 3 : 1,
        locale: 'en-US', serviceWorkers: 'block' });
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      page.on('dialog', dialog => { errors.push(`${width} dialog ${dialog.type()} ${dialog.message()}`); void dialog.accept(); });
      page.on('pageerror', error => errors.push(`${width} pageerror ${error.message}`));
      page.on('console', message => { if (['error', 'warning'].includes(message.type())) errors.push(`${width} ${message.type()} ${message.text().slice(0, 300)}`); });
      // The console names a failed response's status, not what was asked: keep the request too.
      page.on('response', response => { if (response.status() >= 500) errors.push(`${width} ${response.status()} ${response.request().method()} ${response.url()}`); });
      // Each read of a window, and whether it brought back what the same request had already brought (streams never end).
      const reads = { count: 0, same: 0 }, answers = new Map<string, string>();
      // A loaded page keeps nothing of the one before it, so what it reads is not a read again.
      page.on('request', request => { if (request.isNavigationRequest()) answers.clear(); });
      if (args.counts) page.on('response', response => {
        const request = response.request(), url = new URL(request.url());
        if (!url.pathname.startsWith('/api/') || /stream|events|watch/.test(url.pathname)) return;
        void response.body().then(body => {
          const key = `${request.method()} ${url.pathname}${url.search} ${request.postData() ?? ''}`;
          const answer = createHash('sha1').update(body).digest('hex');
          reads.count++;
          if (answers.get(key) === answer) reads.same++;
          answers.set(key, answer);
        }).catch(() => {});
      });
      await installProbe(page);
      await page.addInitScript((counts: boolean) => {
        const w = window as any;
        w.surveyCSS = []; w.surveyRenders = {};
        // CSS transitions are absent from Element.animate: what each one moved, as it starts.
        const record = (event: Event) => {
          if (!(event.target instanceof Element)) return;
          const target = event.target.getAttributeNames().filter(n => n.startsWith('data-')).slice(0, 2).join(',') || event.target.tagName.toLowerCase();
          w.surveyCSS.push(`${event.type === 'transitionrun' ? 'transition' : 'animation'}:${target}:${(event as TransitionEvent).propertyName ?? (event as AnimationEvent).animationName}`);
        };
        document.addEventListener('transitionrun', record, true);
        document.addEventListener('animationstart', record, true);
        if (!counts) return;
        const hook = w.__REACT_DEVTOOLS_GLOBAL_HOOK__, commit = hook.onCommitFiberRoot;
        const name = (value: any): string => typeof value === 'function' ? value.displayName || value.name : value?.displayName || name(value?.type || value?.render || (() => 'Anonymous'));
        const walk = (fiber: any) => {
          if ([0, 1, 11, 14, 15].includes(fiber.tag) && (!fiber.alternate || fiber.flags & 1)) { const key = name(fiber.type); w.surveyRenders[key] = (w.surveyRenders[key] || 0) + 1; }
          if (fiber.alternate && fiber.alternate.child === fiber.child) return;
          for (let child = fiber.child; child; child = child.sibling) walk(child);
        };
        hook.onCommitFiberRoot = (...params: any[]) => { commit(...params); walk(params[1].current); };
      }, !!args.counts);
      const measure = await measurer(page, context, { output, width, throttle, restyled: !!args.counts }, results);
      const cdp = await context.newCDPSession(page);
      /** One window; a step that fails is recorded and the survey goes on with the next. */
      const run = async (name: string, span: number, work: () => Promise<unknown>, valid: () => Promise<boolean> = async () => true) => {
        if (!wanted(name)) return;
        try {
          await page.evaluate(() => { (window as any).surveyCSS = []; (window as any).surveyRenders = {}; });
          Object.assign(reads, { count: 0, same: 0 });
          const result = await measure(name, span, work);
          const css: Record<string, number> = {};
          for (const each of await page.evaluate(() => (window as any).surveyCSS as string[])) css[each] = (css[each] ?? 0) + 1;
          Object.assign(result, { css, elements: await page.evaluate(() => document.querySelectorAll('*').length),
            ...(args.counts ? { renders: await page.evaluate(() => (window as any).surveyRenders), reads: { ...reads } } : {}), valid: await valid().catch(() => false) });
        } catch (error) { errors.push(`${width} ${name}: ${(error as Error).message.split('\n')[0]}`); console.error(width, name, (error as Error).message.split('\n')[0]); }
        save();
      };
      const press = (locator: Locator) => locator.first().evaluate((el: HTMLElement) => el.click());
      // Wheeling the real scroller in steps of 400px, 60ms apart (a synthesized touch gesture does not reach the phone's sheet).
      const scroll = async (locator: Locator, distance: number) => {
        const box = await locator.first().boundingBox();
        if (!box) throw new Error('nothing to scroll');
        await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 300));
        for (let left = distance; left > 0; left -= 400) { await page.mouse.wheel(0, Math.min(400, left)); await page.waitForTimeout(60); }
      };
      const comment = (task: string, title: string) => commentThroughServe(app.url, task, title, 'Synthetic arrival.\n\n- One\n- Two');
      const shown = async () => { const id = page.locator('[data-reader-task-id]').first(); return await id.count() ? await id.textContent() : null; };
      const moved = (from: string | null) => async () => { const now = await shown(); return !!now && now !== from; };
      const rows = page.locator('[data-inbox-line-open]'), reader = page.locator('[data-reader-content]'), listScroll = page.locator('[data-inbox-list-scroll]');
      // Rows stand under the other tasks: open them first when `--only` skipped that window.
      const open = async () => {
        if (!await rows.nth(3).count()) { await press(page.locator('[data-inbox-mode-bar] [data-seg="other"]')); await page.waitForTimeout(1500); }
        await press(rows.nth(3)); await page.waitForTimeout(2500);
      };

      const start = new URL('?agent=1', app.url).toString();
      await page.goto(start, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(4000);
      for (let round = 0; round < Number(args.rounds); round++) {
        await page.waitForTimeout(1500);
        // The list: loading, the other tasks, a section folded and opened, a scroll. Every round loads the start address: the
        // URL keeps the task the last round left open, and the list opens that task's section, under the other tasks.
        await run(`load-${round}`, 3000, () => page.goto(start, { waitUntil: 'domcontentloaded' }), async () => await page.locator('[data-inbox-mode-bar] [data-seg="other"]').count() > 0);
        await run(`open-other-${round}`, 900, () => press(page.locator('[data-inbox-mode-bar] [data-seg="other"]')), async () => await page.locator('[data-inbox-task-list="other"]').count() > 0);
        const fold = page.locator('[data-inbox-section] button[aria-expanded]').first();
        await run(`fold-close-${round}`, 900, () => press(fold), async () => await fold.getAttribute('aria-expanded') === 'false');
        await run(`fold-open-${round}`, 900, () => press(fold), async () => await fold.getAttribute('aria-expanded') === 'true');
        await run(`list-scroll-${round}`, 600, () => scroll(listScroll, 1600));
        await listScroll.first().evaluate((el: HTMLElement) => { el.scrollTop = 0; });
        // Opening and switching tasks. Opening the phone's detail sheet from a row is not part of this survey: it opens outside the windows.
        if (!phone) {
          await run(`row-open-${round}`, 1500, () => press(rows.nth(3)), async () => !!await shown());
          const from = await shown();
          await run(`row-switch-${round}`, 1500, () => press(rows.nth(5)), moved(from));
        } else await open();
        if (!await shown()) await open();
        let from = await shown();
        await run(`next-task-${round}`, 1500, () => press(page.locator('[data-list-next]:visible')), moved(from));
        from = await shown();
        await run(`prev-task-${round}`, 1500, () => press(page.locator('[data-list-previous]:visible')), moved(from));
        // History: a scroll, an entry and the work under it opened and closed.
        await reader.first().evaluate((el: HTMLElement) => { el.scrollTop = 0; }); await page.waitForTimeout(400);
        await run(`history-scroll-${round}`, 700, () => scroll(reader, 4000), () => reader.first().evaluate(el => el.scrollTop > 0));
        await reader.first().evaluate((el: HTMLElement) => { el.scrollTop = 0; }); await page.waitForTimeout(400);
        const entry = reader.locator('li[data-report-key] button[aria-expanded]').first();
        await run(`entry-open-${round}`, 800, () => press(entry), async () => await entry.getAttribute('aria-expanded') === 'true');
        await run(`entry-close-${round}`, 800, () => press(entry), async () => await entry.getAttribute('aria-expanded') === 'false');
        const work = page.locator('[data-turn-work-head]').first();
        if (await work.count()) {
          await run(`work-open-${round}`, 800, () => press(work), async () => await work.getAttribute('aria-expanded') === 'true');
          await run(`work-close-${round}`, 800, () => press(work), async () => await work.getAttribute('aria-expanded') === 'false');
        }
        // The right column (desktop) or the phone's tabs.
        if (!phone) {
          const fold = page.locator('[data-family-panel] [data-family-fold]').first();
          await run(`tree-close-${round}`, 800, () => press(fold), async () => await fold.getAttribute('aria-expanded') === 'false');
          await run(`tree-open-${round}`, 800, () => press(fold), async () => await fold.getAttribute('aria-expanded') === 'true');
          await run(`context-open-${round}`, 900, () => press(page.locator('[data-widget-open="context"]')));
          await run(`history-tab-${round}`, 900, () => press(page.locator('[data-inbox-tab="history"]')));
        } else {
          await run(`details-tab-${round}`, 900, () => press(page.locator('[data-phone-switch]')));
          await run(`history-tab-${round}`, 900, () => press(page.locator('[data-reader-entry][data-phone-tab]')));
        }
        // Menus, search and the chat.
        await run(`state-menu-open-${round}`, 700, () => press(page.locator('[data-task-state]')), async () => await page.locator('[role=menu],[role=listbox],[role=dialog]').count() > 0);
        await run(`state-menu-close-${round}`, 700, () => page.keyboard.press('Escape'));
        await run(`project-menu-open-${round}`, 700, () => press(page.locator('[data-project-trigger]')));
        await run(`project-menu-close-${round}`, 700, () => page.keyboard.press('Escape'));
        if (phone) {
          if (wanted(`search-open-${round}`)) {
            await press(page.locator('[data-bar-menu-trigger]'));
            await page.locator('[data-bar-menu-search]').waitFor();
          }
          await run(`search-open-${round}`, 700, () => press(page.locator('[data-bar-menu-search]')));
        } else {
          await run(`search-open-${round}`, 700, () => page.keyboard.press('Meta+k'));
        }
        await run(`search-close-${round}`, 700, () => page.keyboard.press('Escape'));
        await page.keyboard.press('Escape'); await page.waitForTimeout(300);
        await run(`chat-open-${round}`, 1000, () => press(page.locator('[data-coordinator-expand]')), async () => await page.locator('[data-coordinator-fold]').count() > 0);
        await run(`chat-close-${round}`, 1000, async () => { const fold = page.locator('[data-coordinator-fold]'); if (await fold.count()) await press(fold); else await page.keyboard.press('Escape'); });
        // Typing 18 characters into the input, 70ms apart. Clearing it also drops the task it carries, which closes the detail.
        const input = page.locator('[contenteditable="true"]').last();
        if (wanted('typing')) {
          await input.click(); await page.waitForTimeout(300);
          await run(`typing-${round}`, 600, () => input.pressSequentially('synthetic note abc', { delay: 70 }));
          await page.keyboard.press('Control+A'); await page.keyboard.press('Delete');
          await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          if (!await shown()) await open();
        }
        // A record arriving on another listed task while a detail is open.
        await run(`arrival-${round}`, 2500, () => comment('T2', `Arrival ${width}-${round}`));
        // Resizing: across the layout's step (desktop 1440 to 1100 and back), within it (80px down and back in 4px steps
        // 50ms apart), with the edge dragged, and turning a phone to landscape and back.
        if (!phone) {
          await run(`resize-narrow-${round}`, 1200, () => page.setViewportSize({ width: 1100, height: 900 }));
          await run(`resize-wide-${round}`, 1200, () => page.setViewportSize({ width, height: 900 }));
          await run(`resize-sweep-${round}`, 800, async () => {
            for (const step of [...Array(20).keys(), ...[...Array(20).keys()].reverse()]) { await page.setViewportSize({ width: width - 4 * (step + 1), height: 900 }); await page.waitForTimeout(50); }
            await page.setViewportSize({ width, height: 900 });
          });
          // The window's edge dragged to 900px and back, a width a frame: it crosses the widths where columns fold.
          await run(`resize-drag-${round}`, 800, async () => {
            for (let step = 1; step <= 120; step++) {
              const at = Math.round(width + (900 - width) * (1 - Math.abs(step - 60) / 60));
              await cdp.send('Emulation.setDeviceMetricsOverride', { width: at, height: 900, deviceScaleFactor: 1, mobile: false });
              await page.evaluate(() => new Promise(done => requestAnimationFrame(done)));
            }
            await page.setViewportSize({ width, height: 900 });
          });
        } else {
          await run(`rotate-${round}`, 1200, async () => {
            await page.setViewportSize({ width: 844, height: 390 }); await page.waitForTimeout(800);
            await page.setViewportSize({ width, height: 900 });
          });
        }
        // A page frozen as a tab long in the background, with records arriving meanwhile: the return, then whether a press still works.
        if (wanted('hidden-return') || wanted('after-return')) {
          await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
          for (let n = 0; n < 3; n++) { await new Promise(done => setTimeout(done, Number(args['hidden-ms']) / 3)); await comment('T3', `While hidden ${round}-${n}`); }
          await run(`hidden-return-${round}`, 3000, () => cdp.send('Page.setWebLifecycleState', { state: 'active' }));
          await cdp.send('Page.setWebLifecycleState', { state: 'active' });
          from = await shown();
          await run(`after-return-next-${round}`, 1500, () => press(page.locator('[data-list-next]:visible')), moved(from));
        }
      }
      await page.screenshot({ path: `${output}.${width}.png` });
      await context.close();
    } finally { await served?.close(); rmSync(dir, { recursive: true, force: true }); }
  }
} finally { clearTimeout(expiry); await browser.close(); save(); }
