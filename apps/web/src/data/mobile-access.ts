import { commandRoute } from '@alpacawork/contract/command-path';
import { useCallback, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { workspaceUrlSchema } from '@alpacawork/contract/control';
import { createApi } from './client';
import { useConnection } from './connection';
import { readIndex, subscribeReads } from './read-model';

const api = createApi();
const NEW_URL_MS = 5_000;

/** Only serve's published publicUrl may become a phone link; this read is never persisted. */
export function useMobileAccess() {
  const client = useQueryClient();
  const subscribe = useCallback((changed: () => void) => subscribeReads(client, changed), [client]);
  const snapshot = useCallback(() => readIndex(client), [client]);
  const index = useSyncExternalStore(subscribe, snapshot, snapshot);
  const reachable = useConnection(state => state.state === 'live' && !state.offline), offline = useConnection(state => state.offline);
  const enabled = !!index && reachable;
  const query = useQuery({
    queryKey: ['mobile-access', index?.root, index?.generation],
    queryFn: ({ signal }) => api.request(commandRoute('workspace/url'), workspaceUrlSchema, signal),
    enabled,
    staleTime: 0,
    refetchOnMount: 'always',
    // The URL is made outside this screen, while its steps are read here: read again until there is one.
    refetchInterval: ({ state }) => state.data?.status === 'serving' && !state.data.publicUrl ? NEW_URL_MS : false,
  });
  // Query normally retains its last success during refetch/failure. A QR is an action on this serve,
  // so `data` is only the current successful read, including when a dialog mounts over a cached result. `last` is the
  // answer still held, only while it is being read again or waits for a connection that is being opened, to lay the
  // screen out meanwhile: never to make a link or a
  // code usable from. Out of reach there is nothing to hold the room for.
  return {
    ...query,
    data: enabled && query.isSuccess && !query.isFetching ? query.data : undefined,
    last: !!index && !offline && (!reachable || query.isFetching) ? query.data : undefined,
  };
}
