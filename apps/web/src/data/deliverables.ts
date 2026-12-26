import type { QueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import { deliverableFrame, deliverableOverview } from "@alpacawork/contract";
import { commandRoute } from "@alpacawork/contract/command-path";
import { OPENING_READ_MS, readDemandPending } from "./read-demand";
import { api, readDeliverable } from "./resources";

/** Single authoritative query key and fetch options for deliverable reads, shared by hooks, cache readers and the read scheduler. */
export function deliverableReadOptions<T>(root: string, schema: z.ZodType<T>, params: Record<string, string>, task = params.task ?? null) {
  const search = new URLSearchParams(params).toString();
  const queryKey = ["deliverables", root, search, task] as const;
  return {
    queryKey,
    // Reopen from cache unless a task update still needs a read after the last response.
    staleTime: (query: Parameters<typeof readDemandPending>[0]) => readDemandPending(query) ? 0 : params.from || params.item ? OPENING_READ_MS : Infinity,
    queryFn: ({ client, signal }: { client: QueryClient; signal: AbortSignal }) =>
      readDeliverable(client, queryKey, signal, () => api.request(commandRoute("deliverable/get") + "?" + search, schema, signal)),
  };
}

/** One version of a deliverable (the latest without `version`), as an embedded frame shows it. */
export const deliverableFrameOptions = (root: string, { id, version }: { id: string; version?: number }) =>
  deliverableReadOptions(root, deliverableFrame, version ? { id, version: String(version) } : { id });

/** A Task's deliverables, as its side column lists them. */
export const taskDeliverablesOptions = (root: string, task: string) =>
  deliverableReadOptions(root, deliverableOverview, { task, active: "true", turns: "true" });
