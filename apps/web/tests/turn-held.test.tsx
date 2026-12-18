import { afterEach, expect, test, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { TaskRunStats, TurnWork } from '@alpacawork/contract';
import { onReadEvent, receiveFullIndex, recoverReads, resources } from '../src/data/resources';
import { useConnection } from '../src/data/connection';
import { restoreReadPersistence, startReadPersistence } from '../src/data/read-persistence';
import { turnResources, useKeptUp } from '../src/data/turns';
import { checkpointFixture } from './checkpoint-fixture';
import { indexOf, tree } from './fixtures';

const cleanup: (() => void)[] = [];
afterEach(() => { cleanup.splice(0).reverse().forEach(stop => stop()); vi.unstubAllGlobals(); useConnection.setState({ offline: false }); });
const listed = indexOf(tree()), index = { ...listed, person: { ...listed.person, settings: 'stored-settings', notices: 'stored-notices' } };
const work: TurnWork = { version: 'v1', ms: 0, toResult: true, tokens: null, seats: [], jobs: [], notes: [], working: [], verdicts: [] };
const stats: TaskRunStats = { ms: 1, runningSince: [], runs: 1, tokens: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 }, tokensUnknown: 0, usesUnknown: 0, models: [], skills: [], mcp: [] };
const client = () => { const made = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } }); cleanup.push(() => made.clear()); return made; };

test('a turn and the figures read once are what the next start draws, and only another version reads them again', async () => {
  const storage = checkpointFixture(); vi.stubGlobal('indexedDB', storage.factory);
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    const path = new URL(String(url), 'http://fixture').pathname;
    asked.push(path);
    if (path === '/api/commands/settings/get') return Response.json({ values: {}, revision: index.person.settings });
    if (path === '/api/person/notices') return Response.json({ state: null, revision: index.person.notices });
    if (path === '/api/task/turns') return Response.json({ turns: { t1: work } });
    if (path === '/api/task/run-stats') return Response.json(stats);
    throw new Error('Unexpected HTTP ' + url);
  });
  const first = client();
  await restoreReadPersistence(first); receiveFullIndex(first, index);
  await first.fetchQuery(resources.personalSettings(index.root)); await first.fetchQuery(resources.notices(index.root));
  await first.fetchQuery(turnResources.work(index.root, 'T2', 't1')); await first.fetchQuery(turnResources.stats(index.root, 'T2', 'self', 'a'));
  const stop = startReadPersistence(first, listener => onReadEvent(first, listener)); cleanup.push(stop);
  await waitFor(() => expect(storage.read().slots.map((slot: any) => slot.key[0])).toEqual(expect.arrayContaining(['history-turn', 'history-run-stats'])));
  stop();

  const next = client();
  await restoreReadPersistence(next); receiveFullIndex(next, index);
  asked.length = 0;
  const { result, rerender } = renderHook(({ version }) => {
    const turn = useQuery(turnResources.work(index.root, 'T2', 't1')), figures = useQuery(turnResources.stats(index.root, 'T2', 'self', version));
    useKeptUp(turn, turn.data?.work?.version, 'v1', true);
    useKeptUp(figures, figures.data?.of, version, true);
    return { turn, figures };
  }, { initialProps: { version: 'a' }, wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={next}>{children}</QueryClientProvider> });
  expect(result.current.turn.data).toEqual({ work });
  expect(result.current.figures.data).toEqual({ of: 'a', stats });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  expect(asked.filter(path => path.startsWith('/api/task/'))).toEqual([]);
  // Back in reach, what is of the version asked for is not read again; what moved meanwhile is, once.
  await act(() => recoverReads(next));
  expect(asked.filter(path => path.startsWith('/api/task/'))).toEqual([]);
  act(() => useConnection.setState({ offline: true }));
  rerender({ version: 'b' });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  expect(asked.filter(path => path.startsWith('/api/task/'))).toEqual([]);
  act(() => useConnection.setState({ offline: false }));
  await act(() => recoverReads(next));
  expect(result.current.figures.data?.stats).toEqual(stats);
  await waitFor(() => expect(result.current.figures.data?.of).toBe('b'));
  expect(asked.filter(path => path.startsWith('/api/task/'))).toEqual(['/api/task/run-stats']);
});
