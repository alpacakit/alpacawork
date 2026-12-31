import { commandRoute } from '@alpacawork/contract/command-path';
import type { z } from 'zod';
import { useQueries, useQuery, type UseQueryResult } from '@tanstack/react-query';
import { checkGetResultSchema, checkListResultSchema } from '@alpacawork/contract';
import { api } from './resources';
import { useWorkspaceInfo } from './queries';
import { OPENING_READ_MS } from './read-demand';

const route = (name: 'checklist/list' | 'checklist/get', input: Record<string, string>) =>
  `${commandRoute(name)}?${new URLSearchParams(input)}`;

/** Which registration scope the list shows: all, the global checks, or the current and ancestor projects' checks. */
export type CheckScopeFilter = 'all' | 'global' | 'project';
type CheckListData = z.output<typeof checkListResultSchema> & { text: string; scope: CheckScopeFilter };

const folderOptions = (root: string, project: string, under: string, text: string, scope: CheckScopeFilter) => ({
  queryKey: ['check-catalog', root, project, under, text, scope] as const, staleTime: OPENING_READ_MS,
  queryFn: async ({ signal }: { signal: AbortSignal }): Promise<CheckListData> => ({ text, scope,
    ...await api.request(route('checklist/list', { project, ...under && { under }, ...text && { text }, ...scope !== 'all' && { scope } }),
      checkListResultSchema, signal) }) });

/**
 * One folder of the checks a project can use (`checklist list --under`): its own, its ancestors' and the global ones,
 * the folders right under it and the checks right in it. `under` "" is the top. With `text`, the checks and folders
 * anywhere under it whose words hold it. `scope` narrows to global or project checks; read afresh each time it is opened.
 */
export function useCheckFolder(project: string, under: string, text = '', scope: CheckScopeFilter = 'all', enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ ...folderOptions(root, project, under, text, scope), enabled: !!root && enabled,
    // Keep the last list while new words are read, but never across another scope or folder: which of those
    // conditions the list stands for is the panel's to change, once, when the new one can be drawn
    // (useCatalogDrawable). The condition a list was found for travels with it.
    placeholderData: (previous: CheckListData | undefined, previousQuery) => {
      const key = previousQuery?.queryKey;
      return key && key[1] === root && key[2] === project && key[3] === under && key[5] === scope ? previous : undefined;
    } });
}

/** Without a project, read the registration itself, independently of any effective catalog. */
export function referenceCheckOptions(root: string, check: string, project?: string) {
  return { queryKey: ['check-catalog-check', root, project ?? null, check] as const, staleTime: OPENING_READ_MS,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      api.request(route('checklist/get', { check, ...project !== undefined && { project } }), checkGetResultSchema, signal) };
}

/** One check as `checklist get` reads it in a project's catalog. */
export function useCatalogCheck(project: string, check: string, enabled: boolean) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ ...referenceCheckOptions(root, check, project), enabled: !!root && enabled });
}

/** A folder and its ancestors: opened on the way to a check's folder. */
export const pathTree = (path: string | null | undefined) =>
  path ? path.split('/').map((_part, index, parts) => parts.slice(0, index + 1).join('/')) : [];

const over = (read: UseQueryResult) => read.data !== undefined || read.isError || read.fetchStatus === 'paused';

/**
 * Whether the list for these conditions can be drawn with `folders` and `checks` open, at `check`: what of them is in
 * sight is all here (or could not be read), so it is drawn whole, open at its place, rather than unfolded read by read.
 */
export function useCatalogDrawable(project: string, { check = '', folders, checks, scope, text = '' }: {
  check?: string; folders: ReadonlySet<string>; checks: ReadonlySet<string>; scope: CheckScopeFilter; text?: string;
}) {
  const root = useWorkspaceInfo(info => info.root);
  const detail = useCatalogCheck(project, check, !!check);
  // A search's matches are one list, whatever folders are open behind it; a folder open inside a closed one is not in sight.
  const inSight = text ? [] : [...folders].filter(path => pathTree(path).every(each => folders.has(each)));
  const reads = useQueries({ queries: ['', ...inSight].map(under => ({ ...folderOptions(root, project, under, text, scope), enabled: !!root })) });
  const opened = new Set(reads.flatMap(read => read.data?.checks ?? []).map(each => each.id).filter(id => checks.has(id)));
  const details = useQueries({ queries: [...opened].map(id => ({ ...referenceCheckOptions(root, id, project), enabled: !!root })) });
  return (!check || over(detail)) && reads.every(over) && details.every(over);
}
