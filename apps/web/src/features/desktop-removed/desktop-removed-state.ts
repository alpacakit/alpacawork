import { useSyncExternalStore } from 'react';
import type { DesktopRemoved } from '@alpacawork/contract';
import { queryClient } from '@/data/query-client';

const DESKTOP_REMOVED = 'desktop-removed';
export const desktopRemovedKey = (root: string | undefined) => [DESKTOP_REMOVED, root] as const;

/** A person had the server taken away: it goes out of reach and does not come back. */
export function useDesktopRemoving() {
  return useSyncExternalStore(changed => queryClient.getQueryCache().subscribe(changed), () =>
    queryClient.getQueriesData<DesktopRemoved>({ queryKey: [DESKTOP_REMOVED] }).some(([, data]) => data?.state === 'removing'));
}
