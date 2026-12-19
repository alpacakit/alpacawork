/**
 * The project header's adaptive display, from its own width band and the available text width.
 * Stage 1 keeps the formal name (the header truncates it at the end when it is long).
 * Stage 2 prefers a fitting alias; without one, or when the alias does not fit, it keeps the formal name
 * while at least three full-width characters (42px) fit, and otherwise goes to Stage 3.
 * Stage 3 shows only the mark, with the disclosure reserved and shown on desktop.
 * "All projects" keeps its own staged choice: full label when it fits, else the short label when it fits, else the mark.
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
  if (region === 1) return { stage: 1, label: full.label };
  if (region === 2) {
    if (short && short.width <= width) return { stage: 2, label: short.label };
    if (width >= READABLE_FULL_WIDTH) return { stage: 2, label: full.label };
  }
  return { stage: 3, label: null };
}
