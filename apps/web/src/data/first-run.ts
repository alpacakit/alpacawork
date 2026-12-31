import { queryOptions, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { firstRunRequestSchema, firstRunResponseSchema, type FirstRunChange } from "@alpacawork/contract";
import { workspaceWriteBasis } from "./connection";
import { useWorkspaceInfo } from "./queries";
import { api } from "./resources";

const firstRunKey = (root: string | undefined) => ["first-run", root] as const;

/** The setup of this workspace (`state: null` for one made before setup existed: nothing to set up). */
const firstRunRead = (root: string | undefined) => queryOptions({
  queryKey: firstRunKey(root),
  queryFn: ({ signal }) => api.request("first-run", firstRunResponseSchema, signal),
  staleTime: Infinity,
});
export const useFirstRun = () => useQuery(firstRunRead(useWorkspaceInfo((info) => info.root)));

/** Writes one change; the answer is the state as saved, which the read shows from then on. */
export async function changeFirstRun(client: QueryClient, root: string | undefined, change: FirstRunChange) {
  const saved = await api.request("first-run", firstRunResponseSchema, undefined,
    firstRunRequestSchema.parse({ change }), crypto.randomUUID(), workspaceWriteBasis());
  client.setQueryData(firstRunKey(root), saved);
  return saved;
}
export function useFirstRunChange() {
  const client = useQueryClient();
  const root = useWorkspaceInfo((info) => info.root);
  return useMutation({ meta: { errorToast: false },
    mutationFn: (change: FirstRunChange) => changeFirstRun(client, root, change),
  });
}
