import { describe, expect, it, vi } from 'vitest';
import { Profiler } from 'react';
import { fireEvent, render, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { parse } from 'yaml';
import { DEFAULT_LIMITS } from '@alpacawork/contract';
import { AgentsStep } from '../src/features/setup/AgentsStep';
import type { AgentAvailability } from '@alpacawork/contract';
import { chosenAgents, firstAgentOf, startAgents, usableAgents } from '../src/features/setup/rules';
import type { AgentDraft } from '../src/features/panels/agent-settings-draft';

// The step's reads, as the server answers them: each read is the same object from render to render, as a query's is.
const given = vi.hoisted(() => ({ settings: {} as { data: unknown }, status: {} as { data: unknown; isPending?: boolean }, saved: [] as { agents: string }[] }));
vi.mock('../src/data/queries', () => ({
  useServerSettings: () => given.settings,
  useAgentStatus: () => given.status,
  useSaveServerSettings: () => ({ mutateAsync: async (input: { agents: string }) => { given.saved.push(input); return {}; } }),
  useSaveModelRoots: () => ({ mutateAsync: async () => ({ rows: [] }) }),
  useWorkspaceInfo: (select: (info: { root: string }) => unknown) => select({ root: '/fixture' }),
}));
const telemetry = { status: { data: { state: 'on' } }, choose: async () => true };
vi.mock('../src/features/telemetry/data', () => ({ useTelemetry: () => telemetry }));
// Leaving the step lets the remembered launch agent go on the server; here it just answers.
vi.mock('../src/features/forms/launch-choice', () => ({ forgetLaunchAgent: async () => {} }));

const modelRoots = { tasks: { latestVersion: 0, activeVersion: null }, coordinator: { latestVersion: 0, activeVersion: null } };
const agent = (name: string, enabled: boolean): AgentDraft => ({ id: name, originalName: name, name, adapter: name as AgentDraft['adapter'], enabled, params: [] });
// config.yaml after a setup has saved once: every kind is listed, the ones not given here off.
const kinds = ['claude', 'codex', 'agy', 'grok', 'copilot', 'pi', 'opencode'];
const saved = (...listed: AgentDraft[]) => [...listed, ...kinds.filter(kind => !listed.some(each => each.name === kind)).map(kind => agent(kind, false))];
const seen = (status: AgentAvailability['status']): AgentAvailability =>
  ({ command: '/bin/x', version: null, candidates: [], status, nextAction: status === 'signed_out' ? 'claude auth login' : null, issue: null });

describe('the setup\'s agents', () => {
  const agents = [agent('codex', true), agent('claude', false), agent('grok', false)];
  const observed = { availability: { codex: seen('ready'), claude: seen('signed_out'), grok: seen('not_found') } };

  it('lists every supported kind, ready only when the check confirmed it, and the ones whose CLI is missing last', () => {
    expect(startAgents(agents, observed, false)).toEqual([
      { name: 'codex', adapter: 'codex', status: 'ready', signIn: null, command: 'codex', configured: true },
      { name: 'claude', adapter: 'claude', status: 'signedOut', signIn: 'claude auth login', command: 'claude', configured: true },
      { name: 'grok', adapter: 'grok', status: 'missing', signIn: null, command: 'grok', configured: true }]);
    // A supported kind config.yaml does not list is shown too when its CLI is missing, and cannot be enabled.
    const absent = startAgents([agent('codex', true)], { availability: { codex: seen('ready') }, detected: { pi: seen('not_found'), grok: seen('unknown'), agy: seen('unknown'), opencode: seen('unknown') } }, false);
    expect(absent.map(row => [row.name, row.status])).toEqual([['codex', 'ready'], ['agy', 'found'], ['grok', 'found'], ['opencode', 'found'], ['pi', 'missing']]);
    expect(usableAgents(absent, { codex: true, pi: true })).toEqual(['codex']);
    // Switched on, a kind config.yaml did not list is added to it; one whose CLI is missing is never written.
    const added = chosenAgents([agent('codex', true)], absent, { codex: true, grok: true, agy: true, pi: true, opencode: true }, 'codex')!;
    expect(added.map(each => [each.name, each.enabled])).toEqual([['codex', true], ['claude', false], ['agy', true], ['grok', true], ['copilot', false], ['pi', false], ['opencode', true]]);
    // A kind with no sign-in check (or a check that did not answer) can still take work, as in Settings.
    const found = startAgents([agent('pi', true)], { availability: { pi: seen('unknown') } }, false);
    expect(found.map(row => row.status)).toEqual(['found']);
    expect(usableAgents(found, { pi: true })).toEqual(['pi']);
  });

  it('reserves a place for configured agents and supported CLIs before the first check', () => {
    const pending = startAgents([agent('codex', true)], undefined, true);
    expect(pending.map(row => row.name)).toEqual(['claude', 'codex', 'agy', 'grok', 'pi', 'opencode']);
    expect(pending.every(row => row.status === 'checking')).toBe(true);
    expect(startAgents([agent('copilot', true)], undefined, true).find(row => row.name === 'copilot')?.configured).toBe(true);
  });

  it('places a kind signed in after config.yaml was made where alpacawork\'s order puts it, so it can be the default', () => {
    // A new config.yaml lists only what was signed in then; Claude Code's check answered only on the screen.
    const configured = [agent('copilot', true)];
    const rows = startAgents(configured, { availability: { copilot: seen('ready') }, detected: { claude: seen('ready'), codex: seen('signed_out') } }, false);
    expect(rows.map(row => row.name)).toEqual(['claude', 'codex', 'copilot']);
    const on = { claude: true, copilot: true };
    expect(firstAgentOf(usableAgents(rows, on), null)).toBe('claude');
    expect(chosenAgents(configured, rows, on, 'claude')!.map(each => [each.name, each.enabled])).toEqual([['claude', true], ['codex', false], ['agy', false], ['grok', false], ['copilot', true], ['pi', false], ['opencode', false]]);
    // Switched off, it is saved off, so coming back to this step does not switch it on again.
    const off = chosenAgents(configured, rows, { claude: false, copilot: true }, 'copilot')!;
    expect(off.map(each => [each.name, each.enabled])).toEqual([['copilot', true], ['claude', false], ['codex', false], ['agy', false], ['grok', false], ['pi', false], ['opencode', false]]);
    // Codex signed in, or Grok installed, after that save stays behind the first agent the person chose.
    const later = startAgents(off, { availability: { copilot: seen('ready'), claude: seen('ready'), codex: seen('ready') } }, false);
    expect(firstAgentOf(usableAgents(later, { copilot: true, codex: true }), null)).toBe('copilot');
  });

  it('keeps config.yaml\'s order when a listed agent\'s CLI is missing', () => {
    const configured = saved(agent('codex', true), agent('grok', true), agent('copilot', true));
    const rows = startAgents(configured, { availability: { codex: seen('ready'), grok: seen('not_found'), copilot: seen('ready') } }, false);
    expect(rows.map(row => row.name)).toEqual(['codex', 'copilot', 'claude', 'agy', 'pi', 'opencode', 'grok']);
    expect(chosenAgents(configured, rows, { codex: true, copilot: true }, 'codex')).toBeNull();
  });

  it('leaves an agent whose CLI is missing as config.yaml has it', () => {
    const configured = saved(agent('codex', true), agent('grok', true));
    const rows = startAgents(configured, { availability: { codex: seen('ready'), grok: seen('not_found') } }, false);
    expect(chosenAgents(configured, rows, { codex: true, grok: false }, 'codex')).toBeNull();
  });

  it('writes config.yaml only when the switches or the first agent differ from it', () => {
    const all = saved(...agents);
    const rows = startAgents(all, { availability: { ...observed.availability, claude: seen('ready') } }, false);
    expect(chosenAgents(all, rows, { codex: true, claude: false }, 'codex')).toBeNull();
    const both = chosenAgents(all, rows, { codex: true, claude: true }, 'claude')!;
    expect(both.map(each => [each.name, each.enabled])).toEqual([['claude', true], ['codex', true], ['grok', false], ['agy', false], ['copilot', false], ['pi', false], ['opencode', false]]);
    // An agent the screen does not list keeps what config.yaml says.
    expect(chosenAgents(all, rows, { codex: false, claude: true }, 'claude')!.find(each => each.name === 'grok')!.enabled).toBe(false);
  });

  it('starts requests on the picked agent while it is usable, else on the first usable one', () => {
    const rows = startAgents(agents, { availability: { codex: seen('ready'), claude: seen('ready') } }, false);
    const usable = usableAgents(rows, { codex: true, claude: true });
    expect(firstAgentOf(usable, 'claude')).toBe('claude');
    expect(firstAgentOf(usableAgents(rows, { codex: true, claude: false }), 'claude')).toBe('codex');
    expect(firstAgentOf([], null)).toBeNull();
  });

  it('says an agent the check has no answer for is found, never signed out', () => {
    const rows = startAgents([agent('codex', true), agent('pi', true)], { availability: { codex: seen('signed_out') } }, false);
    expect(rows.map(row => [row.name, row.status])).toEqual([['codex', 'signedOut'], ['pi', 'found']]);
  });
});

it('shows the configured agent name while the inspection is still pending', () => {
  given.settings = { data: undefined };
  given.status = { data: undefined, isPending: true };
  const client = new QueryClient();
  const onBack = vi.fn(), onNext = vi.fn();
  const step = () => <QueryClientProvider client={client}><AgentsStep onBack={onBack} onNext={onNext} /></QueryClientProvider>;
  const screen = render(step());
  expect(screen.getByRole('list').textContent).toContain('Claude Code');
  expect(screen.queryByText('writing-assistant')).toBeNull();

  given.settings = { data: { hash: 'a'.repeat(64), agentsText: 'agents:\n  writing-assistant:\n    adapter: claude\n', aiStack: [], coordinatorAiStack: [], modelRoots } };
  screen.rerender(step());
  const configured = screen.getByText('writing-assistant').closest('li')!;
  expect(within(configured).getByText('agents.checking').textContent).toBe('agents.checking');
  expect(screen.queryByRole('switch')).toBeNull();
});

it('keeps the first-AI choice in every committed view when the check confirms the configured agents', () => {
  given.settings = { data: { hash: 'a'.repeat(64), agentsText: 'agents:\n  claude: {}\n  codex: {}\n  copilot: {}\n', aiStack: [], coordinatorAiStack: [], modelRoots } };
  given.status = { data: undefined, isPending: true };
  const container = document.createElement('div');
  const client = new QueryClient();
  const firstChoice = () => within(container).queryByText('agents.first', { exact: true }) !== null;
  const commits: boolean[] = [];
  const step = () => <QueryClientProvider client={client}>
    <Profiler id="agents" onRender={() => { commits.push(firstChoice()); }}>
      <AgentsStep onBack={vi.fn()} onNext={vi.fn()} />
    </Profiler>
  </QueryClientProvider>;
  const screen = render(step(), { container });
  expect(firstChoice()).toBe(true);
  given.status = { data: { availability: { claude: seen('ready'), codex: seen('ready'), copilot: seen('ready') } } };
  screen.rerender(step());
  expect(screen.getAllByRole('radio')).toHaveLength(3);
  expect(commits).toContain(true);
  expect(commits).not.toContain(false);
});

describe('leaving the agents step', () => {
  it('saves the agents that cannot take work as disabled when the person continues without an agent', async () => {
    // Setup in the terminal enabled Codex; the server's check sees it signed out, and no other agent is usable.
    given.settings = { data: { hash: 'a'.repeat(64), agentsText: 'agents:\n  claude:\n    enabled: false\n  codex: {}\n', agents: {}, catalog: [],
      limits: { ...DEFAULT_LIMITS }, aiStack: [], coordinatorAiStack: [], modelRoots } };
    given.status = { data: { availability: { codex: seen('signed_out'), claude: seen('signed_out') } }, isPending: false, isFetching: false } as never;
    given.saved = [];
    const next = vi.fn();
    const view = render(<QueryClientProvider client={new QueryClient()}><AgentsStep onBack={vi.fn()} onNext={next} /></QueryClientProvider>);
    // The way on that the step offers when no agent can take work.
    const without = await waitFor(() => view.container.querySelector<HTMLButtonElement>('[data-setup-without-agent]')!);
    fireEvent.click(without);
    await waitFor(() => expect(next).toHaveBeenCalled());
    expect(given.saved).toHaveLength(1);
    expect(parse(given.saved[0]!.agents).agents.codex.enabled).toBe(false);
  });
});

describe('checking the agents again', () => {
  // The step as it reads config.yaml and the check; Claude Code's CLI stays missing, so the step keeps offering a check.
  const open = async (agentsText: string, grok: AgentAvailability['status'], shown: string) => {
    given.settings = { data: { hash: 'b'.repeat(64), agentsText, agents: {}, catalog: [], limits: { ...DEFAULT_LIMITS }, aiStack: [], coordinatorAiStack: [], modelRoots } };
    given.saved = [];
    const check = (status: AgentAvailability['status'], isFetching = false) =>
      ({ data: { availability: { codex: seen('ready'), grok: seen(status), claude: seen('not_found') } }, isPending: false, isFetching }) as never;
    given.status = check(grok);
    const step = () => <QueryClientProvider client={new QueryClient()}><AgentsStep onBack={vi.fn()} onNext={vi.fn()} /></QueryClientProvider>;
    const view = render(step());
    const grokRow = () => view.container.querySelector('[data-setup-agent="grok"]')!;
    await waitFor(() => expect(grokRow()?.getAttribute('data-setup-agent-status')).toBe(shown));
    const grokSwitch = () => grokRow().querySelector<HTMLButtonElement>('[role="switch"]')!;
    return {
      grokOn: () => grokSwitch().getAttribute('aria-checked'),
      recheck: async (status: AgentAvailability['status'], seenAs: string) => {
        given.status = check(status, true); view.rerender(step());
        given.status = check(status); view.rerender(step());
        await waitFor(() => expect(grokRow().getAttribute('data-setup-agent-status')).toBe(seenAs));
      },
      toggle: async (to: 'true' | 'false') => {
        fireEvent.click(grokSwitch());
        await waitFor(() => expect(grokSwitch().getAttribute('aria-checked')).toBe(to));
      },
      next: async () => {
        const count = given.saved.length;
        fireEvent.click(view.container.querySelector<HTMLButtonElement>('[data-setup-next]')!);
        await waitFor(() => expect(given.saved).toHaveLength(count + 1));
        return parse(given.saved.at(-1)!.agents).agents;
      },
    };
  };

  it('keeps the person\'s own switch through later checks, and never enables an agent that cannot take work', async () => {
    // Grok is installed while the step is open.
    const step = await open('agents:\n  codex: {}\n  grok: {}\n  claude: {}\n', 'not_found', 'missing');
    // Not touched yet: switched on once it becomes usable.
    await step.recheck('ready', 'ready');
    expect(step.grokOn()).toBe('true');
    // Switched off by the person: stays off through a check, and through a sign-out or an uninstall and back.
    await step.toggle('false');
    await step.recheck('ready', 'ready');
    await step.recheck('not_found', 'missing');
    await step.recheck('ready', 'ready');
    expect(step.grokOn()).toBe('false');
    // Switched on, then signed out: not offered and not saved enabled while it cannot take work, back on once it can.
    await step.toggle('true');
    await step.recheck('signed_out', 'signedOut');
    expect((await step.next()).grok.enabled).toBe(false);
    await step.recheck('ready', 'ready');
    expect(step.grokOn()).toBe('true');
    await step.toggle('false');
    const last = await step.next();
    expect([last.codex.enabled ?? true, last.grok.enabled]).toEqual([true, false]);
  });

  it('keeps an agent config.yaml has off, untouched, off after it is briefly missing or signed out', async () => {
    // Usable from the start and off in config.yaml; reinstalled and signed in again without touching its switch.
    const step = await open('agents:\n  codex: {}\n  grok:\n    enabled: false\n', 'ready', 'ready');
    expect(step.grokOn()).toBe('false');
    await step.recheck('not_found', 'missing');
    await step.recheck('ready', 'ready');
    await step.recheck('signed_out', 'signedOut');
    await step.recheck('ready', 'ready');
    expect(step.grokOn()).toBe('false');
    expect((await step.next()).grok.enabled).toBe(false);
  });
});
