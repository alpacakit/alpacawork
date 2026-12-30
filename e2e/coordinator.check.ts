
import { coordinatorMessage, coordinatorCompleted } from './coordinator-completion.ts';
import { stringify } from 'yaml';
import { writeFixtureConfig } from './fixture-writes.ts';
import { fixtureAgentSetting, installAgentStub } from '../tests/helpers/agent-stub.ts';
import { test, expect, open, openCoordinator } from './fixtures.ts';

const fake = new URL('../tests/fixtures/fake-coordinator-agent.mjs', import.meta.url).pathname;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==', 'base64');

test.use({ isolated: true });
/** The isolated coordinator is the claude adapter run through a local stub (never a provider CLI): it reports its launch. */
const fakeCoordinator = (runtime: { root: string }, rows?: Record<string, string[]>, input?: Record<string, string>) => {
  installAgentStub(runtime.root, 'claude', [process.execPath, fake]);
  const setting = fixtureAgentSetting('claude');
  if (rows) Object.assign(setting.params, rows);
  writeFixtureConfig(runtime.root, stringify({ agents: { fake: setting, codex: fixtureAgentSetting('codex') } }, { lineWidth: 0 }),
    { tasks: [{ agent: 'fake', values: {} }], coordinator: input ? [{ agent: 'fake', values: input }] : [] });
};

// On a phone: the AI stands in the send row, and the settings open over the coordinator's sheet.
test.describe('phone', () => {
  test.use({ viewport: { width: 412, height: 846 }, hasTouch: true, isMobile: true });
  test('the input shows the AI its messages run on, offers no menu, and opens the settings onto that AI (phone)', async ({ page, runtime }) => {
    test.setTimeout(120_000);
    // The fake agent reports the --model and --effort it was launched with.
    fakeCoordinator(runtime, { model: ['opus', 'fable'], effort: ['high', 'low'] }, { model: 'opus', effort: 'low' });
    await open(page, runtime);
    await openCoordinator(page);
    const card = page.locator('[data-coordinator-card], [data-coordinator-panel]');
    await expect(card.getByRole('button', { name: 'Attach', exact: true })).toBeEnabled();
    const shown = card.locator('[data-coordinator-status]');
    await expect(shown).toHaveText('opus(low)');
    await expect(page.locator('[data-agent-picker]')).toHaveCount(0);
    // A message runs on what it shows.
    await card.getByRole('textbox', { name: 'Message the coordinator' }).fill('Say how you were launched');
    await card.locator('[data-ask-send]').click();
    await expect(card.locator('[data-coordinator-turn]').last()).toHaveAttribute('data-coordinator-turn', 'succeeded');
    expect(JSON.parse((await card.locator('[data-coordinator-turn]').last().locator('[data-ask-answer]').textContent())!).args).toEqual(['opus', 'low']);
    await shown.tap();
    await page.locator('[data-coordinator-settings]').click();
    const heading = page.getByRole('heading', { name: 'Coordinator', exact: true });
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport();
  });
});

test('the pinned coordinator card sends, resumes, attaches an image and starts over after clear', async ({ page, runtime }) => {
  test.setTimeout(120_000);
    fakeCoordinator(runtime);
    await open(page, runtime);
    await openCoordinator(page);
    const card = page.locator('[data-coordinator-card], [data-coordinator-panel]');
    await expect(page.locator('[data-coordinator-panel]')).toBeVisible();
    if (await page.getByRole('button', { name: 'Reconnect' }).isVisible())
      await page.getByRole('button', { name: 'Reconnect' }).click();
    await expect(card.getByRole('button', { name: 'Attach', exact: true })).toBeEnabled();
    const input = card.getByRole('textbox', { name: 'Message the coordinator' });
    await input.fill('First question');
    await card.locator('input[type=file]').setInputFiles({ name: 'sample.png', mimeType: 'image/png', buffer: PNG });
    await expect(card.locator('[data-attachment-state=saved]')).toHaveCount(1);
    await input.press('Meta+Enter');
    await expect(card.locator('[data-ask-answer]')).toHaveCount(1);
    const first = JSON.parse((await card.locator('[data-ask-answer]').first().textContent())!);
    expect(first.mode).toBe('start'); expect(first.imageBytes).toBe(PNG.length);
    await input.fill('Follow-up question');
    const followUp = coordinatorMessage(page);
    await card.locator('[data-ask-send]').click();
    const completed = await coordinatorCompleted(page, runtime, await followUp);
    await expect(card.locator(`[data-coordinator-message="${completed.id}"] [data-ask-answer]`)).toBeVisible();
    const second = JSON.parse(completed.answer!);
    expect(second.mode).toBe('resume'); expect(second.session).toBe(first.session);
    await card.locator('[data-coordinator-status]').click();
    const clear = page.locator('[data-coordinator-clear]');
    await clear.click();
    await expect(clear).toHaveAttribute('data-asking', 'true');
    // Empty answers also occur while the old conversation is withdrawn. They do not certify the new editor.
    let releaseClear!: () => void, replyReady = false;
    const clearGate = new Promise<void>(resolve => { releaseClear = resolve; });
    await page.route('**/api/coordinator/clear', async route => {
      const response = await route.fetch(); replyReady = true; await clearGate; await route.fulfill({ response });
    });
    await page.route('**/api/coordinator', async route => {
      if (route.request().method() === 'GET') await clearGate;
      await route.continue();
    });
    try {
      await clear.click();
      await expect.poll(() => replyReady).toBe(true);
      await expect(card.locator('[data-ask-answer]')).toHaveCount(0);
      await expect(input).toHaveAttribute('contenteditable', 'false');
    } finally { releaseClear(); }
    await expect(input).toHaveAttribute('contenteditable', 'true');
    await input.fill('New conversation');
    await card.locator('[data-ask-send]').click();
    await expect(card.locator('[data-ask-answer]')).toHaveCount(1);
    const third = JSON.parse((await card.locator('[data-ask-answer]').first().textContent())!);
    expect(third.mode).toBe('start'); expect(third.session).not.toBe(first.session);
});

