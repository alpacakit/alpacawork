import { expect, test, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { queryClient } from '@/data/query-client';
import { useSaveSnippet } from '@/data/snippets';
import { TestWorkspace, screenData, tree } from './fixtures';

const review = { id: 's1', key: 'review', text: 'check it', category: null, addedAt: '2026-09-01T00:00:00Z' }, other = { id: 's2', key: 'pr', text: 'open it', category: null, addedAt: '2026-09-01T00:00:00Z' };
/** Serve holding `lists` one after another: each save refused as older moves to the next. */
function serve(lists: { snippets: unknown[]; revision: string }[]) {
  let at = 0;
  const sent: any[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (String(url).endsWith('/snippet/get')) return Response.json(lists[at]);
    expect(String(url)).toMatch(/\/snippet\/set$/);
    sent.push(JSON.parse(String(init!.body)));
    if (at < lists.length - 1) { at++; return Response.json({ error: { code: 'conflict', message: 'x', retry: 'reread', reason: { kind: 'snippets_changed' } } }, { status: 409 }); }
    return Response.json({ snippets: [], revision: 'saved' });
  });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}><TestWorkspace data={screenData(tree())}>{children}</TestWorkspace></QueryClientProvider>;
  return { sent, save: renderHook(() => useSaveSnippet(), { wrapper }).result };
}
const change = { text: 'check it twice' };

test('another snippet saved meanwhile is no conflict: the save goes once more on the latest list', async () => {
  const { sent, save } = serve([{ snippets: [review], revision: 'r1' }, { snippets: [review, other], revision: 'r2' }]);
  await act(() => save.current.mutateAsync({ before: review, change }));
  expect(sent.map(each => [each.snippet, each.expectedRevision])).toEqual([['s1', 'r1'], ['s1', 'r2']]);
});
test('the same snippet changed meanwhile is not written over, and is handed back as it is now', async () => {
  const now = { ...review, text: 'changed by an AI' };
  const { sent, save } = serve([{ snippets: [review], revision: 'r1' }, { snippets: [now], revision: 'r2' }]);
  await act(() => expect(save.current.mutateAsync({ before: review, change })).rejects.toMatchObject({ reason: { kind: 'snippets_changed' }, detail: now }));
  expect(sent).toHaveLength(1);
});
