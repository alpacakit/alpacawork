import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test as base, expect, open, openCoordinator } from './fixtures.ts';
import { configureCoordinator, revealReplies } from './coordinator-fixture.ts';
import { installAgentStub } from '../tests/helpers/agent-stub.ts';
import { start } from './server.ts';
import { coordinatorSnapshotSchema } from '@alpacawork/contract/coordinator';

const test = base.extend({ runtime: async ({}, use) => {
  // A failed message is handed on to the other built-in AIs, so the last one (through the bridge) is a stub too.
  const fake = new URL('../tests/fixtures/fake-coordinator-agent.mjs', import.meta.url).pathname;
  const runtime = await start(undefined, root => {
    configureCoordinator(root);
    installAgentStub(root, 'alpacawork-agent', [process.execPath, fake, '--fixture-bridge']);
  });
  try { await use(runtime); } finally { await runtime.stop(); }
} });
test.use({ isolated: true, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test('failed coordinator keeps weekly reset, redacted general details and fallback through reload and retry', async ({ page, runtime }, info) => {
  await open(page, runtime, '?agent=1'); await openCoordinator(page);
  const field = page.locator('[data-coordinator-card] [data-one-input]');
  const send = page.locator('[data-coordinator-card] [data-ask-send]');
  for (const [message, words] of [['fail-general', 'Service unavailable.'], ['fail-exit', 'The agent exited before finishing']] as const) {
    await field.fill(message); await send.click();
    const failed = page.locator('[data-coordinator-turn=failed]').filter({ hasText: message });
    // Without a known cause, what the program said is behind a press.
    const details = failed.getByRole('button', { name: 'Error details', exact: true });
    if (message === 'fail-general') { await expect(failed).not.toContainText(words); await details.click(); }
    await expect(failed).toContainText(words);
    const alert = failed.getByRole('alert');
    await expect(alert).not.toContainText('sk-syntheticSecret123456');
    if (message === 'fail-general') await expect(alert).toContainText('[redacted]');
    await alert.scrollIntoViewIfNeeded();
    expect(await alert.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`${message}.png`) });
    const snapshot = coordinatorSnapshotSchema.parse(await (await page.request.get(runtime.origin + '/api/coordinator')).json());
    const last = snapshot.conversation.turns.at(-1)!;
    expect(last.status).toBe('failed');
    if (message === 'fail-exit') expect(last.failure).toBeUndefined();
    // On reload the latest failure is shown; earlier unread failures can be opened together.
    await page.reload(); await openCoordinator(page); await revealReplies(page);
    if (message === 'fail-general') await details.click();
    await expect(page.locator('[data-coordinator-turn=failed]').last()).toContainText(words);
  }
  // Retry the general failure using its actual control after repairing only the synthetic agent.
  writeFileSync(join(runtime.root, '.alpacawork/coordinator/.failure-repaired'), '');
  const general = page.locator('[data-coordinator-turn=failed]').filter({ hasText: 'fail-general' });
  // Earlier exchanges fold together on reopening; open them through the ordinary UI.
  if (!await general.count()) {
    await page.locator('[data-earlier-open]').click();
  }
  const toggle = general.locator('[data-exchange-toggle]');
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  await general.getByRole('button', { name: 'Send again', exact: true }).click();
  await expect(page.locator('[data-coordinator-turn=succeeded]').last()).toContainText('fail-general');
  await page.reload(); await openCoordinator(page); await revealReplies(page);
  await expect(page.locator('[data-coordinator-turn=succeeded]').last()).toContainText('fail-general');
  await page.screenshot({ path: info.outputPath('retry-success.png') });

  // An active weekly limit changes later launches, so exercise the handoff after the same-agent retry.
  await field.fill('fail-weekly'); await send.click();
  const weekly = page.locator('[data-coordinator-turn=failed]').filter({ hasText: 'fail-weekly' });
  const attempts = weekly.locator('[data-coordinator-attempts]');
  await expect(attempts.locator('[data-attempt=stopped]').first()).toContainText('the weekly usage limit');
  await expect(attempts.locator('[data-attempt=took-over]')).toContainText('codex');
  const snapshot = coordinatorSnapshotSchema.parse(await (await page.request.get(runtime.origin + '/api/coordinator')).json());
  const weeklyTurn = snapshot.conversation.turns.at(-1)!;
  expect(weeklyTurn.attempts?.[0]?.availability).toEqual({ cause: 'weekly_limit', resetsAt: '2100-11-08T11:00:00.000Z' });
  await page.reload(); await openCoordinator(page); await revealReplies(page);
  await expect(attempts.locator('[data-attempt=stopped]').first()).toContainText('the weekly usage limit');
  await expect(attempts.locator('[data-attempt=took-over]')).toContainText('codex');
  await page.screenshot({ path: info.outputPath('fail-weekly.png') });
});
