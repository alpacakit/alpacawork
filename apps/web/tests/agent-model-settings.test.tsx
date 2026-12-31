import { afterEach, beforeAll, expect, test } from 'vitest';
import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { stringify } from 'yaml';
import { i18n, startI18n } from '@alpacawork/i18n';
import type { SavedAgent } from '../src/features/panels/AgentModelSettings';
import { AgentObservationsProvider } from '../src/features/panels/AgentSettingsExecutable';
import type { AgentAvailability } from '@alpacawork/contract';
import { AgentSettings } from '../src/features/panels/AgentSettings';
import { readAgentsDraft, readableOffer, validateAgentsDraft, type AgentDraft, type AgentsDraft } from '../src/features/panels/agent-settings-draft';

beforeAll(async () => { await startI18n(); await i18n.changeLanguage('en'); });
afterEach(cleanup);

/** Found on this PC. */
const found: AgentAvailability = { command: '/bin/claude', version: null, candidates: [], status: 'ready', nextAction: null, issue: null };
/** The agents' settings as a person edits them: each change is checked at once, as after a refused save; with `onSave`, only from the save on. */
function open(agents: Record<string, unknown>, { saved, typed, onSave }: { saved?: Record<string, SavedAgent>; typed?: Partial<AgentDraft>; onSave?: boolean } = {}) {
  const read = readAgentsDraft(stringify({ agents }), 'agents');
  if (!read.ok) throw new Error('The fixture does not read');
  let latest: AgentsDraft = { ...read.value, agents: read.value.agents.map(agent => ({ ...agent, ...typed })) };
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  function Form() {
    const [draft, setDraft] = useState(latest);
    const [checked, setChecked] = useState(!onSave);
    latest = draft;
    return <><AgentSettings draft={draft} onChange={setDraft} issues={checked ? validateAgentsDraft(draft) : []} savedAgents={saved} />
      <button type="button" onClick={() => setChecked(true)}>Save</button></>;
  }
  render(<QueryClientProvider client={client}><AgentObservationsProvider value={{ availability: {}, detected: { claude: found } }}><Form /></AgentObservationsProvider></QueryClientProvider>);
  for (const name of Object.keys(agents)) fireEvent.click(screen.getByRole('button', { name: `Expand ${name}` }));
  return () => latest;
}
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const launch = () => screen.getByRole('button', { name: 'Launch settings' });
const type = (name: string | RegExp, value: string) => fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } });
const models = () => Array.from(document.querySelectorAll<HTMLElement>('[data-model]'), row => row.dataset.model);
const ENV = /values come from the server environment/;
const hand = { params: { model: ['opus', 'sonnet'], effort: ['high', 'low'] } };

test('a model keeps one value to choose, whatever else of the agent does not read', () => {
  open({ claude: { ...hand, env: ['A'] } });
  press('Expand opus');
  const values = () => within(document.querySelector<HTMLElement>('[data-model="opus"]')!).getAllByRole<HTMLInputElement>('checkbox');
  expect(values().map(box => box.checked)).toEqual([true, true]);
  fireEvent.click(values()[0]!);
  expect(values().map(box => [box.checked, box.disabled])).toEqual([[false, false], [true, true]]);
  press('Launch settings');
  type(ENV, 'A, A');
  expect(values()).toHaveLength(2);
  press('Add row');
  expect(values()).toHaveLength(2);
});

test('a model is listed once, and a model the launch needs cannot be the last one taken off', () => {
  const draft = open({ claude: { params: { model: ['opus'], effort: ['high'] },
    options: { base: 'a'.repeat(64), start: '--model {model} --effort {effort}', resume: '--model {model} --effort {effort} --resume {session}' } } });
  expect(screen.queryByRole('button', { name: 'Remove opus from the list' })).toBeNull();
  type('Add a model', 'opus, sonnet');
  press('Add');
  expect(models()).toEqual(['opus', 'sonnet']);
  type('Add a model', 'opus');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Add' }).disabled).toBe(true);
  press('Remove opus from the list');
  expect(models()).toEqual(['sonnet']);
  expect(validateAgentsDraft(draft())).toEqual([]);
});

test('a problem opens the fold it stands in, which stays open once solved', () => {
  open({ claude: hand }, { typed: { env: ['MINE', 'MINE'], context: { opus: { window: 1e16 } } } });
  expect(launch().getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByRole('button', { name: 'Collapse opus' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Expand sonnet' })).toBeTruthy();
  type(ENV, 'MINE');
  type('Limit of opus (tokens)', '200000');
  expect(launch().getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByRole('button', { name: 'Collapse opus' })).toBeTruthy();
});

test('a problem found by the save opens the folds it stands in', () => {
  open({ claude: hand }, { onSave: true, typed: { env: ['MINE', 'MINE'], context: { opus: { window: 1e16 } } } });
  expect(launch().getAttribute('aria-expanded')).toBe('false');
  press('Save');
  expect(launch().getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByRole('button', { name: 'Collapse opus' })).toBeTruthy();
  cleanup();
  open({ claude: { models: { opus: { use: false } } } }, { onSave: true, typed: { context: { opus: { window: 1e16 } } } });
  const unused = () => screen.getByRole('button', { name: /^Unused models/ }).getAttribute('aria-expanded');
  expect(unused()).toBe('false');
  press('Save');
  expect(unused()).toBe('true');
});

test('a limit stays in reach whatever the list of models, to be changed or cleared', () => {
  const draft = open({ claude: { ...hand, context: { gone: { window: 1000 } } } });
  type('Limit of gone (tokens)', '');
  expect(draft().agents[0]!.context).toBeUndefined();
  cleanup();
  open({ claude: { params: { effort: ['high'] }, context: { '-': { window: 1000 } },
    options: { base: 'a'.repeat(64), start: '--effort {effort}', resume: '--effort {effort} --resume {session}' } } });
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Limit of No model chosen (tokens)' }).value).toBe('1,000');
});

test('a list of the person’s own marks none of its models as new', () => {
  const picked = { ...hand, models: { opus: { effort: 'high' } } };
  open({ claude: picked }, { saved: { claude: picked } });
  expect(screen.queryByText('New', { exact: true })).toBeNull();
  // Nor, before a save, those of the updated list it goes back to.
  press('Resume automatic updates');
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Resume automatic updates' }));
  expect(screen.queryByText('New', { exact: true })).toBeNull();
});

test('going back to the updated list takes along launch options that pass a value it has no place for', () => {
  const own = { base: 'a'.repeat(64), start: '--model {model} --profile {profile}', resume: '--model {model} --profile {profile} --resume {session}' };
  const draft = open({ claude: { params: { ...hand.params, profile: ['work'] }, options: own } });
  press('Resume automatic updates');
  const asked = within(screen.getByRole('dialog'));
  expect(asked.getByText(/return to the defaults too/)).toBeTruthy();
  fireEvent.click(asked.getByRole('button', { name: 'Resume automatic updates' }));
  expect(validateAgentsDraft(draft())).toEqual([]);
  expect(draft().agents[0]).toMatchObject({ listed: true, params: [] });
  expect(draft().agents[0]!.options).toBeUndefined();
});

test('launch options that pass the model again bring back the one row its models are kept in', () => {
  const draft = open({ claude: { params: { effort: ['high'] },
    options: { base: 'a'.repeat(64), start: '--effort {effort}', resume: '--effort {effort} --resume {session}' } } });
  press('Launch settings');
  type('New conversation', '--effort {effort} [--model {model}]');
  type('Add a model', 'opus');
  press('Add');
  expect(draft().agents[0]!.params.filter(row => row.key === 'model')).toHaveLength(1);
  expect(readableOffer(draft().agents[0]!)?.model?.candidates).toEqual(['opus']);
});

test('an agent is deleted once confirmed, and the focus stays among the agents', async () => {
  const draft = open({ claude: { env: ['A'] }, mine: { adapter: 'claude', ...hand } });
  const confirm = (name: string, note: RegExp) => {
    press(`Delete ${name}`);
    const asked = within(screen.getByRole('dialog'));
    expect(asked.getByText(note)).toBeTruthy();
    fireEvent.click(asked.getByRole('button', { name: `Delete ${name}` }));
  };
  confirm('mine', /will be unavailable/);
  expect(draft().agents.map(agent => agent.name)).toEqual(['claude']);
  await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Collapse claude'));
  // One found on this PC stays on the list, off, with nothing left to delete.
  confirm('claude', /turns it off/);
  expect(draft().agents).toEqual([]);
  await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Expand claude'));
  press('Expand claude');
  expect(screen.queryByRole('button', { name: 'Delete claude' })).toBeNull();
});
