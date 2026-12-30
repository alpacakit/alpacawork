import { queryOptions } from '@tanstack/react-query';
import { modelRulesReadResultSchema } from '@alpacawork/contract';
import { commandRoute } from '@alpacawork/contract/command-path';
import { api } from '@/data/resources';
import type { Scope } from './model-draft';

/** The model rules a scope's settings are edited from. */
export const modelSettingsQuery = (root: string | undefined, scope: Scope) => queryOptions({
  queryKey: ['model-settings', root, scope],
  staleTime: 0,
  queryFn: ({ signal }) => api.request(
    commandRoute('model/rules/list') + '?' + new URLSearchParams({ editor: 'settings', ...(scope && { project: scope }) }),
    modelRulesReadResultSchema,
    signal,
  ),
});
