import { useCallback, useSyncExternalStore } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { commandRoute } from '@alpacawork/contract/command-path';
import { snippetsResponseSchema, type Snippet, type SnippetChange, type SnippetMark } from '@alpacawork/contract';
import { ApiError, retryOf } from './client';
import { workspaceWriteBasis } from './connection';
import { useWorkspaceInfo } from './queries';
import { readIndex, subscribeReads } from './read-model';
import { api } from './resources';

const read = (signal?: AbortSignal) => api.request(commandRoute('snippet/get'), snippetsResponseSchema, signal);
const key = (root: string, revision: string | null) => ['snippets', root, revision] as const;

/** The person's snippets: read again whenever the index names another revision (a save here, on another device, or an AI's). */
export function useSnippets(enabled = true) {
  const root = useWorkspaceInfo(info => info.root), client = useQueryClient();
  const revision = useSyncExternalStore(useCallback(changed => subscribeReads(client, changed), [client]),
    () => readIndex(client)?.person.snippets ?? null);
  return useQuery({ queryKey: key(root, revision), enabled: !!root && enabled, staleTime: Infinity, placeholderData: keepPreviousData,
    queryFn: ({ signal }) => read(signal) });
}

/** Whether an AI added a snippet no list has shown yet. Read with the page wherever there are snippets, unlike the list itself. */
export function useNewSnippets() {
  const client = useQueryClient();
  const saved = useSyncExternalStore(useCallback(changed => subscribeReads(client, changed), [client]),
    () => readIndex(client)?.person.snippets != null);
  return !!useSnippets(saved).data?.snippets.some(each => each.unseen);
}
/** Counts a snippet put into the input and marks those a list showed as seen. The index names the new revision, and the list is read again. */
export function markSnippets(change: SnippetMark) {
  if (!change.used && !change.seen?.length) return;
  api.request('person/snippets/mark', snippetsResponseSchema, undefined, change, undefined, workspaceWriteBasis())
    .catch(() => { /* Counted or seen the next time: nothing the person did is lost. */ });
}

const snippetOf = (list: readonly Snippet[], id: string) => list.find(each => each.id === id) ?? null;
const same = (one: Snippet | null, other: Snippet | null) => one === other ||
  !!one && !!other && one.id === other.id && one.key === other.key && one.text === other.text && one.category === other.category;

/**
 * A save of one snippet as it was read (`before`, null for a new one). Another snippet changed meanwhile is no conflict:
 * the save goes once more on the latest list. This one changed itself, the refusal's `detail` is it as it is now.
 */
async function save(client: QueryClient, root: string, before: Snippet | null, path: 'snippet/set' | 'snippet/delete', input: Omit<SnippetChange, 'snippet'>) {
  const send = async () => {
    const now = await read();
    const held = before && snippetOf(now.snippets, before.id);
    if (!same(held, before))
      throw new ApiError('Snippet changed elsewhere', 'conflict', 'fix', held, [], { kind: 'snippets_changed' });
    return api.request(commandRoute(path), snippetsResponseSchema, undefined, { ...input, snippet: before?.id, expectedRevision: now.revision }, crypto.randomUUID(), workspaceWriteBasis());
  };
  const answer = await send().catch(error => { if (retryOf(error) === 'reread') return send(); throw error; });
  client.setQueryData(key(root, answer.revision), answer);
  // Until the index names the new revision, what is shown is this answer.
  const shown = readIndex(client)?.person.snippets ?? null;
  client.setQueryData(key(root, shown), answer);
  return answer;
}
export function useSaveSnippet() {
  const client = useQueryClient(), root = useWorkspaceInfo(info => info.root);
  return useMutation({ meta: { errorToast: false }, mutationFn: ({ before, change }: { before: Snippet | null; change: Omit<SnippetChange, 'snippet'> }) =>
    save(client, root, before, 'snippet/set', change) });
}
export function useDeleteSnippet() {
  const client = useQueryClient(), root = useWorkspaceInfo(info => info.root);
  return useMutation({ meta: { errorToast: false }, mutationFn: (before: Snippet) => save(client, root, before, 'snippet/delete', {}) });
}
