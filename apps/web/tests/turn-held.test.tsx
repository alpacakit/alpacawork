import { afterEach, expect, test, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { TaskRunStats, TurnHead, TurnWork } from '@alpacawork/contract';
import { onReadEvent, receiveFullIndex, recoverReads, resources } from '../src/data/resources';
import { useConnection } from '../src/data/connection';
import { restoreReadPersistence, startReadPersistence } from '../src/data/read-persistence';
import { turnResources, useKeptUp } from '../src/data/turns';
import { createWorkspaceStore, WorkspaceContext } from '../src/data/workspace-store';
import { useTaskTurnIndex } from '../src/features/reader/turns/turn-checks';
import { checkpointFixture } from './checkpoint-fixture';
import { indexOf, screenData, tree } from './fixtures';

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

test('useTaskTurnIndex asks the server to include an older focused turn on initial and warm reads without looping on unknown keys', async () => {
  const mkHead = (n: number): TurnHead => ({ number: n, from: `2030-01-01T00:${String(n).padStart(2, '0')}:00.000Z`, to: null, seats: 1, tokens: null, version: `v${n}`, live: false, reasons: [] });
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    const parsed = new URL(String(url), 'http://fixture');
    asked.push(`${parsed.pathname}${parsed.search}`);
    if (parsed.pathname !== '/api/task/turn-index') throw new Error('Unexpected HTTP ' + url);
    const before = parsed.searchParams.get('before');
    const include = parsed.searchParams.get('include');
    if (!before) return Response.json({ turns: { q25: mkHead(25), q24: mkHead(24) }, nextBefore: 6 });
    if (before === '6' && include === 'q2') return Response.json({ turns: { q5: mkHead(5), q2: mkHead(2) }, nextBefore: 2 });
    return Response.json({ turns: { q1: mkHead(1) }, nextBefore: null });
  });
  const queryClient = client();
  const data = screenData();
  const store = createWorkspaceStore(data);
  receiveFullIndex(queryClient, index);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <WorkspaceContext value={store}>{children}</WorkspaceContext>
    </QueryClientProvider>
  );
  const { result, rerender } = renderHook(({ focus }: { focus?: string }) => useTaskTurnIndex('T2', true, focus), {
    initialProps: { focus: 'q25' as string | undefined },
    wrapper,
  });
  await waitFor(() => expect(result.current.data?.pages).toHaveLength(1));
  expect(asked).toEqual(['/api/task/turn-index?task=T2&include=q25']);

  // Switching focus to an older turn not yet loaded triggers one targeted next-page read.
  rerender({ focus: 'q2' });
  await waitFor(() => expect(result.current.data?.pages.some(page => Object.hasOwn(page.turns, 'q2'))).toBe(true));
  expect(asked).toEqual([
    '/api/task/turn-index?task=T2&include=q25',
    '/api/task/turn-index?task=T2&before=6&include=q2',
  ]);

  // Switching to an already-loaded turn makes no extra request.
  rerender({ focus: 'q24' });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(asked).toHaveLength(2);

  // Switching to an unknown turn checks once and stops even when older pages exist.
  rerender({ focus: 'missing' });
  await waitFor(() => expect(asked).toHaveLength(3));
  expect(asked[2]).toBe('/api/task/turn-index?task=T2&before=2&include=missing');
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(asked).toHaveLength(3);
});
