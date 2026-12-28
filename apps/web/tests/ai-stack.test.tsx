import { afterEach, beforeAll, expect, test } from 'vitest';
import { useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { i18n, startI18n } from '@alpacawork/i18n';
import { AiStack } from '../src/features/panels/AiStack';
import { readAgentsDraft } from '../src/features/panels/agent-settings-draft';
import { landing } from '../src/lib/row-drag';
import { readStack, stackIssues, writeStack, type StackRowDraft } from '../src/features/panels/ai-stack-draft';
beforeAll(async () => { startI18n(); await i18n.changeLanguage('en'); });
afterEach(cleanup);

const read = readAgentsDraft('claude:\n  params:\n    model: [opus, fable]\n    effort: [medium, high]\n'
  + 'codex:\n  params:\n    model: [gpt-6.2-sol, gpt-6.1-terra]\n    effort: [medium, high]\n    fast: ["-", fast]\n');
if (!read.ok) throw new Error('unreadable');
const agents = read.value.agents;
const withQueries = { wrapper: ({ children }: { children: ReactNode }) =>
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider> };

test('rows are added, moved and removed in one ordered list, the same agent on several rows, and saved in that order', () => {
  let latest: StackRowDraft[] = [];
  function Form() {
    const [rows, setRows] = useState(readStack([{ agent: 'claude', values: { model: 'opus', effort: 'medium' } }]));
    return <AiStack title="Order" kind="tasks" rows={rows} agents={agents} onChange={next => { latest = next; setRows(next); }} />;
  }
  render(<Form />, withQueries);
  // A lone row has nowhere to move. An explicit choice can be removed to let the automatic order supply that agent.
  expect(screen.queryByRole('button', { name: 'Reorder Primary' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Remove Primary' })).toHaveProperty('disabled', false);
  // A fallback added starts as a copy of the last row, focused to be edited: it never picks a model by itself.
  fireEvent.click(screen.getByRole('button', { name: 'Add a fallback AI' }));
  expect(writeStack(latest, agents)).toEqual([{ agent: 'claude', values: { model: 'opus', effort: 'medium' } }, { agent: 'claude', values: { model: 'opus', effort: 'medium' } }]);
  expect(document.activeElement).toBe(screen.getByLabelText('Fallback 1: Model'));
  // It repeats row 1, and the row says so.
  expect(document.querySelectorAll<HTMLElement>('[data-ai-stack-row]')[1]!.dataset.repeats).toBe('1');
  fireEvent.change(screen.getByLabelText('Fallback 1: Agent'), { target: { value: 'codex' } });
  fireEvent.change(screen.getByLabelText('Fallback 1: Effort'), { target: { value: 'high' } });
  fireEvent.keyDown(screen.getByRole('button', { name: 'Reorder Fallback 1' }), { key: 'ArrowUp' });
  expect(writeStack(latest, agents)).toEqual([{ agent: 'codex', values: { model: 'gpt-6.2-sol', effort: 'high', fast: null } }, { agent: 'claude', values: { model: 'opus', effort: 'medium' } }]);
  // The role goes with the place: the row moved up is now the primary, and the focus went with it.
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Reorder Primary' }));
  expect(screen.getByLabelText<HTMLSelectElement>('Primary: Agent').value).toBe('codex');
  fireEvent.click(screen.getByRole('button', { name: 'Remove Fallback 1' }));
  expect(writeStack(latest, agents)).toEqual([{ agent: 'codex', values: { model: 'gpt-6.2-sol', effort: 'high', fast: null } }]);
});

test('a row the agents no longer run is said on the row and keeps the stack from being saved', () => {
  const rows = readStack([{ agent: 'claude', values: { model: 'haiku', effort: 'medium' } }, { agent: 'grok', values: {} }]);
  const disabled = agents.map(agent => agent.name === 'codex' ? { ...agent, enabled: false } : agent);
  const issues = stackIssues([...rows, ...readStack([{ agent: 'codex', values: { model: 'gpt-6.2-sol' } }])], disabled);
  expect(issues.map(issue => issue.kind)).toEqual(['value', 'missing']);
  // Leaving the explicit order empty lets the workspace choose automatically.
  expect(stackIssues([], agents)).toEqual([]);
  render(<AiStack title="Order" kind="tasks" rows={rows} agents={agents} onChange={() => {}} />, withQueries);
  // Each row the agents no longer run is marked, with its reason under it.
  const shown = [...document.querySelectorAll<HTMLElement>('[data-ai-stack-row]')];
  expect(shown.map(row => row.hasAttribute('data-invalid'))).toEqual([true, true]);
  expect(shown.map(row => row.querySelectorAll('[data-slot="field-error"]').length)).toEqual([1, 1]);
});

test('a dragged row lands past each row whose middle it has crossed, whatever their heights', () => {
  const rows = [{ top: 0, height: 40 }, { top: 40, height: 100 }, { top: 140, height: 40 }];
  expect([0, 49, 51, 119, 121].map(dy => landing(rows, 0, dy))).toEqual([0, 0, 1, 1, 2]);
  expect([-49, -51, -119, -121].map(dy => landing(rows, 2, dy))).toEqual([2, 1, 1, 0]);
  // Taller than those after it, it still reaches the end.
  expect(landing([{ top: 0, height: 300 }, { top: 300, height: 100 }, { top: 400, height: 40 }], 0, 140)).toBe(2);
});

test('a reread keeps each row on its line, among repeated and moved rows too', () => {
  const opus = { agent: 'claude', values: { model: 'opus' } }, sonnet = { agent: 'claude', values: { model: 'sonnet' } };
  const ids = (rows: StackRowDraft[]) => rows.map(row => row.id);
  const shown = readStack([opus, sonnet]);
  const [first, second] = ids(shown);
  expect(ids(readStack([sonnet, opus], shown))).toEqual([second, first]);
  // The first row edited into a copy of the second, then discarded: neither trades places with the other.
  const edited = [{ ...shown[0]!, values: sonnet.values }, shown[1]!];
  expect(ids(readStack([opus, sonnet], edited))).toEqual([first, second]);
});
