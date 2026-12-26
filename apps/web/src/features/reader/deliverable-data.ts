import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient, type QueryClient, type UseQueryOptions } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import type { z } from "zod";
import {
  checkItemHistory,
  deliverableChecks,
  deliverableComparison,
  deliverableFrame,
  deliverableOverview,
  deliverableReadResult,
  type DeliverableOverviewTurn,
} from "@alpacawork/contract";
import { commandRoute } from "@alpacawork/contract/command-path";
import type { deliverableReference } from "@alpacawork/contract/report-media";
import { useWorkspaceInfo } from "@/data/queries";
import { readDemandPending } from "@/data/read-demand";
import { deliverableFrameOptions, deliverableReadOptions, taskDeliverablesOptions } from "@/data/deliverables";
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
  type DeliverableMediaSlide,
} from "./deliverable-view";
import type { SliderImage } from "./ImageSlider";
import { measureMedia, mediaMeasured } from "./media-size";

export const historyPage = deliverableReadResult.options[1];
export type HistoryRow = ReturnType<typeof historyPage.parse>[number];
export type HistoryFilter = "all" | "verdict";

const EMPTY_NEEDLES: readonly string[] = [];
const deliverableChecksParams = (id: string) => ({ id, checks: "true", all: "true" });
const frameTask = (frame: DeliverableFrameData | undefined) =>
  typeof frame?.deliverable.task_id === "string" ? frame.deliverable.task_id : "";

export function useCheckItemHistory(task: string, item: string, seq?: number, keepPrevious = false) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({
    ...deliverableReadOptions(root, checkItemHistory, { task, item, ...(seq === undefined ? {} : { at: String(seq) }) }),
    enabled: !!(root && task && item),
    placeholderData: keepPrevious ? keepPreviousData : undefined,
  });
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
 * The pictures and videos an embedded deliverable shows, from already-cached React Query data.
 * Delegates view/title/check derivation to `deriveDeliverableFrame` (same single Owner as DeliverableFrame).
 */
export function cachedFrameMedia(
  ref: ParsedDeliverableRef,
  {
    caption,
    root,
    queryClient,
    override,
    formatVersion = String,
  }: {
    caption?: string;
    root: string;
    queryClient: QueryClient;
    override?: DeliverableFrameOverride;
    formatVersion?: (n: number) => string;
  },
): DeliverableMediaSlide[] {
  if (!root) return [];
  const data = queryClient.getQueryData<DeliverableFrameData>(deliverableFrameOptions(root, ref).queryKey);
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

  return resolveDeliverableMediaSlides({
    id: ref.id,
    version: derived.current.number,
    base: derived.base,
    title: derived.displayTitle,
    view: derived.view,
    scope: "frame",
    compareWhole: override?.compareWhole,
    formatVersion,
    currentNgAnnotations: review.annotationsForLabel,
    previousNgAnnotations: previous.annotationsForLabel,
  });
}

/** The slider slides of an embedded deliverable, named by its place in the Markdown body. */
export function resolveCachedDeliverableSlides(
  ref: ParsedDeliverableRef,
  { key, occurrence, t, ...from }: Omit<Parameters<typeof cachedFrameMedia>[1], "formatVersion"> & {
    key: string;
    occurrence: number;
    t: TFunction<"reader">;
  },
): SliderImage[] {
  return toSliderImages(cachedFrameMedia(ref, { ...from, formatVersion: n => t("deliverable.version", { n }) }),
    index => deliverableMediumId(key, occurrence, index));
}

/** Where a frame is read from. `reviews`: whether its own check results are drawn in it (not inside a check, which has its own). */
type FrameSource = { root: string; queryClient: QueryClient; override?: DeliverableFrameOverride; reviews?: boolean };

/**
 * The reads an embedded deliverable draws from that have not answered yet, as far as what is held tells: its frame,
 * then the comparison and the checks that frame calls for.
 */
export function unansweredFrameReads(
  ref: ParsedDeliverableRef,
  { root, queryClient, override, reviews = true }: FrameSource,
) {
  if (!root) return [];
  const unanswered = <T,>(options: ReturnType<typeof deliverableReadOptions<T>>) =>
    (queryClient.getQueryState(options.queryKey)?.status ?? "pending") === "pending" ? [options] : [];
  const frame = deliverableFrameOptions(root, ref);
  const data = queryClient.getQueryData<DeliverableFrameData>(frame.queryKey);
  if (!data) return unanswered(frame);
  const derived = deriveDeliverableFrame({
    data,
    requestedMode: override?.mode ?? ref.show,
    requestedPart: ref.part,
    against: override?.against ?? ref.against,
  });
  if (!derived.current) return [];
  return [
    ...derived.needsComparison && derived.base ? unanswered(deliverableReadOptions(root, deliverableComparison, {
      id: ref.id,
      from: String(derived.base),
      to: String(derived.current.number),
    })) : [],
    ...reviews && derived.needsChecks ? unanswered(deliverableReadOptions(root, deliverableChecks, deliverableChecksParams(ref.id), frameTask(data))) : [],
  ];
}

/** How long what is here waits for the deliverable frames in it: past this, the frames come after it. */
export const FRAMES_WAIT_MS = 300;

/**
 * How long an opened tab waits to be drawn whole: past this, it is drawn as its parts arrive. Longer than the wait above,
 * since its reads follow one another and the tab before it stands in its place meanwhile.
 */
export const TAB_WAIT_MS = 1_000;

/** Whether a frame can be drawn whole: its reads are over, and the room of what it shows is known. */
export const frameDrawable = (ref: ParsedDeliverableRef, from: FrameSource) =>
  !unansweredFrameReads(ref, from).length && cachedFrameMedia(ref, from).every(mediaMeasured);

/** Reads a frame until it can be drawn whole: its version, what that version calls for, then the size of what it shows. */
export async function readFrame(
  ref: ParsedDeliverableRef,
  from: FrameSource,
  wanted: () => boolean,
  read: (options: ReturnType<typeof unansweredFrameReads>[number]) => Promise<unknown>,
) {
  for (let step = 0; step < 2 && wanted(); step++) await Promise.all(unansweredFrameReads(ref, from).map(read));
  if (wanted()) await Promise.all(cachedFrameMedia(ref, from).map(measureMedia));
}

/** Whether what stands around this frame can be drawn with it: the frame is whole, or has been waited for long enough. */
export function useFrameDrawable(ref: ParsedDeliverableRef | null, { reviews = true, compareWhole }: { reviews?: boolean; compareWhole?: boolean } = {}) {
  const queryClient = useQueryClient(), root = useWorkspaceInfo(info => info.root);
  const key = ref && JSON.stringify(ref);
  const [over, setOver] = useState<string | null>(null);
  const from = { root: root ?? "", queryClient, reviews, override: { compareWhole } };
  const drawable = !ref || over === key || !!root && frameDrawable(ref, from);
  useEffect(() => {
    if (drawable || !ref || !root) return;
    let current = true;
    const done = () => { if (current) setOver(key); };
    const timer = setTimeout(done, TAB_WAIT_MS);
    void readFrame(ref, from, () => current, options =>
      queryClient.prefetchQuery(options as Parameters<QueryClient["prefetchQuery"]>[0])).then(done);
    return () => { current = false; clearTimeout(timer); };
  }, [drawable, key, root, queryClient, reviews, compareWhole]);
  return drawable;
}

/**
 * Ensures the queries needed to resolve a deep-linked deliverable slide are fetched (even when its report row is
 * collapsed). Returns true while a required query is still in flight so the URL is not cleared prematurely.
 */
export function ensureDeliverableSlidesLoaded(ref: ParsedDeliverableRef, from: Parameters<typeof unansweredFrameReads>[1]): boolean {
  const reads = unansweredFrameReads(ref, from);
  for (const options of reads) void from.queryClient.prefetchQuery(options as Parameters<QueryClient["prefetchQuery"]>[0]);
  return reads.length > 0;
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

type DeliverableOverviewData = z.infer<typeof deliverableOverview>;
type OverviewItem = DeliverableOverviewData["items"][number];
type OverviewVersion = Omit<OverviewItem["turnVersions"][number], "turn"> & { turn: DeliverableOverviewTurn };
export type DeliverableSummary = Omit<OverviewItem, "turnVersions"> & { turnVersions?: OverviewVersion[] };

function overviewItems({ items, heads }: DeliverableOverviewData): DeliverableSummary[] {
  const byTurn = new Map<number | null, DeliverableOverviewTurn>(heads.map(head => [head.number, head]));
  byTurn.set(null, { number: null });
  return items.map(item => ({
    ...item,
    turnVersions: item.turnVersions.map(version => ({ ...version, turn: byTurn.get(version.turn)! })),
  }));
}

export function useTaskDeliverables(task?: string) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({
    ...taskDeliverablesOptions(root, task ?? ""),
    enabled: !!(root && task),
    select: overviewItems,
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

  const chosen = deriveDeliverableFrame({
    data,
    comparison: comparison.data,
    requestedMode,
    requestedPart: label,
    against,
    caption,
  });

  // A choice is drawn once what it takes to draw it is here; until then the view drawn last stays.
  const awaiting = initial.needsComparison && !comparison.data && !comparison.error;
  const of = chosen.current ? `${id}@${chosen.current.number}` : undefined;
  const drawn = useRef<{
    of: string;
    mode?: DeliverableMode | null;
    against?: number;
    part?: string;
    comparison?: DeliverableComparisonData;
  }>(undefined);
  useEffect(() => {
    if (of && !awaiting && !comparison.error) drawn.current = { of, mode: requestedMode, against, part: label, comparison: comparison.data };
  }, [of, awaiting, requestedMode, against, label, comparison.data, comparison.error]);
  const standing = awaiting && drawn.current?.of === of ? drawn.current : undefined;
  const derived = standing
    ? deriveDeliverableFrame({
        data,
        comparison: standing.comparison,
        requestedMode: standing.mode,
        requestedPart: standing.part,
        against: standing.against,
        caption,
      })
    : chosen;

  const taskId = frameTask(data);

  return {
    read,
    comparison,
    data,
    current: derived.current,
    run,
    base: derived.base,
    ...derived.view,
    /** What the controls show as selected. It is ahead of the view above while that choice is on its way. */
    chosen: {
      mode: chosen.view.mode,
      base: chosen.base,
      part: standing && derived.view.options.some(option => option.label === label) ? label : derived.view.selected,
    },
    needsChecks: derived.needsChecks,
    name: derived.name,
    lead: derived.lead,
    displayTitle: derived.displayTitle,
    isComparing: derived.view.mode === "compare",
    canCompare: derived.view.available.compare,
    taskId,
  };
}
