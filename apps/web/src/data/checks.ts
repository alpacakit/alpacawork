import { commandRoute } from '@alpacawork/contract/command-path';
import type { z } from 'zod';
import { useQuery } from '@tanstack/react-query';
import { checkGetResultSchema, checkListResultSchema } from '@alpacawork/contract';
import { api } from './resources';
import { useWorkspaceInfo } from './queries';

const route = (name: 'checklist/list' | 'checklist/get', input: Record<string, string>) =>
  `${commandRoute(name)}?${new URLSearchParams(input)}`;

/** Which registration scope the list shows: all, the global checks, or the current and ancestor projects' checks. */
export type CheckScopeFilter = 'all' | 'global' | 'project';
type CheckListData = z.output<typeof checkListResultSchema> & { text: string; scope: CheckScopeFilter };

/**
 * One folder of the checks a project can use (`checklist list --under`): its own, its ancestors' and the global ones,
 * the folders right under it and the checks right in it. `under` "" is the top. With `text`, the checks and folders
 * anywhere under it whose words hold it. `scope` narrows to global or project checks; read afresh each time it is opened.
 */
export function useCheckFolder(project: string, under: string, text = '', scope: CheckScopeFilter = 'all', enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ queryKey: ['check-catalog', root, project, under, text, scope] as const, enabled: !!root && enabled, staleTime: 0,
    // Keep the last list while new words are read, but never across another scope or folder: rows and counts from
    // another condition would stand under the new choice. The condition a list was found for travels with it.
    placeholderData: (previous: CheckListData | undefined, previousQuery) => {
      const key = previousQuery?.queryKey;
      return key && key[1] === root && key[2] === project && key[3] === under && key[5] === scope ? previous : undefined;
    },
    queryFn: async ({ signal }): Promise<CheckListData> => ({ text, scope,
      ...await api.request(route('checklist/list', { project, ...under && { under }, ...text && { text }, ...scope !== 'all' && { scope } }),
        checkListResultSchema, signal) }) });
}

/** Without a project, read the registration itself, independently of any effective catalog. */
export function referenceCheckOptions(root: string, check: string, project?: string) {
  return { queryKey: ['check-catalog-check', root, project ?? null, check] as const, staleTime: 0,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      api.request(route('checklist/get', { check, ...project !== undefined && { project } }), checkGetResultSchema, signal) };
}

/** One check as `checklist get` reads it in a project's catalog. */
export function useCatalogCheck(project: string, check: string, enabled: boolean) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ ...referenceCheckOptions(root, check, project), enabled: !!root && enabled });
}
