import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect, openAbout, openReference, settleMotion } from "./fixtures.ts";
import { patchTask, taskFolder } from "./fixture/task-state.ts";

test.use({ isolated: true });

test("at 390px a file link is pressed on its own line only", async ({ page, runtime }) => {
  for (const name of ["a.md", "b.md", "c.md"]) writeFileSync(join(taskFolder(runtime.root, "T113"), name), `${name}\n`);
  patchTask(runtime.root, "T113", { values: { notes: `- [AAAAAA](a.md)\n- [BBBBBB](b.md)\n- [External explanation](https://example.com/explanation)\n- [CCCCCC](c.md)\n\nPlace [AAAAAA](a.md) inside a paragraph followed by a long sentence that wraps onto the next line, then place [BBBBBB](b.md) after it.\n\n[This long file label wraps naturally with the surrounding sentence instead of forcing an early break or keeping the whole link on one line](c.md).\n\nThe version is [A long deliverable name that wraps with the sentence around it instead of standing as a box](deliverable:D12@1) here.` } });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${runtime.origin}/?task=T113`);
  await openAbout(page.locator("aside[data-reader-mode]"));
  // A phone's width shows the Context in the panel docked over the task.
  const body = page.locator('[data-phone-panel="context"]').locator("ul", { hasText: "AAAAAA" }).locator("..");
  await expect(body.locator("ul a", { hasText: "CCCCCC" })).toBeVisible();
  expect(await body.locator("[data-deliverable-reference]").evaluate(link => link.getClientRects().length), "a long deliverable name folds with its sentence").toBeGreaterThan(1);
  // A time note's lines, the closest the screen sets them.
  await body.evaluate(element => {
    element.style.fontSize = "13px";
    element.style.lineHeight = String(19.5 / 13);
  });
  // The top, middle and bottom of each link's letters press that link, not the one on the line next to it.
  const hits = await body.evaluate(element => [...element.querySelectorAll("ul a, p a")].flatMap(link => {
    link.scrollIntoView({ block: "center" });
    const range = document.createRange();
    range.selectNodeContents(link);
    return [...range.getClientRects()].filter(rect => rect.width > 0).map(letters => {
      const x = letters.left + Math.min(15, letters.width / 2);
      return { link: link.textContent, pressed: [2, letters.height / 2, letters.height - 2]
        .map(y => document.elementFromPoint(x, letters.top + y)?.closest("a")?.textContent ?? null) };
    });
  }));
  expect(hits.length, "the long link wraps across lines").toBeGreaterThan(7);
  for (const { link, pressed } of hits) expect(pressed, link!).toEqual([link, link, link]);
});

test("a bare address of this screen opens in the same tab without loading again, and Back returns", async ({ page, runtime }) => {
  patchTask(runtime.root, "T113", { values: { notes: `Search: ${runtime.origin}/?q=Invoice and related: ${runtime.origin}/?task=T111 and files: ${runtime.origin}/?task=T114&tab=files and prototype: https://other.test:10000/?agent=1` } });
  await page.goto(`${runtime.origin}/?task=T113`);
  await openAbout(page.locator("aside[data-reader-mode]"));
  await expect(page.locator('[data-task-reference="T111"]').filter({ hasText: /^T111$/ })).toBeVisible();
  await expect(page.getByRole("link", { name: "https://other.test:10000/?agent=1" })).toHaveAttribute("target", "_blank");
  await page.evaluate(() => { (window as unknown as { kept: boolean }).kept = true; });
  const before = page.url();
  await page.getByRole("link", { name: `${runtime.origin}/?q=Invoice` }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBe("Invoice");
  expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true);
  await page.goBack();
  await expect.poll(() => page.url()).toBe(before);
  expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true);
  const target = () => {
    const query = new URL(page.url()).searchParams;
    return [query.get("task"), query.get("tab")];
  };
  await openReference(page.locator('[data-task-reference="T111"]').filter({ hasText: /^T111$/ }));
  // The link names no tab, so the task opens at its History, not in the tab the link was read in.
  await expect.poll(target).toEqual(["T111", null]);
  await expect(page.locator('[data-task-about]:visible')).toHaveCount(0);
  await page.goBack();
  await expect.poll(() => page.url()).toBe(before);
  await openReference(page.locator('[data-task-reference="T114"]').filter({ hasText: /^T114$/ }));
  await expect.poll(target).toEqual(["T114", "files"]);
  await expect(page.locator('[data-widget-page="files"]')).toBeVisible();
  await page.goBack();
  await expect.poll(() => page.url()).toBe(before);
  await page.goForward();
  await expect.poll(target).toEqual(["T114", "files"]);
});


for (const screen of [{ width: 1440, phone: false }, { width: 390, phone: true }]) test.describe(`${screen.width}px reference card`, () => {
  test.use({ viewport: { width: screen.width, height: 900 }, hasTouch: screen.phone, isMobile: screen.phone });
  // Body and History share the card; one source is run at each width.
  for (const source of screen.phone ? ['History'] : ['body']) test(`${source}: hover or touch opens the shared card and its Open remains reachable`, async ({ page, runtime }) => {
    patchTask(runtime.root, 'T113', { values: { notes: 'Card reference: T111' } });
    if (source === 'History') patchTask(runtime.root, 'T113', { logs: [{ id: 'L680-reference', kind: 'reported',
      at: '2026-09-25T14:16:00+09:00', title: 'Card reference history', description: 'Related task: T111',
      actor: { kind: 'human' }, fromState: null, toState: null }] });
    await page.goto(`${runtime.origin}/?agent=1&task=T113`);
    if (source === 'body') await openAbout(page.locator('aside[data-reader-mode]'));
    else {
      await page.getByRole('button', { name: /Card reference history/ }).click();
      await settleMotion(page, page.locator('aside[data-reader-mode]'));
    }
    const reference = page.locator('[data-task-reference="T111"]').first();
    const card = page.getByRole('dialog', { name: 'T111', exact: true });
    await reference.hover();
    await page.clock.runFor(600);
    if (screen.phone) {
      await expect(card).toHaveCount(0);
      await reference.tap();
    }
    await expect(card).toBeVisible();
    await expect(page.locator('[data-task-peek]')).toHaveCount(0);
    await expect(card.locator('[data-task-card-open]')).toBeVisible();
    await expect(page.locator('aside header [data-reader-task-id]')).toHaveText('T113');
    if (!screen.phone) {
      const from = (await reference.boundingBox())!, to = (await card.boundingBox())!;
      const x = Math.max(to.x + 4, Math.min(from.x + from.width / 2, to.x + to.width - 4));
      const edge = to.y < from.y ? to.y + to.height : to.y;
      await page.mouse.move(x, (edge + (to.y < from.y ? from.y : from.y + from.height)) / 2, { steps: 10 });
      await page.clock.runFor(1000);
      await expect(card).toBeVisible();
      await card.locator('[data-task-card-open]').hover();
      await page.clock.runFor(1000);
      await expect(card).toBeVisible();
    }
    if (screen.phone) await card.locator('[data-task-card-open]').tap();
    else await card.locator('[data-task-card-open]').click();
    if (screen.phone) await expect(page.locator('aside header [data-reader-task-id]')).toHaveText('T111');
    // A computer opens it in the middle column.
    else await expect(page.locator('[data-desk-slot="center.top"]')).toContainText('T111');
    await expect(page).toHaveURL(url => url.searchParams.get('task') === 'T111');
    await expect(card).toHaveCount(0);
  });
});
