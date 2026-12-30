import { ControlStore } from '@alpacawork/db';
import { ModelRules } from '@alpacawork/backend/test-dist/control/model-rules.js';
import { readAgentsSettings } from '@alpacawork/backend/test-dist/agents-settings.js';
import { writeFixtureAgentConfig } from '../../../tests/helpers/model-rules-fixture.ts';
import { afterEach, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { i18n } from '@alpacawork/i18n';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { modelRulesSetInput, type AgentAvailability, type AiStackPrefix, type ModelRuleEdit } from '@alpacawork/contract';
import { configSetInput } from '@alpacawork/contract/config-yaml';
import { randomUUID } from 'node:crypto';
import { fixtureAgentSetting, installAgentStub } from '../../../tests/helpers/agent-stub.ts';
import { initializeControlFixture } from '../../../tests/helpers/control-fixture.ts';
import { readServerSettings, saveServerSettings } from '@alpacawork/backend/test-dist/server-settings.js';
import { readControlEnvironment } from '@alpacawork/backend/test-dist/control/tree.js';
import { CoordinatorConversation } from '@alpacawork/backend/test-dist/coordinator/conversation.js';
import { RunStore } from '@alpacawork/runs';
import { readServerAgents } from '../src/features/panels/server-agent-draft';
import { firstAgentOf, startAgents, usableAgents } from '../src/features/setup/rules';
import { setupDraft, setupSave } from '../src/features/setup/save';
import { AgentsStep } from '../src/features/setup/AgentsStep';
import { TestWorkspace } from './fixtures';
import { answer, refusal, setupForms } from './forms-fixture';

setupForms();

const roots: string[] = [];
// The fixture points PATH at its stub agents: each test gets the PATH it started with back.
const path = process.env.PATH;
afterEach(() => {
  process.env.PATH = path;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const ready: AgentAvailability = { command: '/bin/x', version: null, candidates: [], status: 'ready', nextAction: null, issue: null };

/**
 * A test-only workspace whose agents are listed claude (offering a low effort), then codex (not offering one). The saved
 * tasks' stack starts on claude unless another order is given, or is absent when the order is null; the input's is absent.
 */
async function workspace(order: readonly ('claude' | 'codex')[] | null = ['claude', 'codex'], codexOn = true) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'alpacawork-setup-stack-')));
  roots.push(root);
  initializeControlFixture(root);
  installAgentStub(root, 'alpacawork-agent');
  const claude = fixtureAgentSetting('claude'), codex = fixtureAgentSetting('codex');
  claude.params = { ...claude.params, model: ['fable', 'opus'], effort: ['high', 'medium', 'low'] };
  codex.params = { ...codex.params, model: ['gpt-6.2-sol'], effort: ['high'], fast: ['-'] };
  const tasks: AiStackPrefix | undefined = order?.map(agent => {
    const values: Record<string, string | null> = agent === 'claude'
      ? { model: 'opus', effort: 'high' }
      : { model: 'gpt-6.2-sol', effort: 'high', fast: null };
    return { agent, values };
  });
  writeFixtureAgentConfig(join(root, 'config.yaml'), { limits: { parallel: 4 }, agents: { claude, codex: { ...codex, enabled: codexOn } } }, { tasks });
  return root;
}

function saveRoots(root: string, changes: ModelRuleEdit[], reason: string) {
  const settings = readAgentsSettings(root);
  if (!settings.ok) throw settings.error;
  const store = new ControlStore(root, { busyTimeoutMs: 1_000 });
  try { return store.write(db => new ModelRules(db, settings.config).set(changes, { actor: 'human', caller: { kind: 'human' }, reason })); }
  finally { store.close(); }
}

/**
 * Leaves the setup's agents step with these switches and this first AI through the real config/set save. Answers the
 * saved tasks' stack, the input's stack, the first choice a placement offers, and the agent and values the first message
 * of a new conversation is admitted with.
 */
async function leaveSetup(root: string, on: Record<string, boolean>, picked: string | null) {
  const loaded = await readServerSettings(root);
  const drafts = readServerAgents(loaded.agentsText);
  if (!loaded.hash || !drafts.ok) throw new Error('unreadable');
  const rows = startAgents(drafts.value.agents, { availability: { claude: ready, codex: ready } }, false);
  const first = firstAgentOf(usableAgents(rows, on), picked, loaded.aiStack.filter(row => row !== 'stop'));
  const saving = setupSave(setupDraft(loaded, drafts.value, rows, on, first), loaded.hash, 'Pick the preferred agent');
  if (saving.config) await saveServerSettings(root, configSetInput.parse({ config: saving.config.yaml,
    agents: saving.config.agents, expectedConfigHash: saving.config.expected }));
  if (saving.roots) saveRoots(root, saving.roots.changes, saving.roots.reason);
  const saved = await readServerSettings(root);
  const stack = saved.aiStack.flatMap(row => row === 'stop' ? [] : [row.agent]);
  const coordinator = saved.coordinatorAiStack;
  const offered = readControlEnvironment(root).profiles[0]?.key ?? null;
  if (!first) return { stack, coordinator, offered, admitted: null };
  const conversation = new CoordinatorConversation(root), message = randomUUID();
  conversation.ask({ id: message, conversationId: conversation.read().id, text: 'Plan the next meeting.', attachments: [] });
  const store = RunStore.openReadable(root, { busyTimeoutMs: 3000 })!;
  try {
    const run = store.read().find(run => run.requestId === message);
    return { stack, coordinator, offered, admitted: run ? { agent: run.agent, values: run.launch.values } : null };
  }
  finally { store.close(); }
}

const codexRow = { agent: 'codex', values: { model: 'gpt-6.2-sol', effort: 'high', fast: null } };

test('the first AI chosen in setup is row 1 of the tasks\' stack and the agent a new conversation is admitted to', async () => {
  // With its own order unset, the coordinator inherits the saved default order.
  expect(await leaveSetup(await workspace(), { claude: true, codex: true }, 'codex'))
    .toEqual({ stack: ['codex', 'claude'], coordinator: [], offered: 'codex', admitted: codexRow });
  // Switching off the old first one leaves its saved choices dormant.
  expect(await leaveSetup(await workspace(), { claude: false, codex: true }, 'codex'))
    .toMatchObject({ stack: ['codex', 'claude'], coordinator: [], offered: 'codex', admitted: { agent: 'codex' } });
  // No agent is offered while all profiles are switched off.
  expect(await leaveSetup(await workspace(), { claude: false, codex: false }, null)).toEqual({ stack: ['claude', 'codex'], coordinator: [], offered: null, admitted: null });
});

test('setup adds to a default that names agents only the ones it switches on', async () => {
  // Codex was enabled and left out of the default: it stays out.
  expect(await leaveSetup(await workspace(['claude']), { claude: true, codex: true }, 'claude')).toMatchObject({ stack: ['claude'] });
  // Codex was switched off: turning it on puts it after the ones already named.
  expect(await leaveSetup(await workspace(['claude'], false), { claude: true, codex: true }, 'claude')).toMatchObject({ stack: ['claude', 'codex'] });
});

test("the first message takes the saved default model at low effort when the coordinator order is unset", async () => {
  const root = await workspace(null);
  const left = await leaveSetup(root, { claude: true, codex: true }, 'claude');
  expect(left.stack).toEqual(['claude', 'codex']);
  expect(left.coordinator).toEqual([]);
  expect(left.admitted).toMatchObject({ agent: 'claude', values: { model: 'fable', effort: 'low' } });
});

test.each([
  { refused: 'AI order', notice: 'settings.server.configSaved', detail: 'settings.server.rootsFailed' },
  { refused: 'config', notice: 'settings.server.rootsSaved', detail: 'settings.server.configFailed' },
] as const)('setup shows one partial save message when the $refused write is refused', async ({ refused, notice, detail }) => {
  const root = await workspace();
  const settings = await readServerSettings(root);
  const paths: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const path = new URL(String(url), window.location.href).pathname;
    if (path === '/api/commands/config/get') return answer(await readServerSettings(root));
    if (path === '/api/commands/config/inspect') return answer({
      ...await readServerSettings(root), availability: { claude: ready, codex: ready },
    });
    if (path === '/api/telemetry/status') return answer({ state: 'blocked', blockedBy: 'test', digest: null, id: null });
    paths.push(path);
    const input: unknown = JSON.parse(String(init?.body));
    if (path === '/api/commands/config/set')
      return refused === 'config' ? refusal(409) : answer(await saveServerSettings(root, configSetInput.parse(input)));
    if (path === '/api/commands/model/rules/set') {
      const { changes, reason } = modelRulesSetInput.parse(input);
      expect(reason).toBe('');
      return refused === 'AI order' ? refusal(409) : answer(saveRoots(root, changes!, reason!));
    }
    throw new Error(`Unexpected setup request: ${path}`);
  });
  const onNext = vi.fn();
  const { container } = render(<TestWorkspace><AgentsStep onNext={onNext} /></TestWorkspace>);
  const next = await waitFor(() => {
    const button = container.querySelector<HTMLButtonElement>('[data-setup-next]');
    expect(button?.disabled).toBe(false);
    return button!;
  });
  fireEvent.click(screen.getByRole('radio', { name: 'Codex' }));
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Change reason (optional)' }).value).toBe('');
  expect(next.disabled).toBe(false);
  fireEvent.click(next);

  const t = i18n.getFixedT(null, 'panels');
  const alert = within(await screen.findByRole('alert'));
  expect(alert.getByText(t(notice)).textContent).toBe(t(notice));
  expect(alert.queryByText(t(detail))).toBeNull();
  expect(paths).toEqual(['/api/commands/config/set', '/api/commands/model/rules/set']);
  const saved = await readServerSettings(root);
  expect(saved.hash === settings.hash).toBe(refused === 'config');
  expect(saved.aiStack[0]).toMatchObject({ agent: refused === 'config' ? 'codex' : 'claude' });
  expect(onNext).not.toHaveBeenCalled();
});
