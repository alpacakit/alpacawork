import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import type { Page } from '@playwright/test';
import { commandPost } from './command-post.ts';
import { SAMPLE_PROJECT } from './fixture/sample.ts';
import { writeFixtureConfig } from './fixture-writes.ts';
import { fixtureAgentSetting, installAgentStub } from '../tests/helpers/agent-stub.ts';
import { test, expect, open, openCoordinator } from './fixtures.ts';

// The agent is the claude adapter run through a local stub on the test's own PATH: it reports the --model it was given.
const fake = new URL('../tests/fixtures/fake-coordinator-agent.mjs', import.meta.url).pathname;
test.use({ isolated: true, viewport: { width: 1280, height: 720 } });

async function openAgent(page: Page) {
  await page.locator('[data-project-trigger]').click();
  await page.locator('[data-bar-menu-settings]').click();
  await page.getByRole('tab', { name: 'AI', exact: true }).click();
  await page.getByRole('button', { name: 'Expand fake' }).click();
  return page.locator('[data-agent-name="fake"]');
}
const save = (page: Page) => page.locator('[data-settings-foot]:visible').getByRole('button', { name: 'Save', exact: true });
const saved = (page: Page) => expect(page.locator('[data-settings-foot]').getByRole('status')).toHaveText('Saved');
const savedAgent = (root: string) => parse(readFileSync(join(root, 'config.yaml'), 'utf8')).agents.fake;

test('a model added in the settings is kept, offered when asking, and given to the agent; restoring edited launch options asks first', async ({ page, runtime }) => {
  test.setTimeout(120_000);
  installAgentStub(runtime.root, 'claude', [process.execPath, fake]);
  writeFixtureConfig(runtime.root, stringify({
    agents: { claude: { enabled: false }, fake: fixtureAgentSetting('claude'), pi: { enabled: false },
      codex: { enabled: false }, copilot: { enabled: false } },
  }, { lineWidth: 0, aliasDuplicateObjects: false }),
  { tasks: [{ agent: 'fake', values: {} }], coordinator: [{ agent: 'fake', values: {} }] });
  await open(page, runtime);

  // A model the adapter does not know is the person's to add: saved, and there after the screen is read again.
  let agent = await openAgent(page);
  const agy = () => page.locator('[data-agent-name="agy"]').getByRole('switch');
  await expect(agy()).not.toBeChecked();
  const cards = page.getByRole('region', { name: 'Settings', exact: true }).locator('[data-agent-name]');
  const standard = ['claude', 'codex', 'agy', 'grok', 'copilot', 'pi', 'opencode'];
  await expect.poll(() => cards.evaluateAll(items => items.map(item => item.getAttribute('data-agent-name'))))
    .toEqual([...standard, 'fake']);
  for (const name of standard.slice(2)) {
    const toggle = page.locator(`[data-agent-name="${name}"]`).getByRole('switch');
    await expect(toggle).not.toBeChecked();
    await toggle.click();
  }
  await save(page).click();
  await saved(page);
  await page.getByRole('tab', { name: 'Models' }).click();
  await page.getByRole('button', { name: 'Edit “Default”', exact: true }).click();
  // Agents turned on take over after the order's own rows, without being written into it.
  const stack = page.locator('[data-ai-stack="tasks"]');
  await expect(stack.locator('[data-ai-stack-row]')).toHaveCount(1);
  await expect.poll(() => stack.locator('[data-trail-agent]').evaluateAll(items => items.map(item => item.getAttribute('data-trail-agent'))))
    .toEqual(['agy', 'grok', 'copilot', 'pi', 'opencode']);
  await page.reload();
  agent = await openAgent(page);
  await agy().click();
  await expect(agy()).not.toBeChecked();
  const models = agent.getByRole('textbox', { name: 'Available values for model' });
  await models.fill(`${await models.inputValue()}, my-model`);
  await save(page).click();
  await saved(page);
  await page.reload();
  agent = await openAgent(page);
  await expect(agent.getByRole('textbox', { name: 'Available values for model' })).toHaveValue(/, my-model$/);
  // It is offered for the input's AI, and the launch carries it.
  await page.getByRole('tab', { name: 'Models' }).click();
  const unchanged = page.getByRole('button', { name: 'Edit “Default”', exact: true });
  const available = await unchanged.innerText();
  // The Models tab's bar stands only while there is something to save, or a save just made.
  await expect(save(page)).toBeHidden();
  await page.getByRole('button', { name: 'Edit “Coordinator AI”', exact: true }).click();
  await page.locator('[data-ai-stack="coordinator"]').getByLabel('Primary: Model').selectOption('my-model');
  await expect(unchanged).toHaveText(available, { useInnerText: true });
  await save(page).click();
  await saved(page);
  await page.keyboard.press('Escape');
  await openCoordinator(page);
  const card = page.locator('[data-coordinator-card], [data-coordinator-panel]');
  await expect(card.locator('[data-coordinator-status]')).toContainText('my-model');
  await card.getByRole('textbox', { name: 'Message the coordinator' }).fill('Use the added model');
  await card.locator('[data-ask-send]').click();
  await expect(card.locator('[data-coordinator-turn]').last()).toHaveAttribute('data-coordinator-turn', 'succeeded');
  const answer = JSON.parse((await card.locator('[data-coordinator-turn]').last().locator('[data-ask-answer]').textContent())!);
  expect(answer.args[0]).toBe('my-model');

  // Edited launch options go back to the defaults only once the person confirms; cancelling keeps the edit.
  await page.reload();
  agent = await openAgent(page);
  await agent.getByRole('button', { name: 'Edit in advanced settings' }).click();
  const start = agent.getByRole('textbox', { name: 'New conversation' });
  await start.fill(`${await start.inputValue()} --verbose`);
  await save(page).click();
  await saved(page);
  expect(savedAgent(runtime.root).options.start).toMatch(/ --verbose$/);
  const ask = page.getByRole('dialog', { name: 'Restore default launch options for fake?' });
  await agent.getByRole('button', { name: 'Restore defaults' }).click();
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(start).toHaveValue(/ --verbose$/);
  await agent.getByRole('button', { name: 'Restore defaults' }).click();
  await ask.getByRole('button', { name: 'Restore defaults' }).click();
  await expect(agent.getByRole('button', { name: 'Edit in advanced settings' })).toBeVisible();
  await save(page).click();
  await saved(page);
  expect(savedAgent(runtime.root).options).toBeUndefined();

  // Adding is offered beside the section's heading: the form picks the kind by its logo and name, and closed, the
  // focus is back on the button that opened it.
  const fromHeading = page.getByRole('button', { name: 'Add agent', exact: true });
  await fromHeading.click();
  const form = page.getByRole('dialog', { name: 'Add agent', exact: true });
  await form.getByRole('button', { name: 'Codex', exact: true }).click();
  await form.getByRole('textbox', { name: 'Name' }).fill('codex-review');
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.locator('[data-agent-name="codex-review"]')).toBeVisible();
  await expect(fromHeading).toBeFocused();
});

test.describe('AI stack controls on a phone', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test('short choices share a line and a long model fits at a narrower width', async ({ page, runtime }) => {
    const longModel = 'example-provider/long-reasoning-model-preview-2026-12';
    writeFixtureConfig(runtime.root, stringify({
      agents: {
        claude: { enabled: false },
        pi: { enabled: true },
        codex: { enabled: true, params: { model: ['gpt-6.3-astra', longModel] } },
      },
    }), {
      tasks: [{ agent: 'pi', values: {} }, { agent: 'codex', values: { model: 'gpt-6.3-astra' } }],
      coordinator: [{ agent: 'codex', values: { model: longModel } }],
    });
    await open(page, runtime);
    await page.keyboard.press('Control+,');
    await page.getByRole('tab', { name: 'Models' }).click();
    await page.getByRole('button', { name: 'Edit “Default”', exact: true }).click();

    const pi = page.locator('[data-ai-stack="tasks"] [data-ai-stack-row="pi"]');
    const agent = pi.getByLabel('Primary: Agent');
    await expect(agent).toHaveValue('pi');
    // Nothing in the opened order may make the window itself scroll: its title and tabs would leave the screen.
    expect(await page.locator('[data-slot=dialog-content]').evaluate(el => el.scrollHeight - el.clientHeight)).toBe(0);
    const [agentBox, effortBox] = await Promise.all([
      pi.locator('label').filter({ has: page.getByLabel('Primary: Agent') }).boundingBox(),
      pi.locator('label').filter({ has: page.getByLabel('Primary: Effort') }).boundingBox(),
    ]);
    expect(agentBox!.y).toBeCloseTo(effortBox!.y, 0);
    // What a finger presses is the select laid over the box, which reaches past the box's face.
    expect((await pi.getByLabel('Primary: Effort').boundingBox())!.height).toBeGreaterThanOrEqual(44);

    await page.setViewportSize({ width: 320, height: 844 });
    await page.getByRole('button', { name: 'Edit “Coordinator AI”', exact: true }).click();
    const row = page.locator('[data-ai-stack="coordinator"] [data-ai-stack-row="codex"]');
    const model = row.getByLabel('Primary: Model');
    const choice = row.locator('[data-ai-stack-choice="model"]');
    await expect(choice.getByText(longModel, { exact: true }).filter({ visible: true })).toBeVisible();
    await choice.scrollIntoViewIfNeeded();
    const box = (await choice.boundingBox())!;
    expect(box.height).toBeGreaterThan(44);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    await page.touchscreen.tap(box.x + box.width - 8, box.y + box.height / 2);
    await expect(model).toBeFocused();
    await model.selectOption('gpt-6.3-astra');
    await expect(choice.getByText('gpt-6.3-astra', { exact: true }).filter({ visible: true })).toBeVisible();
    // A choice that cannot be used (while saving) dims its box and keeps the select unseen, so its words are not drawn twice.
    await model.evaluate((select: HTMLSelectElement) => { select.disabled = true; });
    await expect(model).toHaveCSS('opacity', '0');
    await expect(choice).toHaveCSS('opacity', '0.5');
  });
});

test('model order values start in one column across work row depths', async ({ page, runtime }) => {
  const astra = { agent: 'codex', values: { model: 'gpt-6.3-astra', effort: 'medium' } };
  writeFixtureConfig(runtime.root, stringify({
    agents: { codex: fixtureAgentSetting('codex'), claude: { enabled: false } },
  }), { tasks: [astra], coordinator: [astra] });

  const rules = runtime.origin + '/api/commands/model/rules';
  const { editor } = await (await page.request.get(rules + '/list?editor=settings')).json();
  const work: string = editor.nextWork;
  const saved = await commandPost(page.request, rules + '/set', { data: { changes: [{
    key: { kind: 'row', project: null, work },
    expectedVersion: 0, expectedActiveVersion: null, reason: 'Set up a nested work row',
    content: { name: 'Design review', description: '', parent: 'W2', deleted: false },
  }, {
    key: { kind: 'order', project: null, coordinator: false, work, target: null },
    expectedVersion: 0, expectedActiveVersion: null, reason: 'Set up a nested model order',
    content: { prefix: [astra] },
  }] } });
  expect(saved.ok(), await saved.text()).toBe(true);

  await open(page, runtime, '?agent=1');
  await page.keyboard.press('Control+,');
  await page.getByRole('tab', { name: 'Models', exact: true }).click();
  const model = (row: string) => page.getByRole('button', { name: `Edit “${row}”`, exact: true })
    .locator('[data-agent-name]');
  const child = model('Design review');
  await expect(child).toHaveText('gpt-6.3-astra');
  await page.evaluate(() => document.fonts.ready);

  for (const width of [1280, 520]) {
    await page.setViewportSize({ width, height: 900 });
    const start = await model('Default').evaluate(el => el.getBoundingClientRect().x);
    const title = await child.evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const bounds = el.getBoundingClientRect();
      return { x: bounds.x, fits: [...range.getClientRects()].every(rect => rect.right <= bounds.right + 1) };
    });
    expect(title.x).toBeCloseTo(start, 1);
    expect(title.fits).toBe(true);
  }
});

test('a cleared project model order takes the space of the closed row, also when the inherited order wraps', async ({ page, runtime }) => {
  const model = (name: string) => ({ agent: 'codex', values: { model: name, effort: 'medium' } });
  const astra = model('gpt-6.3-astra');
  writeFixtureConfig(runtime.root, stringify({
    agents: { codex: fixtureAgentSetting('codex'), claude: { enabled: false } },
  }), { tasks: [astra], coordinator: [astra] });

  const rules = runtime.origin + '/api/commands/model/rules';
  const { editor } = await (await page.request.get(rules + '/list?editor=settings')).json();
  const work: string = editor.nextWork;
  const following = `W${Number(work.slice(1)) + 1}`;
  const project = SAMPLE_PROJECT.id;
  const stamp = { expectedVersion: 0, expectedActiveVersion: null };
  const saved = await commandPost(page.request, rules + '/set', { data: { changes: [
    { ...stamp, key: { kind: 'row', project: null, work },
      content: { name: 'Draft', description: '', parent: 'W2', deleted: false } },
    { ...stamp, key: { kind: 'row', project: null, work: following },
      content: { name: 'Revise', description: '', parent: 'W2', deleted: false } },
    { ...stamp, key: { kind: 'order', project: null, work, coordinator: false, target: null },
      content: { prefix: [astra, model('gpt-6.2-sol'), model('gpt-6.1-terra'), model('gpt-6-luna')] } },
    { ...stamp, key: { kind: 'order', project, work, coordinator: false, target: null }, content: { prefix: [astra] } },
  ] } });
  expect(saved.ok(), await saved.text()).toBe(true);

  await page.setViewportSize({ width: 390, height: 900 });
  await open(page, runtime, '?agent=1');
  await page.keyboard.press('Control+,');
  await page.getByRole('tab', { name: 'Models', exact: true }).click();
  await page.getByLabel('Settings scope').selectOption(project);
  const clear = page.getByRole('button', { name: 'Clear custom order for “Draft”' });
  const next = page.getByRole('heading', { level: 3, name: 'Revise', exact: true });
  const order = page.getByRole('button', { name: 'Edit “Draft”', exact: true });
  await order.scrollIntoViewIfNeeded();
  await page.evaluate(() => document.fonts.ready);
  const position = () => next.evaluate(el => el.getBoundingClientRect().top -
    el.closest('.\\@container\\/model-table')!.getBoundingClientRect().top);
  const before = await position();
  await order.click();
  await clear.click();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeFocused();
  expect(await position()).toBe(before);
});
