import { fileFormat } from "@alpacawork/contract";
import type { DeliverableMode } from "@/domain/viewer-target";
import type { MediaAnnotation } from "./AnnotatedMedia";

export type { DeliverableMode };

export type ImageCrop = {
  x: number;
  y: number;
  w: number;
  h: number;
};

export type DeliverablePartLike = {
  label: string;
  role: "whole" | "change";
  kind: string;
  path?: string | null;
  source_label?: string | null;
  area_x?: number | null;
  area_y?: number | null;
  area_w?: number | null;
  area_h?: number | null;
};

export type DeliverableComparisonPart<P extends DeliverablePartLike = DeliverablePartLike> = {
  label: string;
  from: P | null;
  to: P | null;
  diff: string | null;
};

export type FocusComparison<P extends DeliverablePartLike = DeliverablePartLike> = {
  label: string;
  sourceLabel: string;
  fromPart: P;
  toPart: P;
  crop: ImageCrop;
};

const MODE_ORDER: readonly DeliverableMode[] = ["change", "whole", "compare"];
// Single fallback order when the requested mode is unavailable: change -> compare -> whole.
const FALLBACK_ORDER: readonly DeliverableMode[] = ["change", "compare", "whole"];

function validCrop(part: DeliverablePartLike): ImageCrop | null {
  if (
    part.area_x == null ||
    part.area_y == null ||
    part.area_w == null ||
    part.area_h == null ||
    part.area_w <= 0 ||
    part.area_h <= 0
  ) {
    return null;
  }
  return { x: part.area_x, y: part.area_y, w: part.area_w, h: part.area_h };
}

function isImagePart(part: DeliverablePartLike | null | undefined): boolean {
  if (!part || part.kind !== "file") return false;
  return fileFormat((part.path ?? part.label).toLowerCase())?.kind === "image";
}

/**
 * Single authoritative Owner for deliverable view mode, part selection, focus comparisons,
 * and whole-part change area marks, shared by DeliverableFrame and DeliverableStage.
 */
export function resolveDeliverableView<P extends DeliverablePartLike>({
  requestedMode,
  requestedPart,
  against,
  version,
  parts,
  base,
  comparisonParts,
}: {
  requestedMode?: DeliverableMode | null;
  requestedPart?: string | null;
  against?: number | null;
  version: { number: number } | null | undefined;
  parts: readonly P[];
  base: number | null | undefined;
  comparisonParts?: readonly DeliverableComparisonPart<P>[] | null;
}) {
  const changeParts = parts.filter(p => p.role === "change");
  const wholeParts = parts.filter(p => p.role === "whole");
  const explicitPart = requestedPart ? (parts.find(p => p.label === requestedPart) ?? null) : null;
  const explicitIsChange = explicitPart?.role === "change";
  const explicitIsWhole = explicitPart?.role === "whole";

  const compared = comparisonParts ?? [];
  const wholePairs = compared.filter(p => p.from?.role === "whole" || p.to?.role === "whole");
  // Deliverables with only change parts fall back to comparing those parts directly.
  const pairs = wholePairs.length > 0 ? wholePairs : compared;
  const hasComparableParts = comparisonParts ? pairs.length > 0 : (wholeParts.length > 0 || changeParts.length > 0);

  const available: Record<DeliverableMode, boolean> = {
    change: !!version && changeParts.length > 0,
    whole: !!version && wholeParts.length > 0,
    compare: !!version && !!base && base !== version.number && hasComparableParts,
  };

  const defaultMode: DeliverableMode = against
    ? "compare"
    : explicitIsChange
      ? "change"
      : explicitIsWhole
        ? "whole"
        : available.change
          ? "change"
          : "whole";

  const desiredMode = requestedMode ?? defaultMode;
  const mode: DeliverableMode = available[desiredMode]
    ? desiredMode
    : (FALLBACK_ORDER.find(candidate => available[candidate]) ?? "whole");

  const availableModes = MODE_ORDER.filter(candidate => available[candidate]);

  // Visible parts for change mode: an explicit #changePart shows only that part; an explicit #wholePart prefers
  // change parts linked to it; otherwise show every change part.
  const linkedToWhole = explicitIsWhole && explicitPart
    ? changeParts.filter(cp => cp.source_label === explicitPart.label)
    : [];
  const visibleChangeParts = explicitIsChange && explicitPart
    ? [explicitPart]
    : linkedToWhole.length > 0
      ? linkedToWhole
      : changeParts;
  const selectedChangePart = (explicitIsChange ? explicitPart : null) ?? visibleChangeParts[0] ?? changeParts[0] ?? null;

  // Whole part selection follows an explicit whole label, or the source whole part of a linked change part.
  const linkedWholeLabel = explicitIsWhole
    ? explicitPart.label
    : explicitIsChange && explicitPart.source_label
      ? explicitPart.source_label
      : changeParts[0]?.source_label ?? null;
  const selectedWholePart =
    (linkedWholeLabel ? wholeParts.find(p => p.label === linkedWholeLabel) : null) ?? wholeParts[0] ?? null;

  // Comparison pair selection follows the linked whole part when coming from a change part.
  const targetPairLabel = explicitIsChange
    ? (explicitPart.source_label ?? null)
    : (requestedPart ?? selectedWholePart?.label ?? null);
  const pair = (targetPairLabel ? pairs.find(p => p.label === targetPairLabel) : null) ?? pairs[0] ?? null;

  // Focus comparison pairs each change part that carries crop coordinates with the matching whole image in the base version.
  const focusSourceParts = explicitIsChange && explicitPart
    ? [explicitPart]
    : explicitIsWhole && explicitPart
      ? changeParts.filter(cp => cp.source_label === explicitPart.label)
      : changeParts;

  const focusComparisons: FocusComparison<P>[] = [];
  for (const cp of focusSourceParts) {
    const crop = validCrop(cp);
    if (!crop || !cp.source_label || !isImagePart(cp)) continue;
    const matched = pairs.find(p => p.label === cp.source_label);
    if (!matched?.from || !isImagePart(matched.from)) continue;
    focusComparisons.push({
      label: cp.label,
      sourceLabel: cp.source_label,
      fromPart: matched.from,
      toPart: cp,
      crop,
    });
  }

  // Single authoritative Owner for part-bound image annotations: area marks (both NG evidence and change locations)
  // are drawn only on the whole part whose coordinates were measured, never on cropped change parts or other wholes.
  const annotationsFor = (
    target: DeliverablePartLike | null | undefined,
    ngAnnotationsForLabel?: (partLabel: string) => readonly MediaAnnotation[],
    { includeChangeMarks = true }: { includeChangeMarks?: boolean } = {},
  ): MediaAnnotation[] => {
    if (!target || target.role !== "whole") return [];
    const marks: MediaAnnotation[] = ngAnnotationsForLabel ? [...ngAnnotationsForLabel(target.label)] : [];
    if (includeChangeMarks) {
      for (const cp of changeParts) {
        if (cp.source_label !== target.label) continue;
        const crop = validCrop(cp);
        if (!crop) continue;
        marks.push({
          id: `change:${cp.label}`,
          x: crop.x,
          y: crop.y,
          w: crop.w,
          h: crop.h,
          label: cp.label,
          tone: "change",
        });
      }
    }
    return marks;
  };

  const options = mode === "change"
    ? changeParts.map(p => p.label)
    : mode === "compare" && comparisonParts
      ? pairs.map(p => p.label)
      : wholeParts.map(p => p.label);

  const part = mode === "change"
    ? selectedChangePart
    : (selectedWholePart ?? selectedChangePart);

  const selected = mode === "change"
    ? selectedChangePart?.label
    : mode === "compare" && comparisonParts
      ? pair?.label
      : selectedWholePart?.label;

  return {
    mode,
    available,
    availableModes,
    changeParts,
    wholeParts,
    visibleChangeParts,
    pairs,
    options,
    selected,
    part,
    pair,
    focusComparisons,
    preferWholeCompare: explicitIsWhole,
    annotationsFor,
  };
}
