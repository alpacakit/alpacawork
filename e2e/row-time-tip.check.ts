import { projectRows } from './fixture/list-rows.ts';
import { patchTask } from './fixture/task-state.ts';
import { readOnlyTest, expect, open } from "./fixtures.ts";

const test = readOnlyTest(root => {
  projectRows(root, ['T117']);
  patchTask(root, 'T117', { state: 'held', logs: [{ id: 'Lrow-time-held', kind: 'reported',
    at: '2026-09-25T12:00:00+09:00', actor: { kind: 'human' }, fromState: 'todo', toState: 'held', title: 'Review later', description: null }] });
});

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

// The time and title on a task row are separate presses.
test("a row's time opens its words, and the title still opens the task", async ({ page, runtime }) => {
  await open(page, runtime);
  await page.locator('[data-inbox-mode-bar] [data-seg="other"]').tap();
  const time = page.locator('[data-row="T117"] button[data-row-status="since"]');
  await expect(time).toBeVisible();
  const list = await page.evaluate(() => location.pathname + location.search);
  const box = (await time.boundingBox())!;
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  const tip = page.locator("[data-time-tip]");
  await expect(tip).toBeVisible();
  expect(await page.evaluate(() => location.pathname + location.search)).toBe(list);
  await page.keyboard.press("Escape");
  await expect(tip).toHaveCount(0);
  await page.locator('[data-row="T117"] [data-read="T117"]').tap();
  await expect.poll(() => new URL(page.url()).searchParams.get("task")).toBe("T117");
  await expect(page.locator("[data-reader-task-id]")).toHaveText("T117");
  await expect(tip).toHaveCount(0);
});
