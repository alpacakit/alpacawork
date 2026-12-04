import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { commandRoute } from '@alpacawork/contract/command-path';
import { snippetsResponseSchema, type Snippet, type SnippetChange, type SnippetsResponse } from '@alpacawork/contract';
import { isAgentView } from '@/lib/agent-view';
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

/** Whether an AI added a snippet no list has shown yet. Read once the input is drawn wherever there are snippets, before the list is called. */
export function useNewSnippets() {
  const client = useQueryClient();
  const saved = useSyncExternalStore(useCallback(changed => subscribeReads(client, changed), [client]),
    () => readIndex(client)?.person.snippets != null);
  return !!useSnippets(saved).data?.snippets.some(each => each.unseen);
}
/** A list's answer is what is shown, until the index names its revision. */
function adopt(client: QueryClient, root: string, answer: SnippetsResponse) {
  client.setQueryData(key(root, answer.revision), answer);
  client.setQueryData(key(root, readIndex(client)?.person.snippets ?? null), answer);
}
/**
 * What one open list of snippets saw: the new ones that came into sight (`shown`) and the one put into the input
 * (`used`), written once as it closes (`close`, or leaving the page; `unsee` keeps what it saw new). An agent checking the screen (`?agent=1`) sees
 * nothing for the person, and counts nothing.
 */
export function useSnippetMarks() {
  const client = useQueryClient(), root = useWorkspaceInfo(info => info.root);
  const where = useRef({ client, root }), marks = useRef<{ used?: string; seen: Set<string> }>({ seen: new Set() });
  where.current = { client, root };
  const own = useRef<{ shown: (id: string) => void; used: (id: string) => void; unsee: () => void; close: () => void }>(null);
  own.current ??= {
    shown: id => { marks.current.seen.add(id); },
    // What is put in has been seen.
    used: id => { marks.current.used = id; marks.current.seen.add(id); },
    unsee: () => { marks.current.seen.clear(); },
    close: () => {
      const { used, seen } = marks.current, { client, root } = where.current;
      marks.current = { seen: new Set() };
      if (isAgentView() || !used && !seen.size) return;
      api.request('person/snippets/mark', snippetsResponseSchema, undefined, { used, seen: [...seen] }, undefined, workspaceWriteBasis())
        .then(answer => adopt(client, root, answer), () => { /* Seen again the next time the list shows them; this use goes uncounted. */ });
    },
  };
  useEffect(() => () => own.current!.close(), []);
  return own.current;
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
  adopt(client, root, answer);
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
