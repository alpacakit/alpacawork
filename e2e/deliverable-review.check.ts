import { execFileSync } from 'node:child_process';
import type { Locator } from '@playwright/test';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deliverablePartPath } from '@alpacawork/contract';
import { formatReportDiff } from '@alpacawork/contract/report-diff';
import { parse, stringify } from 'yaml';
import { commandPost } from './command-post.ts';
import { cliSync } from '../tests/helpers/http-cli.ts';
import { SAMPLE_PROJECT } from './fixture/sample.ts';
import { seedReview } from './fixture/task-state.ts';
import { writeFixtureConfig } from './fixture-writes.ts';
import { expect, open, openOtherOnPhone, settleMotion, test } from './fixtures.ts';
import type { Runtime } from './server.ts';

const image = fileURLToPath(new URL('./fixture/wide-report.png', import.meta.url));
const video = fileURLToPath(new URL('./fixture/swipe-small.webm', import.meta.url));
const last = '24・配色の詳細';
const name = '植物図鑑の確認';
const report = '新版の図鑑を確認してください';

function seed(runtime: Runtime, repo: string) {
  const url = 'https://github.com/example/catalog/pull/42';
  const env = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const git = (...args: string[]) => execFileSync('git', args, {
    cwd: repo, env: { ...process.env, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trimEnd();
  git('init', '-q');
  git('remote', 'add', 'origin', 'https://github.com/example/catalog.git');
  const commit = (text: string) => {
    writeFileSync(join(repo, 'catalog.txt'), text + '\n');
    git('add', 'catalog.txt');
    git('-c', 'user.name=Sample', '-c', 'user.email=sample@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', text);
    return git('rev-parse', 'HEAD');
  };
  const base = commit('First catalog draft');
  const head = commit('Revised leaf shapes');
  const config = parse(readFileSync(join(runtime.root, 'config.yaml'), 'utf8'));
  config.projects = { ...config.projects, [SAMPLE_PROJECT.id]: { ...config.projects?.[SAMPLE_PROJECT.id], cwd: repo } };
  writeFixtureConfig(runtime.root, stringify(config));
  const savedPr = join(repo, 'catalog-pr.diff');
  writeFileSync(savedPr, formatReportDiff({
    source: { command: url, repo, base: { sha: base, written: base }, head: { sha: head, written: head }, paths: [], url },
    commits: null,
    files: [{ path: 'catalog.txt', oldPath: null, change: 'modified', added: 1, deleted: 1, kept: true }],
    patch: 'diff --git a/catalog.txt b/catalog.txt\n--- a/catalog.txt\n+++ b/catalog.txt\n@@ -1 +1 @@\n-First catalog draft\n+Reviewed catalog headings\n',
  }));
  const add = (args: string[]) => {
    const result = cliSync(runtime.origin, ['deliverable', 'add', ...args], env, repo);
    expect(result.code, result.stderr || result.stdout).toBe(0);
    return JSON.parse(result.stdout).id as string;
  };
  const items = Array.from({ length: 22 }, (_, index) => {
    const number = String(index + 3).padStart(2, '0');
    const file = join(repo, `catalog-${number}.png`);
    copyFileSync(image, file);
    return ['--file', `${file}=${index === 21 ? last : `${number}・サンプル${number}`}`];
  }).flat();
  const notes = join(repo, 'notes.md');
  writeFileSync(notes, Array.from({ length: 40 }, (_, i) => `Entry ${i}`).join('\n\n'));
  const id = add(['--task', 'T112', '--new', name, '--file', `${notes}=Notes`, '--file', `${image}=01・植物の一覧`,
    '--file', `${video}=02・操作録画`, ...items]);
  const revised = join(repo, 'revised.png');
  writeFileSync(revised, Buffer.concat([readFileSync(image), Buffer.from('revised catalog')]));
  add(['--id', id, '--file', `${revised}=${last}`, '--file', `${savedPr}=掲載項目のPR`, '--commit', head]);
  seedReview(runtime.root, 'T112', { title: report, description: `[${name}](deliverable:${id}@2#Notes?show=whole)` });
  return id;
}

test.use({ isolated: true, fixedTime: false, locale: 'ja-JP', reducedMotion: 'reduce' });

for (const phone of [false, true]) test.describe(phone ? 'phone' : 'desktop', () => {
  test.use({
    viewport: phone ? { width: 390, height: 844 } : { width: 1680, height: 1000 },
    hasTouch: phone, isMobile: phone,
  });

  test('a report opens a deliverable whose parts, Git tabs and full-screen media keep their place', async ({ page, runtime }) => {
    const repo = mkdtempSync(join(tmpdir(), 'alpacawork-e2e-catalog-'));
    try {
      const id = seed(runtime, repo);
      let arrived = false;
      const title = 'A long checklist item still identifies the exact finding when the deliverable opens in a narrow column on a phone';
      if (phone) {
        // Keep the tutorial balloon off the reader's expand button.
        await page.addInitScript(() => localStorage.setItem('alpacawork.guide.phone', '{"stage":"done"}'));
        await page.route(url => url.pathname.endsWith('/deliverable/get') && url.searchParams.get('checks') === 'true'
          && url.searchParams.get('id') === id, route => route.fulfill({ json: {
            id, items: arrived ? [{ task: 'T112', item: 'C5', text: title, path: 'Layout', verdicts: [{
              seq: 1, version: 2, kind: 'ng', at: '2026-10-10T12:00:00Z', run_id: null, note: 'The heading is cut off.',
              evidence: [], preview: null, addressedBy: [], final: true, inEffect: true,
            }] }] : [],
          } }));
      }
      await open(page, runtime, '?agent=1&task=T112');
      if (phone) {
        const growReader = page.locator('[data-reader-grow]:visible');
        await growReader.click();
        await expect(growReader).toHaveAccessibleName('シートに戻す');
      }
      const entry = page.getByText(name, { exact: true }).first();
      if (!await entry.isVisible()) await page.getByRole('button', { name: new RegExp(report) }).click();
      await entry.click();
      const stage = page.locator(`[data-deliverable-stage="${id}"]:not([data-deliverable-embedded]):visible`);
      // On a phone the task under the panel carries the same row.
      const row = phone ? '[data-viewer-dock-sheet][data-open]' : '[data-desk-slot]';
      const tabOf = (kind: string, tabName: string | RegExp) => phone
        ? page.locator(`${row} [data-phone-placed][data-inbox-tab="${kind}"]`).filter({ hasText: tabName })
        : page.locator(`${row} [data-inbox-tab="${kind}"]:visible`).getByRole('tab', { name: tabName });
      const shownTab = (tab: ReturnType<typeof tabOf>) => phone
        ? expect(tab).toHaveAttribute('aria-current', 'page') : expect(tab).toHaveAttribute('aria-selected', 'true');
      const itemTab = tabOf('deliverable', name);
      const showItem = () => phone ? openOtherOnPhone(page, 'deliverable', name) : itemTab.click();
      await shownTab(itemTab);
      if (phone) {
        // A finding above the reading position must not make the text jump, even for one frame.
        const paragraph = stage.getByText('Entry 10', { exact: true });
        await expect(paragraph).toBeVisible();
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        const scroll = stage.locator('[data-sheet-scroll]');
        await scroll.evaluate(el => { el.scrollTop = 200; });
        await settleMotion(page, stage);
        const positions = await paragraph.evaluateHandle(el => {
          const tops: number[] = [];
          let frame: number;
          const sample = () => {
            tops.push(el.getBoundingClientRect().top);
            frame = requestAnimationFrame(sample);
          };
          sample();
          return () => { cancelAnimationFrame(frame); return Math.max(...tops) - Math.min(...tops); };
        });
        arrived = true;
        const { task } = await (await page.request.get(runtime.origin + '/api/task/view?task=T112')).json();
        const update = await commandPost(page.request, runtime.origin + '/api/commands/task/update', {
          data: { task: 'T112', title: 'Catalog review', expectedTaskHash: task.hash },
        });
        expect(update.ok()).toBe(true);
        const heading = stage.getByText(title, { exact: true });
        await expect(heading).toBeVisible();
        await settleMotion(page, stage);
        expect(await positions.evaluate(stop => stop())).toBeLessThan(2);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await scroll.evaluate(el => { el.scrollTop = 0; });
        expect(await heading.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true);
      }
      await stage.getByRole('button', { name: '比較', exact: true }).click();
      await expect(stage).toHaveAttribute('data-deliverable-view', 'compare');

      if (!phone) {
        const pane = stage.locator('xpath=ancestor::*[@data-desk-slot][1]');
        const maximize = pane.locator('[data-desk-maximize]');
        if (await maximize.isVisible()) await maximize.click();
        await expect(stage.locator('[data-deliverable-items="sidebar"]')).toBeVisible();
      }
      const picker = stage.locator('[data-deliverable-items]:visible');
      const choose = async (label: string) => {
        const search = page.locator('[data-deliverable-item-search]:visible');
        if (!await search.isVisible()) await picker.locator('[data-open-item-sheet]').click();
        if (phone) {
          await settleMotion(page, page.locator('[data-slot="sheet"]:visible'));
          await search.tap();
          await expect(search).toBeFocused();
        }
        await search.fill(label);
        await page.locator(`[data-deliverable-item="${label}"]:visible`).click();
      };
      await choose(last);
      // A picture is addressed by the version that last changed it.
      const versionImage = (label: string, version = 2) => stage.locator(`img[src^="${deliverablePartPath(id, version, label)}"]`);
      await expect(versionImage(last)).toBeVisible();

      await stage.getByRole('button', { name: '情報', exact: true }).click();
      const pr = stage.locator('[data-deliverable-diff-open="pr"]');
      const commit = stage.locator('[data-deliverable-diff-open="commit"]');
      await expect(stage.getByRole('heading', { name: 'PR', exact: true })).toBeVisible();
      await expect(stage.getByRole('heading', { name: 'コミット', exact: true })).toBeVisible();
      await pr.click();
      const prTab = tabOf('deliverable-diff', /PR.*42/);
      await shownTab(prTab);
      await expect(page.locator('[data-deliverable-git-diff="pr"]').getByText('Reviewed catalog headings', { exact: true })).toBeVisible();

      await showItem();
      await expect(versionImage(last)).toBeVisible();
      await commit.click();
      const commitTab = tabOf('deliverable-diff', /コミット/);
      await shownTab(commitTab);
      await expect(page.locator('[data-deliverable-git-diff="commit"]').getByText('Revised leaf shapes', { exact: true })).toBeVisible();
      await (phone ? openOtherOnPhone(page, 'deliverable-diff', /PR.*42/) : prTab.click());
      await expect(page.locator('[data-deliverable-git-diff="pr"]')).toBeVisible();
      await showItem();
      await expect(stage).toHaveAttribute('data-deliverable-view', 'compare');
      await expect(versionImage(last)).toBeVisible();

      const slider = page.locator('[data-image-slider-modal]');
      const caption = slider.locator('[data-image-slider-caption]');
      await versionImage(last).click();
      await expect(caption).toContainText(last);
      await slider.getByRole('button', { name: '前へ', exact: true }).click();
      await expect(caption).toContainText('23・サンプル23');
      await slider.getByRole('button', { name: '次へ', exact: true }).click();
      await expect(caption).toContainText(last);
      await slider.locator('[data-image-slider-close]').click();

      await stage.getByRole('button', { name: '全体', exact: true }).click();
      await choose('01・植物の一覧');
      await versionImage('01・植物の一覧', 1).click();
      await expect(caption).toContainText('01・植物の一覧');
      await slider.getByRole('button', { name: '次へ', exact: true }).click();
      await expect(caption).toContainText('02・操作録画');
      const player = slider.locator('video[data-image-slider-large]');
      await expect.poll(() => player.evaluate((node: HTMLVideoElement) => node.readyState)).toBeGreaterThanOrEqual(2);
      await slider.getByRole('button', { name: '次へ', exact: true }).click();
      await expect(caption).toContainText('03・サンプル03');
      await slider.getByRole('button', { name: '前へ', exact: true }).click();
      await expect(caption).toContainText('02・操作録画');
      await slider.locator('[data-image-slider-close]').click();
      await expect(slider).toHaveCount(0);
      await expect(versionImage('01・植物の一覧', 1)).toBeVisible();
      await shownTab(itemTab);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

test('an SVG in a deliverable takes one size, and the areas marked on it stand on it, in its frame, cropped and opened large', async ({ page, runtime }) => {
  const folder = mkdtempSync(join(tmpdir(), 'alpacawork-drawing-'));
  try {
    const add = (...args: string[]) => {
      const added = cliSync(runtime.origin, ['deliverable', 'add', ...args], {}, folder);
      expect(added.code, added.stderr || added.stdout).toBe(0);
      return JSON.parse(added.stdout).id as string;
    };
    const file = (name: string, content: string) => { writeFileSync(join(folder, name), content); return join(folder, name); };
    // The marked area is red, then blue. The drawing states no size of its own; the note states one.
    const drawn = (area: string) => file('drawing.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 400"><rect width="800" height="400" fill="#0a8"/><rect x="400" y="200" width="200" height="100" fill="${area}"/></svg>`);
    const note = file('note.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="150"><rect width="200" height="150" fill="#fa0"/></svg>');
    const id = add('--task', 'T112', '--new', 'Drawing', '--file', `${drawn('#f00')}=Drawing`, '--file', `${note}=Note`);
    add('--id', id, '--file', `${drawn('#00f')}=Drawing`, '--change-file', `${note}=Mark@Drawing:400,200,200,100`);
    seedReview(runtime.root, 'T112', { title: report, description: [`${id}@1#Note`, `${id}@2#Drawing?show=whole`, `${id}@1..2`].map(ref => `![Drawing](deliverable:${ref})`).join('\n\n') });
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, runtime, '?agent=1&task=T112');
    const frames = page.locator('[data-inline-image-frame]');
    const size = (locator: Locator) => locator.evaluate(element => [element.clientWidth, element.clientHeight]);
    /** Where a mark stands on its picture, in shares of the picture. */
    const share = (mark: Locator) => mark.evaluate(element => {
      const box = element.getBoundingClientRect(), on = element.parentElement!.querySelector('img')!.getBoundingClientRect();
      return [(box.x - on.x) / on.width, (box.y - on.y) / on.height, box.width / on.width, box.height / on.height].map(at => Math.round(at * 100));
    });
    const marked = [50, 50, 25, 25];
    await expect.poll(() => size(frames.nth(0).locator('img'))).toEqual([200, 150]);
    await expect.poll(async () => { const [w, h] = await size(frames.nth(1).locator('img')); return w! > 300 && Math.abs(w! / h! - 2) < 0.02; }).toBe(true);
    expect(await share(frames.nth(1).locator('[data-annotation]'))).toEqual(marked);
    const crop = page.locator('[data-cropped-region="400,200,200,100"] canvas');
    await expect(crop).toBeVisible();
    expect(await crop.evaluate((canvas: HTMLCanvasElement) => [[2, 2], [198, 98]].map(([x, y]) => [...canvas.getContext('2d')!.getImageData(x!, y!, 1, 1).data])))
      .toEqual([[255, 0, 0, 255], [255, 0, 0, 255]]);
    await frames.nth(1).locator('[data-deliverable-image-trigger]').click();
    const large = page.locator('[data-image-slider-large]').filter({ has: page.locator('[data-annotation]') });
    await expect.poll(() => size(large.locator('img'))).toEqual([800, 400]);
    expect(await share(large.locator('[data-annotation]'))).toEqual(marked);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
