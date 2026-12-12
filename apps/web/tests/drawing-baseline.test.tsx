import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useDisplayReadFacts } from '../src/data/use-read-facts';
import { useReadPersistence } from '../src/data/read-persistence';
import { readScope, restoreReadScope, recordReadProof, captureReadProof } from '../src/data/read-model';
import { receiveFullIndex } from '../src/data/resources';
import { dto, indexOf, tree } from './fixtures';

afterEach(() => { cleanup(); useReadPersistence.setState({ restoredAt: null }); });
test('the external-store snapshot pairs facts with restoredAt, preserves earlier observations, and rebases equal live data', () => {
  const client = new QueryClient(), other = new QueryClient();
  try {
    const index = indexOf(tree({ root: 'saved-root', tasks: [dto()] }));
    client.setQueryData(['index'], index);
    const query = client.getQueryCache().find({ queryKey: ['index'] })!;
    recordReadProof(query, captureReadProof(index, ['index']));
    restoreReadScope(client, false);
    useReadPersistence.setState({ restoredAt: 123 });
    const wrapper = ({ children }: any) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const h = renderHook(useDisplayReadFacts, { wrapper });
    const saved = h.result.current;
    expect(saved.index?.root).toBe('saved-root'); expect(saved.restoredAt).toBe(123);
    act(() => { receiveFullIndex(client, index); useReadPersistence.setState({ restoredAt: null }); });
    expect(readScope(client)?.restored).toBe(false);
    expect(h.result.current.restoredAt).toBeNull();
    expect(h.result.current).not.toBe(saved); expect(saved.restoredAt).toBe(123);
    receiveFullIndex(other, { ...index, root: 'other' });
    useReadPersistence.setState({ restoredAt: 999 });
    const live = renderHook(useDisplayReadFacts, { wrapper: ({ children }: any) => <QueryClientProvider client={other}>{children}</QueryClientProvider> });
    expect(live.result.current.index?.root).toBe('other'); expect(live.result.current.restoredAt).toBeNull();
  } finally { client.clear(); other.clear(); }
});

test('ordinary persistence writes do not bypass coalesced read notifications', async () => {
  const client = new QueryClient();
  try {
    const index = indexOf(tree({ root: 'coalesced-root', tasks: [dto()] }));
    receiveFullIndex(client, index); useReadPersistence.setState({ restoredAt: null });
    let renders = 0;
    const h = renderHook(() => { renders++; return useDisplayReadFacts(); }, { wrapper: ({ children }: any) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
    const before = renders;
    act(() => { for (let n = 1; n <= 5; n++) { receiveFullIndex(client, { ...index, rev: index.rev + n }); useReadPersistence.setState({ restoredAt: null }); } });
    expect(renders).toBe(before);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(h.result.current.index?.rev).toBe(index.rev + 5);
    expect(renders).toBe(before + 1);
  } finally { client.clear(); }
});
