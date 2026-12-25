import { historyCursor } from '@alpacawork/contract';
import { HISTORY_WINDOW_MAX, taskHistoryWindowSchema, type HistoryWindowRequest } from "@alpacawork/contract/control";
import { queryOptions, type QueryClient, type QueryKey, type Query as QueryRecord } from "@tanstack/react-query";
import { ApiError, createApi, readWithReason } from "./client";
import { freshHistoryRequest, historyProtection, historyWindow, olderHistoryRequest, replaceHistory, trimHistory, widenHistory, widenedSource, type HistoryData } from './history-window';
import { readDemandPending, readExecution, requestHistoryPosition, type HistoryPosition } from './read-demand';
import { getHistorySource, getReadProof, readQuery, recordHistorySource } from './read-model';

type Query = QueryRecord<any, any, any, any>;

export const historyResource = (api: ReturnType<typeof createApi>, readResource: <T>(client: QueryClient, key: QueryKey, fetch: () => Promise<T>) => Promise<T>) => (root: string, id: string) => queryOptions({
    queryKey: ['task-history', root, id] as const,
    queryFn: ({ client, queryKey, signal }) => readResource(client, queryKey, () => executeHistoryRead(api, client, queryKey, signal)),
    staleTime: query => readDemandPending(query) ? 0 : Infinity,
  });

/** Whether a History read failed because the protected range passed HISTORY_WINDOW_MAX: the held window stays as it was. */
export const historyWindowRefused = (error: unknown) => error instanceof ApiError && error.reason?.kind === 'history_window_too_large';

export function historyPath(task: string, asked: HistoryWindowRequest) {
  const search = new URLSearchParams({ task });
  for (const [name, value] of Object.entries(asked)) if (value !== undefined) search.set(name, String(value));
  return `task/history?${search}`;
}

/**
 * Read the window from its upper edge, replace it at a new position, or read the page below it.
 * A failure leaves the held window as it was.
 */
async function executeHistoryRead(api: ReturnType<typeof createApi>, client: QueryClient, key: QueryKey, signal: AbortSignal): Promise<HistoryData> {
  const query = readQuery(client, key)!, execution = readExecution(query)!;
  const held = historyWindow(query.state.data as HistoryData | undefined);
  const older = execution.plan.kind === 'older' ? olderHistoryRequest(held) : undefined;
  if (execution.plan.kind === 'older' && !older) return query.state.data as HistoryData;
  const position = execution.plan.kind === 'full' ? execution.plan.position : undefined;
  const at = position ? position.kind === 'at' ? position.cursor : undefined : held?.at;
  const head = { mode: 'latest', at } as const;
  const request = older ?? (position ? head : freshHistoryRequest(held, historyProtection(query)));
  const read = (asked: HistoryWindowRequest) => readWithReason(() => api.request(historyPath(String(key[2]), asked), taskHistoryWindowSchema, signal),
    { kind: older ? 'history_past_unavailable' : 'history_revalidation_unavailable' });
  let response = await read(request);
  // If the held range disappeared, restart at its upper edge.
  if (request.mode !== 'older' && request.mode !== 'latest' && response.events.length === 0) response = await read(head);
  if (position?.kind === 'at' && (!response.events[0] || historyCursor(response.events[0]) !== position.cursor))
    throw new ApiError('History position is no longer available', 'conflict', 'reread', undefined, [], { kind: 'history_revalidation_unavailable' });
  const heldSource = held && getReadProof(query)?.sourcePv;
  const data = older && held ? widenHistory(held, response) : replaceHistory(response, at);
  if (at && data.pages[0]!.events.length > HISTORY_WINDOW_MAX)
    throw new ApiError('History window is too large', 'conflict', 'reread', undefined, [], { kind: 'history_window_too_large', limit: HISTORY_WINDOW_MAX });
  recordHistorySource(data, { generation: response.generation,
    sourcePv: older && heldSource !== undefined ? widenedSource(heldSource, response.sourcePv) : response.sourcePv });
  return data;
}

/** Replace the window around a selected record or at the latest edge. A visible record can be placed in situ. */
export function moveHistory(client: QueryClient, root: string, id: string, position: HistoryPosition) {
  const query = readQuery(client, ['task-history', root, id]);
  if (!query) return;
  const events = historyWindow(query.state.data as HistoryData | undefined)?.events;
  if (position.kind === 'at' && query.state.status === 'success' && query.state.fetchStatus === 'idle'
    && events?.some(event => historyCursor(event) === position.cursor)) return;
  void query.cancel({ revert: true });
  requestHistoryPosition(query, position);
  void query.fetch(undefined, { cancelRefetch: false }).catch(() => {});
}
/** A History no one reads goes back to its newest events, so a large window is neither kept nor read again. */
export function trimClosedHistory(query: Query) {
  const data = query.state.data as HistoryData | undefined;
  if (query.queryKey[0] !== 'task-history' || query.getObserversCount() > 0 || !data) return;
  // A positioned page is only useful during this reading session.
  if (historyWindow(data)?.at) { query.reset(); return; }
  const trimmed = trimHistory(data);
  if (trimmed !== data) {
    const source = getHistorySource(data);
    if (source) recordHistorySource(trimmed, source);
    query.setState({ data: trimmed });
  }
}

export const missingHistoryRange = (key: QueryKey, error: unknown) => {
  const failure = error as { code?: string; detail?: { status?: number } };
  return key[0] === 'task-history' && (['not_found', 'task_not_found'].includes(failure.code ?? '') || failure.detail?.status === 404);
};
