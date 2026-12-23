import { join } from 'node:path';
import { writeFileSync, mkdirSync } from 'node:fs';
import { RunStore } from '@alpacawork/runs';
import { OutputActivityReader } from '@alpacawork/backend/test-dist/runs/activity.js';
import { AGENT_RUNTIME_ADAPTERS } from '@alpacawork/backend/test-dist/agents/registry.js';
import { startServer } from './fixture/server.ts';
import { runningRunsTest } from './fixture/running-runs.ts';
import { expect } from './fixtures.ts';

const text = '調査をまとめました。`claude-fable-5-1` と **確認済み** の結果を [計画](plan.md) に記録しています。\n\n- [外の資料](/tmp/synthetic-notes.md) を確認\n- `code` とリンクを同じ描画にそろえます。\n\n' + '長い進捗も展開して読むことができます。'.repeat(10);
const test = runningRunsTest.extend<{ words: void }>({
  words: async ({ scene }, use) => {
    const store = new RunStore(scene.root, { busyTimeoutMs: 1000 });
    const owner = store.read().find(run => run.task === scene.single && run.role === 'owner')!.id;
    const folder = store.folder(owner);
    writeFileSync(join(folder, 'stdout.log'), JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }) + '\n');
    new OutputActivityReader(AGENT_RUNTIME_ADAPTERS.codex).poll(folder);
    store.close();
    mkdirSync(join(scene.root, 'tasks', scene.single), { recursive: true });
    writeFileSync(join(scene.root, 'tasks', scene.single, 'plan.md'), '# Synthetic plan\n');
    await use();
  },
  runtime: async ({ scene, words: _words }, use) => {
    const app = await startServer(scene.root, 0);
    try { await use({ root: scene.root, origin: new URL(app.url).origin }); } finally { await app.close(); }
  },
});

// The real activity projection and reader, at a phone's width.
test('working words render Markdown, and their links and file actions work without folding the row', async ({ page, runtime, scene }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto(`${runtime.origin}/?agent=1&task=${scene.single}`);
  const row = page.locator('[data-working-here]'), head = row.locator('[data-working-head]');
  const note = row.locator('[data-working-note]').first();
  await expect(note).toContainText('claude-fable-5-1');
  await expect(head).toHaveAttribute('aria-expanded', 'false');
  await expect(note.locator('code').first()).toHaveText('claude-fable-5-1');
  await expect(note.locator('strong')).toHaveText('確認済み');
  await expect(note.getByRole('link', { name: '計画' })).toHaveAttribute('href', /plan.md/);
  await note.getByRole('link', { name: '計画' }).focus();
  await page.keyboard.press(' ');
  await expect(head).toHaveAttribute('aria-expanded', 'false');
  await row.locator('[data-working-model]').first().click();
  await expect(head).toHaveAttribute('aria-expanded', 'true');
  await expect(note.locator('ul > li')).toHaveCount(2);
  await note.getByRole('button', { name: /synthetic-notes.md/ }).click();
  await expect(head).toHaveAttribute('aria-expanded', 'true');
  await note.getByRole('link', { name: '計画' }).click();
  await expect(page).toHaveURL(/view=T\d+%2Fplan\.md/);
});
