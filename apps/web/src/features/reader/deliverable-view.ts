import { deliverablePartPath, fileFormat, isDeliverableItem } from "@alpacawork/contract";
import type { DeliverableMode } from "@/domain/viewer-target";
import type { MediaAnnotation } from "./AnnotatedMedia";
import type { SliderImage } from "./ImageSlider";
import { tellMedia } from "./media-size";
import { fileReading } from "./viewer/FilePages";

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
  ordinal?: number;
  bound_version?: number;
  path?: string | null;
  pixels?: [number, number];
  seconds?: number;
  source_label?: string | null;
  area_x?: number | null;
  area_y?: number | null;
  area_w?: number | null;
  area_h?: number | null;
};

/** The address of a part's file in one version. A picture's or video's size is known from then on. */
export function deliverablePartSource(id: string, version: number, part: Pick<DeliverablePartLike, "label" | "pixels" | "seconds">): string {
  const src = deliverablePartPath(id, version, part.label);
  tellMedia(src, part);
  return src;
}

export type DeliverableComparisonStatus = "changed" | "unchanged" | "added" | "removed";

export type DeliverableComparisonPart<P extends DeliverablePartLike = DeliverablePartLike> = {
  label: string;
  status: DeliverableComparisonStatus;
  from: P | null;
  to: P | null;
  diff: string | null;
  earlier?: { version: number; same: boolean; part: P } | null;
};

export type PairMark = "changed" | "added" | "same" | "removed";

export type PairTag =
  | { kind: "added"; version: number }
  | { kind: "removed"; version: number }
  | { kind: "changedSince"; version: number }
  | { kind: "sameAs"; version: number };

export type PairContent<P extends DeliverablePartLike> =
  | { kind: "part"; version: number; part: P }
  | { kind: "absent"; version: number; sameAs?: number; showBeside?: number }
  | { kind: "none" };

export type PairColumn<P extends DeliverablePartLike> = {
  version: number;
  note?: { kind: "absentIn"; version: number };
  tag?: PairTag;
  content: PairContent<P>;
};

export type PairLook<P extends DeliverablePartLike = DeliverablePartLike> = {
  mark: PairMark | null;
  /** Single-part display when both versions match: no left/right split. */
  single: boolean;
  left: PairColumn<P> | null;
  right: PairColumn<P> | null;
  /** Whether the left column shows a part from an earlier version rather than the comparison base. */
  leftEarlier: boolean;
};

const partContent = <P extends DeliverablePartLike>(version: number, part: P | null): PairContent<P> =>
  part ? { kind: "part", version, part } : { kind: "absent", version };

/** The comparison status a part has when an earlier version is taken into account. */
export function effectiveStatus(
  status: DeliverableComparisonStatus,
  earlier?: { same: boolean } | null,
): DeliverableComparisonStatus {
  if (status === "added" && earlier) return earlier.same ? "unchanged" : "changed";
  return status;
}

/** The strip mark a pair carries: a regular unchanged part has none, and one returned from an earlier version is marked same. */
export function pairMark(pair: Pick<DeliverableComparisonPart, "status" | "earlier">): PairMark | null {
  if (pair.status === "added" && pair.earlier) return pair.earlier.same ? "same" : "changed";
  if (pair.status === "unchanged") return null;
  return pair.status;
}

/**
 * Single authoritative Owner for how one comparison pair is marked and shown:
 * the strip mark, each side's heading, tag and content (including an earlier version the part came from).
 */
export function pairLook<P extends DeliverablePartLike>(
  pair: DeliverableComparisonPart<P>,
  from: number,
  to: number,
  { showBeside = false }: { showBeside?: boolean } = {},
): PairLook<P> {
  const { status, from: fromPart, to: toPart, earlier } = pair;
  const mark = pairMark(pair);
  if (status === "unchanged") {
    const part = toPart ?? fromPart;
    const singleVersion = part === toPart ? to : from;
    return {
      mark,
      single: true,
      left: null,
      right: part
        ? { version: singleVersion, tag: { kind: "sameAs", version: singleVersion === to ? from : to }, content: { kind: "part", version: singleVersion, part } }
        : { version: singleVersion, content: { kind: "absent", version: singleVersion } },
      leftEarlier: false,
    };
  }
  if (status === "removed") {
    return {
      mark,
      single: false,
      left: { version: from, content: partContent(from, fromPart) },
      right: { version: to, tag: { kind: "removed", version: to }, content: { kind: "absent", version: to } },
      leftEarlier: false,
    };
  }
  if (status === "added") {
    if (!earlier) {
      return {
        mark,
        single: false,
        left: { version: from, content: { kind: "absent", version: from } },
        right: { version: to, tag: { kind: "added", version: to }, content: partContent(to, toPart) },
        leftEarlier: false,
      };
    }
    if (earlier.same) {
      const left: PairColumn<P> = showBeside
        ? { version: earlier.version, note: { kind: "absentIn", version: from }, content: { kind: "part", version: earlier.version, part: earlier.part } }
        : { version: from, content: { kind: "absent", version: from, sameAs: earlier.version, showBeside: earlier.version } };
      const right: PairColumn<P> = {
        version: to,
        ...(showBeside ? { tag: { kind: "sameAs", version: earlier.version } } : {}),
        content: partContent(to, toPart),
      };
      return { mark, single: false, left, right, leftEarlier: showBeside };
    }
    return {
      mark,
      single: false,
      left: { version: earlier.version, note: { kind: "absentIn", version: from }, content: { kind: "part", version: earlier.version, part: earlier.part } },
      right: { version: to, tag: { kind: "changedSince", version: earlier.version }, content: partContent(to, toPart) },
      leftEarlier: true,
    };
  }
  return {
    mark,
    single: false,
    left: { version: from, content: partContent(from, fromPart) },
    right: { version: to, content: partContent(to, toPart) },
    leftEarlier: false,
  };
}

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

export type DeliverablePartMediaKind =
  | "image"
  | "video"
  | "audio"
  | "html"
  | "markdown"
  | "delimited"
  | "json"
  | "diff"
  | "text"
  | "binary"
  | "ref";

/** Single authoritative Owner for classifying a deliverable part's media/document kind via shared fileFormat and fileReading rules. */
export function classifyDeliverablePart(part: DeliverablePartLike | null | undefined): DeliverablePartMediaKind {
  if (!part || part.kind !== "file") return "ref";
  const name = part.path ?? part.label;
  const format = fileFormat(name);
  if (format?.kind) return format.kind;
  const reading = fileReading(name);
  if (reading === "page") return "html";
  if (reading === "document") return "markdown";
  if (reading === "table") return "delimited";
  if (format?.id === "json") return "json";
  if (format) return "text";
  return "binary";
}

function isImagePart(part: DeliverablePartLike | null | undefined): boolean {
  return classifyDeliverablePart(part) === "image";
}

export function isDeliverableMediaPart(part: DeliverablePartLike | null | undefined): boolean {
  const kind = classifyDeliverablePart(part);
  return kind === "image" || kind === "video" || kind === "audio";
}

/** Parts that read as text/document (inline tap opens full stage, never slider; stage header offers Copy). */
export function isDeliverableTextPart(part: DeliverablePartLike | null | undefined): boolean {
  const kind = classifyDeliverablePart(part);
  return kind === "markdown" || kind === "delimited" || kind === "json" || kind === "diff" || kind === "text" || kind === "html";
}

/** Parts whose text diff can be rendered via the unified diff viewer. */
export function isTextComparableKind(kind: DeliverablePartMediaKind): boolean {
  return kind === "markdown" || kind === "delimited" || kind === "json" || kind === "diff" || kind === "text";
}

/** At 640px each half has about 32 monospace characters after its number gutter and padding. */
export const fitsDeliverableSplit = (width: number) => width >= 640;

/** Parts that support toggling between rendered output and numbered source lines, reusing fileReading's rule (same as fileDocument). */
export function supportsSourceToggle(part: DeliverablePartLike | null | undefined): boolean {
  return !!part && part.kind === "file" && fileReading(part.path ?? part.label) !== "lines";
}

/** Parts that render full-width line rows in DeliverableStage when opened directly (or when source view is active). */
export function rendersAsLineRows(
  part: DeliverablePartLike | null | undefined,
  showSource: boolean,
  hasTextHighlight: boolean,
): boolean {
  const kind = classifyDeliverablePart(part);
  if (showSource && (kind === "markdown" || kind === "delimited" || kind === "html")) return true;
  if (!hasTextHighlight && (kind === "text" || kind === "json")) return true;
  return false;
}

/** Single authoritative Owner for resolving the comparison base version of a deliverable version. */
export function defaultCompareAgainst(
  version: { number: number; based_on?: number | null } | null | undefined,
  against?: number | null,
): number | null {
  if (against != null) return against;
  if (!version || version.number <= 1) return null;
  const basedOn = version.based_on;
  if (basedOn != null && basedOn >= 1 && basedOn < version.number) return basedOn;
  return version.number - 1;
}

export type CompareBaseOptions = {
  /** Default previous version resolved by `defaultCompareAgainst`. */
  previous: number;
  /** Initial version (always `1` when `current.number >= 3`). */
  initial: number;
  /** Every version that can be chosen, newest first: all earlier ones, and the base in use when a link names a later one. */
  all: number[];
};

/**
 * Single authoritative Owner for deciding which earlier versions can be selected as a comparison base.
 * Returns `null` when fewer than 2 earlier versions exist (v1 or v2), so no redundant picker is rendered.
 */
export function resolveCompareBaseOptions(
  version: { number: number; based_on?: number | null } | null | undefined,
  base?: number | null,
): CompareBaseOptions | null {
  if (!version || version.number < 3) return null;
  const previous = defaultCompareAgainst(version) ?? version.number - 1;
  const all: number[] = base != null && base >= version.number ? [base] : [];
  for (let n = version.number - 1; n >= 1; n--) all.push(n);
  return { previous, initial: 1, all };
}

export type DeliverableSlideKey = string;

/** The side of a comparison that a stage slide belongs to: the base version or the current version. */
export type DeliverableSlideSide = "from" | "to";

/** Which side of a comparison a stage slide trigger opens (from/current), or null outside a comparison side. */
export function compareSlideSide(slideKey: DeliverableSlideKey): DeliverableSlideSide | null {
  if (slideKey.startsWith("compare:from:")) return "from";
  if (slideKey.startsWith("compare:to:")) return "to";
  if (slideKey.startsWith("focus:")) {
    const side = slideKey.slice(slideKey.lastIndexOf(":") + 1);
    return side === "from" || side === "to" ? side : null;
  }
  return null;
}

export type DeliverableMediaSlide = {
  key: DeliverableSlideKey;
  path: string;
  src: string;
  alt: string;
  annotations?: readonly MediaAnnotation[];
};

/** Converts resolved deliverable slides into shared ImageSlider items with caller-scoped slide IDs. */
export function toSliderImages(
  slides: readonly DeliverableMediaSlide[],
  idFor: (index: number) => string,
): SliderImage[] {
  return slides.map((slide, index) => ({
    id: idFor(index),
    path: slide.path,
    src: slide.src,
    alt: slide.alt,
    ...(slide.annotations ? { annotations: slide.annotations } : {}),
  }));
}

export type PartStripOption = { label: string; mark?: PairMark | null };

const STATUS_ORDER: Record<DeliverableComparisonStatus, number> = { changed: 0, added: 1, removed: 2, unchanged: 3 };

export type DeliverableFrameOverride = {
  mode?: DeliverableMode;
  compareWhole?: boolean;
  against?: number;
};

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
  const items = parts.filter(part => isDeliverableItem(part.kind));
  const changeParts = items.filter(p => p.role === "change");
  const wholeParts = items.filter(p => p.role === "whole");
  const explicitPart = requestedPart ? (items.find(p => p.label === requestedPart) ?? null) : null;
  const explicitIsChange = explicitPart?.role === "change";
  const explicitIsWhole = explicitPart?.role === "whole";

  const pairs = comparisonParts?.filter(pair => {
    const item = pair.to ?? pair.from;
    return item && isDeliverableItem(item.kind);
  }) ?? [];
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

  // Comparison pair selection follows an explicit part, the linked whole part of a change part, or the first changed part.
  const sortedCompare = [...pairs].sort((a, b) =>
    STATUS_ORDER[effectiveStatus(a.status, a.earlier)] - STATUS_ORDER[effectiveStatus(b.status, b.earlier)]);
  const compareOptions: PartStripOption[] = sortedCompare
    .filter(pair => effectiveStatus(pair.status, pair.earlier) !== "unchanged")
    .map(pair => ({ label: pair.label, mark: pairMark(pair) }));
  const unchangedOptions: PartStripOption[] = (mode === "compare" ? sortedCompare : [])
    .filter(pair => effectiveStatus(pair.status, pair.earlier) === "unchanged")
    .map(pair => ({ label: pair.label, mark: pairMark(pair) }));
  const noFileChanges = mode === "compare" && pairs.length > 0
    && pairs.every(pair => pair.status === "unchanged");
  const defaultCompareLabel = compareOptions[0]?.label ?? pairs[0]?.label ?? null;
  const targetPairLabel = explicitIsChange
    ? (explicitPart.source_label ?? null)
    : (requestedPart ?? (comparisonParts ? defaultCompareLabel : selectedWholePart?.label ?? null));
  const pair = (targetPairLabel ? pairs.find(p => p.label === targetPairLabel) : null)
    ?? (comparisonParts ? (defaultCompareLabel ? pairs.find(p => p.label === defaultCompareLabel) : null) : null)
    ?? pairs[0] ?? null;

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

  const options: PartStripOption[] = mode === "change"
    ? changeParts.map(p => ({ label: p.label }))
    : mode === "compare"
      ? compareOptions
      : wholeParts.map(p => ({ label: p.label }));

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
    unchangedOptions,
    noFileChanges,
    selected,
    part,
    pair,
    focusComparisons,
    preferWholeCompare: explicitIsWhole,
    annotationsFor,
  };
}

export type ResolvedDeliverableView<P extends DeliverablePartLike = DeliverablePartLike> = ReturnType<typeof resolveDeliverableView<P>>;

/**
 * Single authoritative Owner for turning a resolved deliverable view into ordered slider slides,
 * shared by DeliverableFrame, DeliverableStage, ReportFeed, and MarkdownBody so rendered triggers
 * and gallery slide lists never drift in order, captions, URLs, or annotations.
 */
export function resolveDeliverableMediaSlides<P extends DeliverablePartLike>({
  id,
  version,
  base,
  title,
  view,
  scope,
  compareWhole,
  compareSide,
  clickedSlideKey,
  earlierParts,
  formatVersion,
  currentNgAnnotations,
  previousNgAnnotations,
}: {
  id: string;
  version: number;
  base: number | null;
  title: string;
  view: ResolvedDeliverableView<P>;
  /** `frame` lists the media currently visible inside an embedded card; `stage` lists all whole media parts in whole mode. */
  scope: "frame" | "stage";
  compareWhole?: boolean;
  /** Stage compare only: list every media part of the clicked side's version in that side's order. */
  compareSide?: DeliverableSlideSide;
  /** Stage compare only: the clicked slide keeps its own annotations, caption and crop as the starting slide. */
  clickedSlideKey?: DeliverableSlideKey;
  earlierParts?: readonly P[];
  formatVersion: (n: number) => string;
  currentNgAnnotations?: (partLabel: string) => readonly MediaAnnotation[];
  previousNgAnnotations?: (partLabel: string) => readonly MediaAnnotation[];
}): DeliverableMediaSlide[] {
  const slides: DeliverableMediaSlide[] = [];
  const stageComparison = scope === "stage" && compareSide;
  const altFor = (ver: number, sublabel?: string) =>
    sublabel ? `${title} · ${sublabel} · ${formatVersion(ver)}` : `${title} · ${formatVersion(ver)}`;
  const pushPart = (
    key: DeliverableSlideKey,
    ver: number,
    part: P | null | undefined,
    sublabel?: string,
    annotations?: readonly MediaAnnotation[],
    target: DeliverableMediaSlide[] = slides,
  ) => {
    if (!part || !isDeliverableMediaPart(part)) return;
    const caption = stageComparison ? part.source_label ?? part.label : sublabel;
    target.push({
      key,
      path: part.path ?? part.label,
      src: deliverablePartSource(id, isImagePart(part) ? part.bound_version ?? ver : ver, part),
      alt: altFor(ver, caption),
      ...(annotations && annotations.length > 0 ? { annotations } : {}),
    });
  };

  if (view.mode === "compare" && base && view.pair) {
    const look = pairLook(view.pair, base, version);
    const compareSlides: DeliverableMediaSlide[] = [];
    const pushCompare = (
      key: DeliverableSlideKey,
      ver: number,
      part: P | null | undefined,
      sublabel?: string,
      annotations?: readonly MediaAnnotation[],
    ) => pushPart(key, ver, part, sublabel, annotations, compareSlides);
    const usingFocus = view.focusComparisons.length > 0 && !(compareWhole ?? view.preferWholeCompare);
    if (usingFocus) {
      for (const fc of view.focusComparisons) {
        const focusLabel = view.focusComparisons.length > 1 ? fc.label : undefined;
        pushCompare(`focus:${fc.label}:from`, base, fc.fromPart, focusLabel, [
          { id: `crop-focus:${fc.label}`, x: fc.crop.x, y: fc.crop.y, w: fc.crop.w, h: fc.crop.h, tone: "change" },
        ]);
        pushCompare(`focus:${fc.label}:to`, version, fc.toPart, focusLabel);
      }
    } else {
      if (look.single) {
        const column = look.right ?? look.left;
        if (column?.content.kind === "part") {
          const { version: partVersion, part } = column.content;
          pushCompare(`compare:to:${part.label}`, partVersion, part, undefined, view.annotationsFor(part, currentNgAnnotations));
        }
      } else {
        const left = look.left?.content.kind === "part" ? look.left.content : null;
        const right = look.right?.content.kind === "part" ? look.right.content : null;
        pushCompare(
          `compare:from:${left?.part.label ?? ""}`,
          left?.version ?? base,
          left?.part ?? null,
          undefined,
          left && !look.leftEarlier
            ? view.annotationsFor(left.part, previousNgAnnotations, { includeChangeMarks: false })
            : undefined,
        );
        pushCompare(
          `compare:to:${right?.part.label ?? ""}`,
          right?.version ?? version,
          right?.part ?? null,
          undefined,
          right ? view.annotationsFor(right.part, currentNgAnnotations) : undefined,
        );
      }
    }
    if (stageComparison) {
      const clicked = clickedSlideKey ? compareSlides.find(slide => slide.key === clickedSlideKey) : undefined;
      const earlierVersion = compareSide === "from" && !usingFocus && look.leftEarlier ? look.left?.version : undefined;
      const sideVersion = earlierVersion ?? (compareSide === "from" ? base : version);
      const sideParts = (earlierVersion
        ? earlierParts?.filter(part => part.role === view.pair?.earlier?.part.role) ?? []
        : view.pairs.map(pair => compareSide === "from" ? pair.from : pair.to))
        .filter((part): part is P => !!part && isDeliverableMediaPart(part))
        .sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));
      const lineup: DeliverableMediaSlide[] = [];
      const focusLabel = clicked?.key.startsWith("focus:")
        ? clicked.key.slice("focus:".length, clicked.key.lastIndexOf(":"))
        : null;
      const focus = focusLabel ? view.focusComparisons.find(entry => entry.label === focusLabel) : undefined;
      const clickedPartLabel = focus
        ? focus.sourceLabel
        : clicked?.key.startsWith(`compare:${compareSide}:`)
          ? clicked.key.slice(`compare:${compareSide}:`.length)
          : null;
      const clickedAt = clickedPartLabel ? sideParts.findIndex(part => part.label === clickedPartLabel) : -1;
      if (clickedSlideKey && (!clicked || clickedAt < 0)) return clicked ? [clicked] : compareSlides;
      sideParts.forEach((part, index) => {
        if (clicked && index === clickedAt) {
          lineup.push(clicked);
          return;
        }
        pushPart(
          `compare:${compareSide}:${part.label}`,
          sideVersion,
          part,
          undefined,
          compareSide === "to"
            ? view.annotationsFor(part, currentNgAnnotations)
            : earlierVersion ? undefined : view.annotationsFor(part, previousNgAnnotations, { includeChangeMarks: false }),
          lineup,
        );
      });
      return lineup;
    }
    return compareSlides;
  }

  if (view.mode === "change" && view.visibleChangeParts.length > 0) {
    for (const cp of view.visibleChangeParts) {
      pushPart(`change:${cp.label}`, version, cp, view.visibleChangeParts.length > 1 ? cp.label : undefined);
    }
    return slides;
  }

  if (scope === "stage" && view.wholeParts.length > 0) {
    for (const wp of view.wholeParts) {
      pushPart(
        `whole:${wp.label}`,
        version,
        wp,
        view.wholeParts.length > 1 ? wp.label : undefined,
        view.annotationsFor(wp, currentNgAnnotations),
      );
    }
    return slides;
  }

  if (view.part) {
    pushPart(
      `whole:${view.part.label}`,
      version,
      view.part,
      undefined,
      view.annotationsFor(view.part, currentNgAnnotations),
    );
  }
  return slides;
}
