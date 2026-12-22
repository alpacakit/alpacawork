import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deliverablePartPath } from '@alpacawork/contract';
import { formatReportDiff } from '@alpacawork/contract/report-diff';
import { parse, stringify } from 'yaml';
import { cliSync } from '../tests/helpers/http-cli.ts';
import { SAMPLE_PROJECT } from './fixture/sample.ts';
import { seedReview } from './fixture/task-state.ts';
import { writeFixtureConfig } from './fixture-writes.ts';
import { expect, open, settleMotion, test } from './fixtures.ts';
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
  const id = add(['--task', 'T112', '--new', name, '--file', `${image}=01・植物の一覧`,
    '--file', `${video}=02・操作録画`, ...items]);
  const revised = join(repo, 'revised.png');
  writeFileSync(revised, Buffer.concat([readFileSync(image), Buffer.from('revised catalog')]));
  add(['--id', id, '--file', `${revised}=${last}`, '--file', `${savedPr}=掲載項目のPR`, '--commit', head]);
  seedReview(runtime.root, 'T112', { title: report, description: `[${name}](deliverable:${id}@2?show=whole)` });
  return id;
}

test.use({ isolated: true, locale: 'ja-JP', reducedMotion: 'reduce' });

test.describe('unchanged comparison on a phone', () => {
  test.use({ viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true });

  test('comparison thumbnails reserve space and load when they come into view', async ({ page, runtime }, testInfo) => {
    const repo = mkdtempSync(join(tmpdir(), 'alpacawork-e2e-catalog-'));
    const session = await page.context().newCDPSession(page);
    try {
      const id = seed(runtime, repo);
      const unchanged = cliSync(runtime.origin, ['deliverable', 'add', '--id', id, '--based-on', `${id}@2`, '--change', 'Updated description.'], {}, repo);
      expect(unchanged.code, unchanged.stderr || unchanged.stdout).toBe(0);
      const url = new URL(runtime.origin);
      url.search = new URLSearchParams({ agent: '1', task: 'T112', view: `deliverable:${id}@3?mode=compare&against=2` }).toString();
      const firstSource = deliverablePartPath(id, 3, '01・植物の一覧');
      const lastSource = deliverablePartPath(id, 3, last);
      const requested = new Set<string>();
      page.on('request', request => requested.add(new URL(request.url()).pathname));
      const issues: string[] = [];
      session.on('Audits.issueAdded', ({ issue }) => issues.push(issue.code));
      await session.send('Audits.enable');

      let release: () => void = () => {};
      const imageReady = new Promise<void>(resolve => { release = resolve; });
      await page.route(candidate => candidate.pathname === firstSource, async route => {
        await imageReady;
        await route.continue();
      });
      try {
        await page.goto(url.toString());
        const grid = page.locator('[data-same-parts]:visible');
        const first = grid.getByRole('img', { name: '01・植物の一覧' });
        const far = grid.getByRole('img', { name: last });
        await expect(first).toBeInViewport();
        await expect.poll(() => requested.has(firstSource)).toBe(true);
        const reserved = (await first.boundingBox())!;
        expect(reserved.width).toBeGreaterThan(100);
        expect(reserved.height).toBeGreaterThan(100);
        release();
        const loaded = (element: HTMLImageElement) => element.complete && element.naturalWidth > 0;
        await expect.poll(() => first.evaluate(loaded)).toBe(true);
        const picture = (await first.boundingBox())!;
        expect(picture.width).toBeCloseTo(reserved.width, 1);
        expect(picture.height).toBeCloseTo(reserved.height, 1);
        expect(requested.has(lastSource)).toBe(false);
        await far.scrollIntoViewIfNeeded();
        await expect.poll(() => far.evaluate(loaded)).toBe(true);
        expect(issues).not.toContain('LazyLoadImageIssue');
      } finally {
        release();
      }
    } finally {
      await session.detach();
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

for (const phone of [false, true]) test.describe(phone ? 'phone' : 'desktop', () => {
  test.use({
    viewport: phone ? { width: 390, height: 844 } : { width: 1680, height: 1000 },
    hasTouch: phone, isMobile: phone,
  });

  test('a report opens a deliverable whose parts, Git tabs and full-screen media keep their place', async ({ page, runtime }, testInfo) => {
    const repo = mkdtempSync(join(tmpdir(), 'alpacawork-e2e-catalog-'));
    try {
      const id = seed(runtime, repo);
      await open(page, runtime, '?agent=1&task=T112');
      if (phone) {
        const growReader = page.locator('[data-reader-grow]:visible');
        await growReader.click();
        await expect(growReader).toHaveAttribute('aria-pressed', 'true');
      }
      const entry = page.getByText(name, { exact: true }).first();
      if (!await entry.isVisible()) await page.getByRole('button', { name: new RegExp(report) }).click();
      await entry.click();
      const stage = page.locator(`[data-deliverable-stage="${id}"]:not([data-deliverable-embedded]):visible`);
      const itemTab = page.locator('[data-inbox-tab="deliverable"]:visible').getByRole('tab', { name });
      await expect(itemTab).toHaveAttribute('aria-selected', 'true');
      await stage.getByRole('button', { name: '比較', exact: true }).click();
      await expect(stage).toHaveAttribute('data-deliverable-view', 'compare');

      if (!phone) {
        // The item popup's heading and count stay inside the popup's own inset, like the rows under them.
        await stage.locator('[data-open-item-sheet]').click();
        const surface = page.getByRole('dialog', { name: /項目一覧/ });
        const frame = (await surface.boundingBox())!;
        for (const words of [surface.getByText('項目一覧', { exact: true }), surface.getByText(/^\d+件$/)]) {
          await expect(words).toBeVisible();
          const box = (await words.boundingBox())!;
          expect(Math.min(box.x - frame.x, frame.x + frame.width - box.x - box.width, box.y - frame.y)).toBeGreaterThanOrEqual(8);
        }
        await page.keyboard.press('Escape');
        await expect(surface).toBeHidden();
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
        if (label === last) {
          await settleMotion(page, phone ? page.locator('[data-slot="sheet"]:visible') : picker);
          await page.screenshot({ path: testInfo.outputPath('item-search.png') });
        }
        await page.locator(`[data-deliverable-item="${label}"]:visible`).click();
      };
      await choose(last);
      const versionImage = (label: string) => stage.locator(`img[src^="${deliverablePartPath(id, 2, label)}"]`);
      await expect(versionImage(last)).toBeVisible();

      await stage.getByRole('button', { name: '情報', exact: true }).click();
      const pr = stage.locator('[data-deliverable-diff-open="pr"]');
      const commit = stage.locator('[data-deliverable-diff-open="commit"]');
      await expect(stage.getByRole('heading', { name: 'PR', exact: true })).toBeVisible();
      await expect(stage.getByRole('heading', { name: 'コミット', exact: true })).toBeVisible();
      await pr.click();
      const diffTab = (pattern: RegExp) => page.locator('[data-inbox-tab="deliverable-diff"]:visible').filter({ has: page.getByRole('tab', { name: pattern }) });
      const prTab = diffTab(/PR.*42/);
      await expect(prTab.getByRole('tab')).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('[data-deliverable-git-diff="pr"]').getByText('Reviewed catalog headings', { exact: true })).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath('pr-tab.png') });

      await itemTab.click();
      await expect(versionImage(last)).toBeVisible();
      await commit.click();
      const commitTab = diffTab(/コミット/);
      await expect(commitTab.getByRole('tab')).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('[data-deliverable-git-diff="commit"]').getByText('Revised leaf shapes', { exact: true })).toBeVisible();
      await prTab.getByRole('tab').click();
      await expect(page.locator('[data-deliverable-git-diff="pr"]')).toBeVisible();
      await itemTab.click();
      await expect(stage).toHaveAttribute('data-deliverable-view', 'compare');
      await expect(versionImage(last)).toBeVisible();

      const slider = page.locator('[data-image-slider-modal]');
      const caption = slider.locator('[data-image-slider-caption]');
      await versionImage(last).click();
      await expect(caption).toContainText(last);
      await page.screenshot({ path: testInfo.outputPath('compare-media.png') });
      await slider.getByRole('button', { name: '前へ', exact: true }).click();
      await expect(caption).toContainText('23・サンプル23');
      await slider.getByRole('button', { name: '次へ', exact: true }).click();
      await expect(caption).toContainText(last);
      await slider.locator('[data-image-slider-close]').click();

      await stage.getByRole('button', { name: '全体', exact: true }).click();
      await choose('01・植物の一覧');
      await versionImage('01・植物の一覧').click();
      await expect(caption).toContainText('01・植物の一覧');
      await slider.getByRole('button', { name: '次へ', exact: true }).click();
      await expect(caption).toContainText('02・操作録画');
      const player = slider.locator('video[data-image-slider-large]');
      await expect.poll(() => player.evaluate((node: HTMLVideoElement) => node.readyState)).toBeGreaterThanOrEqual(2);
      await page.screenshot({ path: testInfo.outputPath('media.png') });
      await slider.getByRole('button', { name: '次へ', exact: true }).click();
      await expect(caption).toContainText('03・サンプル03');
      await slider.getByRole('button', { name: '前へ', exact: true }).click();
      await expect(caption).toContainText('02・操作録画');
      await slider.locator('[data-image-slider-close]').click();
      await expect(slider).toHaveCount(0);
      await expect(versionImage('01・植物の一覧')).toBeVisible();
      await expect(itemTab).toHaveAttribute('aria-selected', 'true');
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
