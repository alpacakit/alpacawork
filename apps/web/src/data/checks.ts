import { commandRoute } from '@alpacawork/contract/command-path';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { checkGetResultSchema, checkListResultSchema } from '@alpacawork/contract';
import { api } from './resources';
import { useWorkspaceInfo } from './queries';

const route = (name: 'checklist/list' | 'checklist/get', input: Record<string, string>) =>
  `${commandRoute(name)}?${new URLSearchParams(input)}`;

/** Which registration scope the list shows: all, the global checks, or the current and ancestor projects' checks. */
export type CheckScopeFilter = 'all' | 'global' | 'project';

/**
 * One folder of the checks a project can use (`checklist list --under`): its own, its ancestors' and the global ones,
 * the folders right under it and the checks right in it. `under` "" is the top. With `text`, the checks and folders
 * anywhere under it whose words hold it. `scope` narrows to global or project checks; read afresh each time it is opened.
 */
export function useCheckFolder(project: string, under: string, text = '', scope: CheckScopeFilter = 'all', enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ queryKey: ['check-catalog', root, project, under, text, scope] as const, enabled: !!root && enabled, staleTime: 0,
    placeholderData: keepPreviousData,
    // The words a list was found for travel with it, so a list kept on the page while new words are read is still drawn
    // as the list it is (a search's flat matches, or a folder's rows), not as the one asked for next.
    queryFn: async ({ signal }) => ({ text,
      ...await api.request(route('checklist/list', { project, ...under && { under }, ...text && { text }, ...scope !== 'all' && { scope } }),
        checkListResultSchema, signal) }) });
}

/** One check as `checklist get` reads it: its pass condition, how it is checked and the tasks it came from. */
export function useCatalogCheck(project: string, check: string, enabled: boolean) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ queryKey: ['check-catalog-check', root, project, check] as const, enabled: !!root && enabled, staleTime: 0,
    queryFn: ({ signal }) => api.request(route('checklist/get', { project, check }), checkGetResultSchema, signal) });
}
