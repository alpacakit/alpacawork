import { afterEach, beforeAll, expect, test } from 'vitest';
import { useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { parse } from 'yaml';
import { i18n, startI18n } from '@alpacawork/i18n';
import { AgentSettings } from '../src/features/panels/AgentSettings';
import { readAgentsDraft, writeAgentsDraft } from '../src/features/panels/agent-settings-draft';
beforeAll(async () => { startI18n(); await i18n.changeLanguage('en'); });
afterEach(cleanup);

function WithQueries({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient());
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

test('restoring the default environment keeps manually written model choices', () => {
  const read = readAgentsDraft('claude:\n  params:\n    model: [opus, fable]\n  env: [ANTHROPIC_API_KEY]\n');
  if (!read.ok) throw new Error('unreadable');
  const initial = read.value;
  let latest = initial;
  function Form() {
    const [draft, setDraft] = useState(initial);
    return <AgentSettings draft={draft} onChange={next => { latest = next; setDraft(next); }} />;
  }
  render(<Form />, { wrapper: WithQueries });
  fireEvent.click(screen.getByRole('button', { name: 'Expand claude' }));
  fireEvent.click(screen.getByRole('button', { name: 'Launch settings' }));
  const restore = screen.getByRole('button', { name: /^Restore the default/ });
  fireEvent.click(restore);
  expect(screen.queryByRole('button', { name: /^Restore the default/ })).toBeNull();
  expect(latest).not.toEqual(initial);
  const saved = writeAgentsDraft(latest);
  expect(saved.ok && parse(saved.value)).toEqual({ claude: { params: { model: ['opus', 'fable'] } } });
});
