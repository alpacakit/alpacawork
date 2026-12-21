import { useCallback, useEffect, useMemo, useState } from "react";
import { keepPreviousData, useInfiniteQuery, useQueries, useQuery, type QueryClient, type UseQueryOptions } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { z } from "zod";
import {
  checkItemHistory,
  deliverableChecks,
  deliverableComparison,
  deliverableFrame,
  deliverableReadResult,
  deliverableSummary,
} from "@alpacawork/contract";
import { commandRoute } from "@alpacawork/contract/command-path";
import type { deliverableReference } from "@alpacawork/contract/report-media";
import { useWorkspaceInfo } from "@/data/queries";
import { readDemandPending } from "@/data/read-demand";
import { api, FILE_READ_BYTES, readDeliverable } from "@/data/resources";
import { deliverableMediumId } from "@/domain/markdown";
import { decodeText } from "@/domain/text-bytes";
import type { DeliverableMode } from "@/domain/viewer-target";
import { hasActiveNg, versionEvidence } from "./deliverable-evidence";
import {
  defaultCompareAgainst,
  resolveDeliverableMediaSlides,
  resolveDeliverableView,
  toSliderImages,
  type DeliverableFrameOverride,
} from "./deliverable-view";
import type { SliderImage } from "./ImageSlider";

export const historyPage = deliverableReadResult.options[1];
export type HistoryRow = ReturnType<typeof historyPage.parse>[number];
export type HistoryFilter = "all" | "verdict";

const listSchema = z.array(deliverableSummary);
const EMPTY_NEEDLES: readonly string[] = [];
const deliverableChecksParams = (id: string) => ({ id, checks: "true", all: "true" });
const frameTask = (frame: DeliverableFrameData | undefined) =>
  typeof frame?.deliverable.task_id === "string" ? frame.deliverable.task_id : "";

/** Single authoritative query key and fetch options for deliverable reads, shared by hooks and cache readers. */
export function useCheckItemHistory(task: string, item: string, seq?: number, keepPrevious = false) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({
    ...deliverableReadOptions(root, checkItemHistory, { task, item, ...(seq === undefined ? {} : { at: String(seq) }) }),
    enabled: !!(root && task && item),
    placeholderData: keepPrevious ? keepPreviousData : undefined,
  });
}

export function deliverableReadOptions<T>(root: string, schema: z.ZodType<T>, params: Record<string, string>, task = params.task ?? null) {
  const search = new URLSearchParams(params).toString();
  const queryKey = ["deliverables", root, search, task] as const;
  return {
    queryKey,
    // Reopen from cache unless a task update still needs a read after the last response.
    staleTime: params.from || params.item ? 0 : (query: Parameters<typeof readDemandPending>[0]) => readDemandPending(query) ? 0 : Infinity,
    queryFn: ({ client, signal }: { client: QueryClient; signal: AbortSignal }) =>
      readDeliverable(client, queryKey, signal, () => api.request(commandRoute("deliverable/get") + "?" + search, schema, signal)),
  };
}

export function useDeliverableRead<T>(
  schema: z.ZodType<T>,
  params: Record<string, string>,
  enabled = true,
  options?: { task?: string } & Pick<UseQueryOptions<T>, "staleTime" | "refetchInterval">,
) {
  const root = useWorkspaceInfo(info => info.root);
  const { task, ...freshness } = options ?? {};
  return useQuery({
    ...deliverableReadOptions(root, schema, params, task),
    ...freshness,
    enabled: enabled && !!root,
  });
}

export type ParsedDeliverableRef = NonNullable<ReturnType<typeof deliverableReference>>;
export type DeliverableFrameData = z.infer<typeof deliverableFrame>;
export type DeliverableComparisonData = z.infer<typeof deliverableComparison>;
export type DeliverableChecksData = z.infer<typeof deliverableChecks>;

/**
 * Single authoritative Owner for deriving a deliverable frame's base version, resolved view,
 * comparison/check fetch conditions, and display heading — shared by DeliverableFrame,
 * DeliverableStage, cached gallery slide resolution, and deep-link preloading.
 */
export function deriveDeliverableFrame({
  data,
  comparison,
  requestedMode,
  requestedPart,
  against,
  caption,
}: {
  data: DeliverableFrameData | undefined;
  comparison?: DeliverableComparisonData | null;
  requestedMode?: DeliverableMode | null;
  requestedPart?: string | null;
  against?: number | null;
  caption?: string;
}) {
  const current = data?.version ?? null;
  const base = defaultCompareAgainst(current, against);
  const parts = data?.parts ?? [];

  // Resolve preliminary mode before comparison loads so compare queries trigger only when needed.
  const preliminary = resolveDeliverableView({
    requestedMode,
    requestedPart,
    against,
    version: current,
    parts,
    base,
  });
  const needsComparison = preliminary.mode === "compare" && !!base && !!current;
  const view = comparison
    ? resolveDeliverableView({
        requestedMode,
        requestedPart,
        against,
        version: current,
        parts,
        base,
        comparisonParts: comparison.parts,
      })
    : preliminary;
  const needsChecks = view.mode === "compare" || hasActiveNg(data?.verdicts ?? []);

  const name = data?.deliverable.name ?? "";
  const trimmedCaption = caption?.trim();
  const named = trimmedCaption || (requestedPart && view.options.length > 1 ? view.part?.label : undefined);
  const lead = named && named !== name ? named : undefined;

  return {
    current,
    base,
    view,
    needsComparison,
    needsChecks,
    name,
    lead,
    displayTitle: lead ?? name,
  };
}

/**
 * Resolves the slider slides for an embedded deliverable from already-cached React Query data.
 * Delegates view/title/check derivation to `deriveDeliverableFrame` (same single Owner as DeliverableFrame).
 */
export function resolveCachedDeliverableSlides(
  ref: ParsedDeliverableRef,
  {
    key,
    occurrence,
    caption,
    root,
    queryClient,
    override,
    t,
  }: {
    key: string;
    occurrence: number;
    caption?: string;
    root: string;
    queryClient: QueryClient;
    override?: DeliverableFrameOverride;
    t: TFunction<"reader">;
  },
): SliderImage[] {
  if (!root) return [];
  const frameParams: Record<string, string> = ref.version ? { id: ref.id, version: String(ref.version) } : { id: ref.id };
  const data = queryClient.getQueryData<DeliverableFrameData>(
    deliverableReadOptions(root, deliverableFrame, frameParams).queryKey,
  );
  if (!data?.version) return [];

  const requestedMode = override?.mode ?? ref.show;
  const effectiveAgainst = override?.against ?? ref.against;
  const initial = deriveDeliverableFrame({
    data,
    requestedMode,
    requestedPart: ref.part,
    against: effectiveAgainst,
    caption,
  });
  const comparison = initial.needsComparison && initial.base && initial.current
    ? queryClient.getQueryData<DeliverableComparisonData>(
      deliverableReadOptions(root, deliverableComparison, {
        id: ref.id,
        from: String(initial.base),
        to: String(initial.current.number),
      }).queryKey,
    )
    : undefined;
  const derived = comparison
    ? deriveDeliverableFrame({
        data,
        comparison,
        requestedMode,
        requestedPart: ref.part,
        against: effectiveAgainst,
        caption,
      })
    : initial;
  if (!derived.current) return [];

  const checks = derived.needsChecks
    ? queryClient.getQueryData<DeliverableChecksData>(
      deliverableReadOptions(root, deliverableChecks, deliverableChecksParams(ref.id), frameTask(data)).queryKey,
    )
    : undefined;
  const review = versionEvidence(checks, ref.id, derived.current.number);
  const previous = versionEvidence(
    checks,
    ref.id,
    derived.view.mode === "compare" ? derived.base ?? undefined : undefined,
    "final",
  );

  const slides = resolveDeliverableMediaSlides({
    id: ref.id,
    version: derived.current.number,
    base: derived.base,
    title: derived.displayTitle,
    view: derived.view,
    scope: "frame",
    compareWhole: override?.compareWhole,
    formatVersion: n => t("deliverable.version", { n }),
    currentNgAnnotations: review.annotationsForLabel,
    previousNgAnnotations: previous.annotationsForLabel,
  });
  return toSliderImages(slides, index => deliverableMediumId(key, occurrence, index));
}

/**
 * Ensures the queries needed to resolve a deep-linked deliverable slide are fetched (even when its report row is
 * collapsed). Returns true while a required query is still in flight so the URL is not cleared prematurely.
 */
export function ensureDeliverableSlidesLoaded(
  ref: ParsedDeliverableRef,
  {
    root,
    queryClient,
    override,
  }: {
    root: string;
    queryClient: QueryClient;
    override?: DeliverableFrameOverride;
  },
): boolean {
  if (!root) return false;
  const ensureQuery = <T,>(opts: ReturnType<typeof deliverableReadOptions<T>>): { pending: boolean; data?: T } => {
    const state = queryClient.getQueryState<T>(opts.queryKey);
    if (!state) {
      void queryClient.prefetchQuery(opts);
      return { pending: true };
    }
    return { pending: state.status === "pending", data: state.data };
  };

  const frameParams: Record<string, string> = ref.version ? { id: ref.id, version: String(ref.version) } : { id: ref.id };
  const frameQuery = ensureQuery(deliverableReadOptions(root, deliverableFrame, frameParams));
  if (frameQuery.pending) return true;
  if (!frameQuery.data?.version) return false;

  const derived = deriveDeliverableFrame({
    data: frameQuery.data,
    requestedMode: override?.mode ?? ref.show,
    requestedPart: ref.part,
    against: override?.against ?? ref.against,
  });
  if (!derived.current) return false;

  let pending = false;
  if (derived.needsComparison && derived.base) {
    const compareQuery = ensureQuery(deliverableReadOptions(root, deliverableComparison, {
      id: ref.id,
      from: String(derived.base),
      to: String(derived.current.number),
    }));
    if (compareQuery.pending) pending = true;
  }
  if (derived.needsChecks) {
    const checksQuery = ensureQuery(deliverableReadOptions(root, deliverableChecks, deliverableChecksParams(ref.id), frameTask(frameQuery.data)));
    if (checksQuery.pending) pending = true;
  }
  return pending;
}

/** Both sides of a comparison share a single check history. */
export function useDeliverableReviews(
  id: string,
  version: number | undefined,
  { task, base, enabled = true }: { task: string; base?: number | null; enabled?: boolean },
) {
  const checks = useDeliverableRead(deliverableChecks, deliverableChecksParams(id), enabled && !!task, { task });
  const review = useMemo(() => versionEvidence(checks.data, id, version), [checks.data, id, version]);
  const previous = useMemo(() => versionEvidence(checks.data, id, base ?? undefined, "final"), [checks.data, id, base]);
  return { review, previous };
}

export function useTaskDeliverables(task?: string) {
  return useDeliverableRead(listSchema, { task: task ?? "", active: "true" }, !!task);
}

/**
 * Every listed deliverable's versions, by deliverable ID, for placing them in turns; `undefined` until all are read.
 * One read per deliverable (the newest 200 versions each), shared with nothing else.
 */
export function useTaskDeliverableVersions(task: string, ids: readonly string[]) {
  const root = useWorkspaceInfo(info => info.root);
  // A combine that keeps its identity lets the query layer hand back the same map until a version list changes.
  const combine = useCallback((results: readonly { data?: HistoryRow[] }[]) => results.every(result => result.data)
    ? new Map(ids.map((id, index) => [id, results[index]!.data!]))
    : undefined, [ids]);
  return useQueries({
    queries: ids.map(id => ({
      ...deliverableReadOptions(root, historyPage, { id, versions: "true", limit: "200" }, task),
      enabled: !!root && !!task,
    })),
    combine,
  });
}

export function useDeliverableHistory(id: string, task: string, filter: HistoryFilter) {
  const root = useWorkspaceInfo(info => info.root);
  return useInfiniteQuery({
    queryKey: ["deliverables", root, id + "/history", task, filter],
    initialPageParam: 0,
    enabled: !!root,
    queryFn: ({ client, pageParam, queryKey, signal }) => {
      const search = new URLSearchParams({ id, versions: "true", limit: "200" });
      if (filter === "verdict") search.set("only", "verdict");
      if (pageParam) search.set("before", String(pageParam));
      return readDeliverable(client, queryKey, signal, () =>
        api.request(commandRoute("deliverable/get") + "?" + search, historyPage, signal));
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
 * Shared frame/comparison read and derived view and part state for DeliverableStage and DeliverableFrame.
 */
export function useDeliverableFrameState({
  id,
  version,
  against,
  requestedMode,
  label,
  caption,
  retainPrevious = false,
}: {
  id: string;
  version?: number;
  against?: number;
  requestedMode?: DeliverableMode | null;
  label?: string;
  caption?: string;
  retainPrevious?: boolean;
}) {
  const read = useDeliverableRead(
    deliverableFrame,
    version ? { id, version: String(version) } : { id },
    true,
    {
      staleTime: query => (query.state.data?.run?.endedAt === null || readDemandPending(query)) ? 0 : Infinity,
      refetchInterval: query => query.state.data?.run?.endedAt === null ? 30_000 : false,
    },
  );
  const [held, setHeld] = useState<typeof read.data>(undefined);
  useEffect(() => {
    if (retainPrevious && read.data) setHeld(read.data);
  }, [retainPrevious, read.data]);

  const data = read.data ?? (retainPrevious && held?.deliverable.id === id ? held : undefined);
  const run = data?.run ?? null;
  const initial = deriveDeliverableFrame({
    data,
    requestedMode,
    requestedPart: label,
    against,
    caption,
  });

  const comparison = useDeliverableRead(
    deliverableComparison,
    { id, from: String(initial.base), to: String(initial.current?.number) },
    initial.needsComparison,
  );

  const derived = comparison.data
    ? deriveDeliverableFrame({
        data,
        comparison: comparison.data,
        requestedMode,
        requestedPart: label,
        against,
        caption,
      })
    : initial;

  const taskId = frameTask(data);

  return {
    read,
    comparison,
    data,
    current: derived.current,
    run,
    base: derived.base,
    ...derived.view,
    needsChecks: derived.needsChecks,
    name: derived.name,
    lead: derived.lead,
    displayTitle: derived.displayTitle,
    isComparing: derived.view.mode === "compare",
    canCompare: derived.view.available.compare,
    taskId,
  };
}
