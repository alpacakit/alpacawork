import { useEffect, useMemo, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { z } from "zod";
import {
  deliverableChecks,
  deliverableComparison,
  deliverableFrame,
  deliverableReadResult,
  deliverableSummary,
  totalTokenCounters,
} from "@alpacawork/contract";
import { commandRoute } from "@alpacawork/contract/command-path";
import { useWorkspaceInfo } from "@/data/queries";
import { api, FILE_READ_BYTES } from "@/data/resources";
import { decodeText } from "@/domain/text-bytes";
import { versionEvidence } from "./deliverable-evidence";

export const historyPage = deliverableReadResult.options[1];
export type HistoryRow = ReturnType<typeof historyPage.parse>[number];
export type HistoryFilter = "all" | "verdict";

const listSchema = z.array(deliverableSummary);
const EMPTY_NEEDLES: readonly string[] = [];

export function useDeliverableRead<T>(schema: z.ZodType<T>, params: Record<string, string>, enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  const search = new URLSearchParams(params).toString();
  return useQuery({
    queryKey: ["deliverables", root, search, params.task ?? null],
    enabled: enabled && !!root,
    staleTime: params.version ? Infinity : 0,
    queryFn: ({ signal }) => api.request(commandRoute("deliverable/get") + "?" + search, schema, signal),
  });
}

export function useDeliverableFrameRead(id: string, version?: number, enabled = true) {
  return useDeliverableRead(deliverableFrame, version ? { id, version: String(version) } : { id }, enabled);
}

/** Both sides of a comparison share a single check history. */
export function useDeliverableReviews(
  id: string,
  version: number | undefined,
  { base, enabled = true }: { base?: number | null; enabled?: boolean } = {},
) {
  const checks = useDeliverableRead(deliverableChecks, { id, checks: "true" }, enabled);
  const review = useMemo(() => versionEvidence(checks.data, id, version), [checks.data, id, version]);
  const previous = useMemo(() => versionEvidence(checks.data, id, base ?? undefined), [checks.data, id, base]);
  return { review, previous };
}

export function useTaskDeliverables(task?: string) {
  return useDeliverableRead(listSchema, { task: task ?? "", active: "true" }, !!task);
}

export function useDeliverableHistory(id: string, task: string, filter: HistoryFilter) {
  const root = useWorkspaceInfo(info => info.root);
  return useInfiniteQuery({
    queryKey: ["deliverables", root, id + "/history", task, filter],
    initialPageParam: 0,
    enabled: !!root,
    queryFn: ({ pageParam, signal }) => {
      const search = new URLSearchParams({ id, versions: "true", limit: "200" });
      if (filter === "verdict") search.set("only", "verdict");
      if (pageParam) search.set("before", String(pageParam));
      return api.request(commandRoute("deliverable/get") + "?" + search, historyPage, signal);
    },
    getNextPageParam: page => (page.length === 200 && page.at(-1)!.number > 1 ? page.at(-1)!.number : undefined),
  });
}

export function useDeliverableBytes(url: string | null | undefined, enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({
    queryKey: ["deliverable-content", root, url ?? ""],
    enabled: enabled && !!root && !!url,
    staleTime: Infinity,
    queryFn: ({ signal }) => api.requestBytes(url!, FILE_READ_BYTES, signal),
  });
}

/** Loads non-empty lines from a text evidence excerpt URL for highlighting offending text lines. */
export function useEvidenceNeedles(excerptUrl?: string | null): readonly string[] {
  const excerptQuery = useDeliverableBytes(excerptUrl, !!excerptUrl);
  return useMemo(() => {
    if (!excerptQuery.data) return EMPTY_NEEDLES;
    const raw = decodeText(excerptQuery.data)?.trim();
    if (!raw) return EMPTY_NEEDLES;
    return raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  }, [excerptQuery.data]);
}

export function lineMatchesEvidence(line: string, needles: readonly string[]): boolean {
  const candidate = line.trim();
  if (!candidate || needles.length === 0) return false;
  return needles.some(needle => candidate.includes(needle));
}

/** Loads a text deliverable and computes line indices matching optional text evidence. */
export function useHighlightedLines(url: string, excerptUrl?: string | null) {
  const contentQuery = useDeliverableBytes(url, true);
  const needles = useEvidenceNeedles(excerptUrl);

  const lines = useMemo(() => {
    const raw = contentQuery.data ? decodeText(contentQuery.data) : null;
    if (raw === null) return null;
    return raw.split(/\r?\n/);
  }, [contentQuery.data]);

  const highlightSet = useMemo(() => {
    const set = new Set<number>();
    if (!lines || needles.length === 0) return set;
    for (let i = 0; i < lines.length; i++) {
      if (lineMatchesEvidence(lines[i]!, needles)) set.add(i);
    }
    return set;
  }, [lines, needles]);

  return { contentQuery, lines, highlightSet };
}

/**
 * Shared frame/comparison read and derived part/token state used by both DeliverableStage and DeliverableFrame.
 */
export function useDeliverableFrameState({
  id,
  version,
  against,
  comparing,
  label,
  retainPrevious = false,
}: {
  id: string;
  version?: number;
  against?: number;
  comparing: boolean;
  label?: string;
  retainPrevious?: boolean;
}) {
  const read = useDeliverableFrameRead(id, version);
  const [held, setHeld] = useState<typeof read.data>(undefined);
  useEffect(() => {
    if (retainPrevious && read.data) setHeld(read.data);
  }, [retainPrevious, read.data]);

  const data = read.data ?? (retainPrevious && held?.deliverable.id === id ? held : undefined);
  const current = data?.version ?? null;
  const run = data?.run ?? null;
  const base = against ?? current?.based_on ?? (current && current.number > 1 ? current.number - 1 : null);

  const comparison = useDeliverableRead(
    deliverableComparison,
    { id, from: String(base), to: String(current?.number) },
    comparing && !!base && !!current,
  );

  const changeParts = data ? data.parts.filter(p => p.role === "change") : [];
  const wholeParts = data ? data.parts.filter(p => p.role === "whole") : [];
  const displayParts = wholeParts.length > 0 ? wholeParts : changeParts;
  const compared = comparison.data?.parts ?? [];
  const wholePairs = compared.filter(p => p.from?.role === "whole" || p.to?.role === "whole");
  // Evidence can consist solely of a crop. Use the same fallback as the single-version view.
  const pairs = wholePairs.length > 0 ? wholePairs : compared;
  const canCompare = !!base && !!current;
  const isComparing = comparing && canCompare;
  const options = (isComparing ? pairs : displayParts).map(p => p.label);
  const selected = label && options.includes(label) ? label : options[0];
  const part = displayParts.find(p => p.label === selected) ?? null;
  const pair = pairs.find(p => p.label === selected) ?? pairs[0] ?? null;

  const taskId = typeof data?.deliverable.task_id === "string" ? data.deliverable.task_id : "";

  const { input, cacheRead, cacheWrite, output } = run?.usage ?? {};
  const tokens =
    input?.run != null && cacheRead?.run != null && cacheWrite?.run != null && output?.run != null
      ? totalTokenCounters({
          input: input.run,
          cacheRead: cacheRead.run,
          cacheWrite: cacheWrite.run,
          output: output.run,
        })
      : null;

  return {
    read,
    comparison,
    data,
    current,
    run,
    base,
    changeParts: pair?.to?.role === "change" ? changeParts.filter(p => p.label !== pair.label) : changeParts,
    displayParts,
    pairs,
    canCompare,
    isComparing,
    options,
    selected,
    part,
    pair,
    taskId,
    tokens,
  };
}
