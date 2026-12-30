import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import type { Page } from '@playwright/test';
import { writeFixtureConfig } from './fixture-writes.ts';
import { fixtureAgentSetting, installAgentStub } from '../tests/helpers/agent-stub.ts';
import { test, expect, open, openCoordinator, settleMotion } from './fixtures.ts';

// The agent is the claude adapter run through a local stub on the test's own PATH: it reports the --model it was given.
const fake = new URL('../tests/fixtures/fake-coordinator-agent.mjs', import.meta.url).pathname;
test.use({ isolated: true, viewport: { width: 1280, height: 720 } });

async function openAgent(page: Page) {
  await page.locator('[data-project-trigger]').click();
  await page.locator('[data-bar-menu-settings]').click();
  await page.getByRole('tab', { name: 'Agents', exact: true }).click();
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

  // The list waits for the first check of this PC, so what the check finds moves no row that was already drawn.
  let release!: () => void;
  const checked = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/commands/config/inspect', async route => { await checked; await route.continue(); }, { times: 1 });
  await page.locator('[data-project-trigger]').click();
  await page.locator('[data-bar-menu-settings]').click();
  await page.getByRole('tab', { name: 'Agents', exact: true }).click();
  const settings = page.getByRole('region', { name: 'Settings', exact: true });
  await expect(settings.locator('[data-skeleton="settingRows"]')).toBeVisible();
  await expect(settings.locator('[data-agent-name]')).toHaveCount(0);
  release();

  // A model the adapter does not know is the person's to add: saved, and there after the screen is read again.
  await page.getByRole('button', { name: 'Expand fake' }).click();
  let agent = page.locator('[data-agent-name="fake"]');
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
  await page.getByRole('tab', { name: 'Model assignment' }).click();
  await page.getByRole('button', { name: 'Edit "Default"', exact: true }).click();
  // Agents turned on take over after the order's own rows, without being written into it.
  const stack = page.locator('[data-ai-stack="tasks"]');
  await expect(stack.locator('[data-ai-stack-row]')).toHaveCount(1);
  await expect.poll(() => page.locator('[data-rule]:visible [data-trail-agent]').evaluateAll(items => items.map(item => item.getAttribute('data-trail-agent'))))
    .toEqual(['agy', 'grok', 'copilot', 'pi', 'opencode']);
  await page.reload();
  agent = await openAgent(page);
  await agy().click();
  await expect(agy()).not.toBeChecked();
  await agent.getByRole('textbox', { name: 'Add a model' }).fill('my-model');
  await agent.getByRole('button', { name: 'Add', exact: true }).click();
  await save(page).click();
  await saved(page);
  await page.reload();
  agent = await openAgent(page);
  await expect(agent.locator('[data-model]').last()).toHaveAttribute('data-model', 'my-model');
  // It is offered for the input's AI, and the launch carries it.
  await page.getByRole('tab', { name: 'Model assignment' }).click();
  const unchanged = page.getByRole('button', { name: 'Edit "Default"', exact: true });
  const available = await unchanged.innerText();
  // The ground under a pointed row keeps one room to its frame, and its corner is the frame's less that room.
  const pointed = page.locator('[data-model-order]:visible').first();
  await pointed.hover();
  const corner = await pointed.evaluate(element => {
    const frame = element.closest('[data-slot="setting-list"]')!, row = element.closest('.row-ground')!;
    const outer = frame.getBoundingClientRect(), box = row.getBoundingClientRect(), ground = getComputedStyle(row, '::after');
    return { painted: ground.backgroundColor !== 'rgba(0, 0, 0, 0)', side: box.left + parseFloat(ground.left) - outer.left, top: box.top + parseFloat(ground.top) - outer.top,
      radius: parseFloat(ground.borderTopLeftRadius), frame: parseFloat(getComputedStyle(frame).borderTopLeftRadius) };
  });
  expect(corner.painted).toBe(true);
  expect(corner.top).toBeCloseTo(corner.side, 0);
  expect(corner.radius).toBeCloseTo(corner.frame - corner.side, 0);
  // The Model assignment tab's bar stands at all times, and says so once everything is saved.
  await expect(save(page)).toBeDisabled();
  await page.getByRole('button', { name: 'Edit "Coordinator AI"', exact: true }).click();
  await page.locator('[data-ai-stack="coordinator"]').getByLabel('AI 1: Model').selectOption('my-model');
  await expect(unchanged).toHaveText(available, { useInnerText: true });
  await settleMotion(page);
  const body = page.locator('[data-settings-face-scroll]:visible');
  const position = await body.evaluate(element => {
    element.scrollTop = element.scrollHeight;
    return element.scrollTop;
  });
  await save(page).click();
  await saved(page);
  expect(await body.evaluate(element => element.scrollTop)).toBe(position);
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
  await agent.getByRole('button', { name: 'Launch settings' }).click();
  await agent.getByRole('button', { name: 'Edit', exact: true }).click();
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
  await expect(agent.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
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

  test('a long model fits at a narrow width and its box opens the choice', async ({ page, runtime }) => {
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
    await page.getByRole('tab', { name: 'Model assignment' }).click();
    await page.getByRole('button', { name: 'Edit "Default"', exact: true }).click();

    const pi = page.locator('[data-ai-stack="tasks"] [data-ai-stack-row="pi"]');
    const agent = pi.getByLabel('AI 1: Agent');
    await expect(agent).toHaveValue('pi');
    // Nothing in the opened order may make the window itself scroll: its title and tabs would leave the screen.
    expect(await page.locator('[data-settings-column]').evaluate(el => el.scrollHeight - el.clientHeight)).toBe(0);
    // What a finger presses is the select laid over the box, which reaches past the box's face.
    expect((await pi.getByLabel('AI 1: Effort').boundingBox())!.height).toBeGreaterThanOrEqual(44);

    await page.setViewportSize({ width: 320, height: 844 });
    await page.getByRole('button', { name: 'Edit "Coordinator AI"', exact: true }).click();
    // The order unfolds: what is pressed below is measured where it comes to rest.
    await settleMotion(page);
    const row = page.locator('[data-ai-stack="coordinator"] [data-ai-stack-row="codex"]');
    const model = row.getByLabel('AI 1: Model');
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
  });
});
