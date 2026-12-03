import { test, expect, open, settleMotion } from './fixtures.ts';
import { SAMPLE_NOW } from './fixture/sample.ts';
import { patchTask, seedQuestion } from './fixture/task-state.ts';

test.use({ isolated: true });

/**
 * An open History row says who it was between on its head, as it does closed, and the way to another Task it names is
 * one line under what it says: that Task's ID, without its title, followed as a reference, so Back opens the row it was
 * read in again.
 */
for (const [width, height] of [[1440, 900]] as const) {
  test(`an open row leads to the child it names by one way under its words, without the child's title, at ${width}px`, async ({ page, runtime }) => {
    // A child's question to this Task: what it asks stands in the parent's History, whatever it is doing.
    patchTask(runtime.root, 'T118', { values: { decide: [{ decide_kind: 'choose', decide_question: 'Which contrast should the child use?' }] } });
    const question = seedQuestion(runtime.root, 'T118', { to: 'parent', title: 'Which contrast should the child use?', description: 'State report', at: SAMPLE_NOW });
    await page.setViewportSize({ width, height });
    await open(page, runtime, '?agent=1&task=T11');
    // The child's own History holds the same record, and a reader stepped away from can stay drawn: read T11's.
    const reader = page.locator('aside[data-reader-mode]').filter({ has: page.locator('[data-input-view="T11"]') });
    const row = reader.locator(`[data-report-key="log:T118:${question}"]`);
    const head = row.locator('article > [data-record] > div > button[aria-expanded]');
    if (await head.getAttribute('aria-expanded') !== 'true') await head.click();
    await expect(head).toHaveAttribute('aria-expanded', 'true');
    await settleMotion(page);
    // Its head names the child where it did closed, and no line under the head says who again.
    await expect(head.locator('[data-row-ends] [data-row-end="child"] [data-row-task]')).toHaveText('T118');
    await expect(row.locator('[data-row-end]')).toHaveCount(await head.locator('[data-row-end]').count());
    const way = row.locator('[data-row-ways] [data-row-open][data-task-reference="T118"]');
    await expect(way).toHaveCount(1);
    const child = await page.evaluate(async () => (await (await fetch('/api/task/view?task=T118')).json()).task.title as string);
    await expect(way).toContainText('T118');
    await expect(way).not.toContainText(child);
    await expect(way).toHaveAttribute('aria-label', new RegExp(child.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    // No other part of the open row is a second way there.
    await expect(row.locator('[data-task-reference="T118"]')).toHaveCount(1);
    // A press follows the child; Back opens the row it was read in again.
    await way.click();
    await expect.poll(() => new URL(page.url()).searchParams.get('task')).toBe('T118');
    await page.goBack();
    await expect.poll(() => new URL(page.url()).searchParams.get('task')).toBe('T11');
    await expect(row.locator('article > [data-record] > div > button[aria-expanded]')).toHaveAttribute('aria-expanded', 'true');
  });
}
