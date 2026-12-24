/** Real server + canonical dependency commands + synthetic/inert fixtures, at the selected proposal width. */
import { test as base, expect } from './fixtures.ts';
import { dependencyDisplay } from '../tests/dependency-display.fixture.ts';
import { startServer } from './fixture/server.ts';
import { withRuntimeEvidence } from './failure-evidence.ts';

type Scene = Awaited<ReturnType<typeof dependencyDisplay>> & { origin: string };
const test = base.extend<{ dependencies: Scene }>({
  dependencies: async ({}, use, info) => {
    const cleanup: (() => void)[] = [];
    const scene = await dependencyDisplay({ after: fn => cleanup.push(fn) });
    const server = await startServer(scene.f.root, 0);
    const runtime = { root: scene.f.root, origin: new URL(server.url).origin };
    const expiry = setTimeout(() => void server.close(), 120_000); expiry.unref();
    await withRuntimeEvidence(runtime, info, () => use({ ...scene, origin: runtime.origin }), [
      { name: 'stop', run: async () => { clearTimeout(expiry); await server.close(); } },
      ...cleanup.reverse().map((dispose, index) => ({ name: `dispose-${index}`, run: async () => { dispose(); } })),
    ]);
  },
  runtime: async ({ dependencies }, use) => use({ root: dependencies.f.root, origin: dependencies.origin }),
});

for (const width of [1440]) test.describe(`dependency display at ${width}px`, () => {
  test.use({ locale: 'ja-JP', viewport: { width, height: width === 1440 ? 900 : 844 } });
  test('Overview lists every waiting follower and opens one as a shared task tab', async ({ page, runtime, dependencies: s }) => {
    const target = s.cleared.id, others: string[] = [];
    for (let i = 0; i < 22; i++) others.push(await s.f.plan(`スクロール確認 ${i + 1}`));
    const set = async (task: string, after: string[]) => s.f.commands.dependencies({ task, after, expectedTaskHash: (await s.f.get(task)).hash });
    for (const id of others) await set(id, [target]);
    await page.goto(`${runtime.origin}/?agent=1&face=analysis&task=${target}`);
    const desk = page.locator('[data-desk-slot="right.top"]');
    await expect(desk.locator(`[data-desk-tab="task:${target}"]`)).toBeVisible();
    await desk.locator("[data-reader-overview-button]").click();
    // The overview opens in the middle column, beside the Task's own tab on the right.
    const middle = page.locator("[data-desk-slot]").filter({ has: page.locator('[data-desk-tab="task-overview"]') });
    await expect(middle.locator('[data-desk-tab="task-overview"]').getByRole("tab")).toHaveAttribute("aria-selected", "true");
    const card = middle.locator('[data-desk-body] [data-inbox-widget="dependencies"]');
    await expect(card).toBeVisible();
    await card.locator("[data-widget-more]").click();
    const rows = card.locator("[data-inbox-scan-row]");
    await expect(rows).toHaveCount(22);
    await rows.first().click();
    await expect(page).toHaveURL(url => url.searchParams.get("task") === others[0]);
    await expect(desk.locator(`[data-desk-tab="task:${others[0]}"]`).getByRole("tab")).toHaveAttribute("aria-selected", "true");
  });
});
