import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { deliverableReadResult, deliverableSummary } from "@alpacawork/contract";
import { commandRoute } from "@alpacawork/contract/command-path";
import { useWorkspaceInfo } from "@/data/queries";
import { api } from "@/data/resources";

export const historyPage = deliverableReadResult.options[1];
const listSchema = z.array(deliverableSummary);
export function useDeliverableRead<T>(schema: z.ZodType<T>, params: Record<string, string>, enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  const search = new URLSearchParams(params).toString();
  return useQuery({ queryKey: ["deliverables", root, search, params.task ?? null], enabled: enabled && !!root,
    staleTime: params.version ? Infinity : 0,
    queryFn: ({ signal }) => api.request(commandRoute("deliverable/get") + "?" + search, schema, signal) });
}
export function useTaskDeliverables(task?: string) {
  return useDeliverableRead(listSchema, { task: task ?? "", active: "true" }, !!task);
}

