/**
 * The project header's display, from the space left for text after its controls and marks.
 * A formal name that fits is shown in full (Stage 1). When it does not fit, a configured alias that fits is shown
 * (Stage 2). When neither fits, the existing stages remain: a long formal name is truncated while the heading has room
 * (Stage 1 in a wide heading, Stage 2 with readable width in a medium one), and otherwise only the mark is shown
 * (Stage 3). "All projects" keeps its own staged choice: full label when it fits, else the short label when it fits,
 * else the mark.
 */
export type ProjectHeaderStage = 1 | 2 | 3;
export type ProjectHeaderKind = "single" | "all";

const PROJECT_HEADER_WIDE_MIN = 130;
const PROJECT_HEADER_MEDIUM_MIN = 72;
const READABLE_FULL_WIDTH = 42;

/** The heading's own width band, before choosing which project label fits inside it. */
export function projectHeaderRegion(width: number): ProjectHeaderStage {
  if (width >= PROJECT_HEADER_WIDE_MIN) return 1;
  if (width >= PROJECT_HEADER_MEDIUM_MIN) return 2;
  return 3;
}

/** The width a heading needs to keep a readable label beside its marks and disclosure, when its floor keeps only those. */
export const projectHeaderLabelMin = (floorWidth: number): number =>
  Math.max(PROJECT_HEADER_MEDIUM_MIN, floorWidth + READABLE_FULL_WIDTH);

/** `width` is the space left for text after the header's controls and the trigger's marks. */
export function resolveProjectHeaderDisplay(
  width: number,
  full: { label: string; width: number },
  short: { label: string; width: number } | undefined,
  { kind, region }: { kind: ProjectHeaderKind; region: ProjectHeaderStage },
): { stage: ProjectHeaderStage; label: string | null } {
  if (kind === "all") {
    if (full.width <= width) return { stage: 1, label: full.label };
    if (short && short.width <= width) return { stage: 2, label: short.label };
    return { stage: 3, label: null };
  }
  if (full.width <= width) return { stage: 1, label: full.label };
  if (short && short.width <= width) return { stage: 2, label: short.label };
  if (region === 1) return { stage: 1, label: full.label };
  if (region === 2 && width >= READABLE_FULL_WIDTH) return { stage: 2, label: full.label };
  return { stage: 3, label: null };
}
