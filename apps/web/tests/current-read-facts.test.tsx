import { afterEach, expect, test, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { captureReadProof, serverReadFacts, readEntry, evaluateRead, recordReadProof, receiveReadScope, requireTaskVersion, restoreReadScope } from '../src/data/read-model';
import { requestRead } from '../src/data/read-demand';
import { receiveFullIndex, observeReadRefusals, readerTaskRow, resources } from '../src/data/resources';
import { useServerReadFacts } from '../src/data/use-read-facts';
import { dto, indexOf, run, tree, viewsOf } from './fixtures';

const clients: QueryClient[] = [];
const flushReads = () => new Promise<void>(resolve => setTimeout(resolve, 20));
afterEach(() => { cleanup(); clients.forEach(client => client.clear()); clients.length = 0; vi.restoreAllMocks(); });
/** A Run as a view carries it: what activity files say comes with the list alone. */
function asViewRun({ activity: _activity, errorCause: _cause, ...rest }: ReturnType<typeof run>) { return rest; }
/** The Run only T1's view knows of: the facts hold it while that view is a current read. */
const viewRun = asViewRun(run('R7', { taskId: 'T1' }));
const holdsViewRun = (facts: ReturnType<typeof serverReadFacts>) => !!facts?.runs.some(each => each.id === viewRun.id);
function fixture() {
  const value = tree({ tasks: [dto({ id: 'T1' })] });
  const index = indexOf(value);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  clients.push(client); receiveFullIndex(client, index);
  for (const view of viewsOf(value)) {
    const key = ['task', index.root, view.task.id]; client.setQueryData(key, view.task.id === 'T1' ? { ...view, runs: [viewRun] } : view);
    recordReadProof(client.getQueryCache().find({ queryKey: key, exact: true })!, captureReadProof(index, key));
  }
  const query = client.getQueryCache().find({ queryKey: ['task', index.root, 'T1'], exact: true })!;
  return { client, index, query };
}
function mounted(client: QueryClient) {
  return renderHook(useServerReadFacts,
    { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
}

test('a read of a task that only repeats the list\'s Runs keeps the facts; one that adds a Run puts it after them', async () => {
  const listed = [run('R1', { taskId: 'T1' }), run('R2', { taskId: 'T2' }), run('R3', { taskId: 'T1' })];
  const value = tree({ tasks: [dto({ id: 'T1' }), dto({ id: 'T2' })], runs: listed });
  const index = indexOf(value);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  clients.push(client); receiveFullIndex(client, index);
  const read = (id: string, runs: typeof listed) => {
    const key = ['task', index.root, id], view = viewsOf(value).find(each => each.task.id === id)!;
    client.setQueryData(key, { ...view, runs: runs.map(asViewRun) });
    recordReadProof(client.getQueryCache().find({ queryKey: key, exact: true })!, captureReadProof(index, key));
  };
  const before = serverReadFacts(client)!;
  expect(before.runs.map(each => each.id)).toEqual(['R1', 'R2', 'R3']);
  // A view lists its own Runs first; the screen is not told anything changed.
  read('T2', [listed[1]!]);
  read('T1', [listed[2]!, listed[0]!]);
  expect(serverReadFacts(client)).toBe(before);
  const older = run('R9', { taskId: 'T1' });
  read('T1', [older, ...listed.filter(each => each.taskId === 'T1')]);
  const after = serverReadFacts(client)!;
  expect(after).not.toBe(before);
  expect(after.runs.map(each => each.id)).toEqual(['R1', 'R2', 'R3', 'R9']);
});

test('already-invalidated proof-only demand and receipt completion notify every mounted current projection', async () => {
  const { client, index, query } = fixture(), hook = mounted(client);
  await act(async () => { query.invalidate(); await flushReads(); }); expect(holdsViewRun(hook.result.current)).toBe(true);
  await act(async () => { requestRead(query); await flushReads(); }); expect(holdsViewRun(hook.result.current)).toBe(false);
  expect(evaluateRead(index, readEntry(query)).display).toBe(true);
  await act(async () => { recordReadProof(query, captureReadProof(index, query.queryKey)); await flushReads(); });
  expect(holdsViewRun(hook.result.current)).toBe(false);
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(query.state.data));
  await act(async () => { await client.fetchQuery({ ...resources.taskView(index.root, 'T1'), staleTime: 0 }); await flushReads(); });
  expect(holdsViewRun(hook.result.current)).toBe(true);
});

test.each(['generation', 'remove', 'clear', 'error', 'cancel'] as const)('mounted projection follows actual QueryCache lifecycle: %s', async kind => {
  const { client, index, query } = fixture(), hook = mounted(client), first = hook.result.current;
  if (kind === 'generation') act(() => receiveFullIndex(client, { ...index, generation: 'replacement' }));
  if (kind === 'remove') act(() => client.removeQueries({ queryKey: query.queryKey, exact: true }));
  if (kind === 'clear') act(() => client.clear());
  if (kind === 'error') act(() => query.setState({ status: 'error', error: new Error('temporary failure') }));
  if (kind === 'cancel') {
    let started!: () => void; const ready = new Promise<void>(resolve => { started = resolve; });
    const flight = client.fetchQuery({ queryKey: query.queryKey, queryFn: ({ signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }); started();
    }) }).catch(() => undefined);
    await ready; await act(async () => { await client.cancelQueries({ queryKey: query.queryKey, exact: true }, { revert: true }); await flight; });
  }
  await act(flushReads);
  expect(hook.result.current).toBe(serverReadFacts(client));
  if (kind === 'error' || kind === 'cancel') expect(hook.result.current).toBe(first);
  else expect(holdsViewRun(hook.result.current)).toBe(false);
});

test('mounted true refusal excludes data while a second client using the same references stays independent', async () => {
  const a = fixture(), b = fixture(), mountedA = mounted(a.client), mountedB = mounted(b.client), beforeB = mountedB.result.current;
  observeReadRefusals(a.client);
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 403 }));
  await act(async () => { await a.client.fetchQuery({ ...resources.taskView(a.index.root, 'T1'), staleTime: 0 }).catch(() => {}); await flushReads(); });
  expect(mountedA.result.current!.tasks.some(row => row.id === 'T1')).toBe(false);
  expect(mountedB.result.current).toBe(beforeB);
});

test('same folded index facts stay stable across demand while the mounted Task read still changes qualification', async () => {
  const value = tree({ tasks: [dto()] }), index = indexOf(value);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });clients.push(client);
  receiveFullIndex(client, index);const key=['task',index.root,'T1'];client.setQueryData(key,viewsOf(value)[0]);
  const query=client.getQueryCache().find({queryKey:key,exact:true})!;recordReadProof(query,captureReadProof(index,key));
  const facts=mounted(client), first=facts.result.current;
  const {useTaskReadState}=await import('../src/data/queries');
  const detail=renderHook(()=>useTaskReadState(index.root,'T1',false),{wrapper:({children})=><QueryClientProvider client={client}>{children}</QueryClientProvider>});
  expect(detail.result.current.assessment.state).toBe('current');
  await act(async () => { requestRead(query); await flushReads(); });
  expect(facts.result.current).toBe(first);
  expect(detail.result.current.assessment).toMatchObject({state:'unverified',display:true,project:false});
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(query.state.data));
  await act(async () => { await client.fetchQuery({ ...resources.taskView(index.root, 'T1'), staleTime: 0 }); await flushReads(); });
  expect(facts.result.current).toBe(first);expect(detail.result.current.assessment.state).toBe('current');
});

test('however many parts ask after a change, the reads are evaluated as often as for one', () => {
  const { client, index } = fixture(), cache = client.getQueryCache();
  const lookups = vi.spyOn(cache, 'get'), walks = vi.spyOn(cache, 'getAll');
  const costOf = (parts: number) => {
    cache.find({ queryKey: ['index'], exact: true })!.setState({});
    lookups.mockClear(); walks.mockClear();
    for (let part = 0; part < parts; part++) { serverReadFacts(client); readerTaskRow(client, index.root, 'T1'); }
    return [lookups.mock.calls.length, walks.mock.calls.length];
  };
  const one = costOf(1);
  expect(one[1]).toBeGreaterThan(0);
  expect(costOf(50)).toEqual(one);
});

test('evidence that changes without a cache event is never answered from before the change', () => {
  const { client, index, query } = fixture();
  const row = () => serverReadFacts(client)?.tasks.find(task => task.id === 'T1');
  const version = row()!.version;
  restoreReadScope(client, false);
  expect(serverReadFacts(client)).toBeUndefined();
  receiveReadScope(client);
  expect(row()).toBeDefined();
  expect(readerTaskRow(client, index.root, 'T1')).toBeDefined();
  requireTaskVersion(query, version + 1);
  expect(row()).toBeUndefined();
});
