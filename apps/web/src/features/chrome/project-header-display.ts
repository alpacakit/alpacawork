/**
 * Three-stage project header label selection from the text width left after marks and controls:
 * 1. Formal name in full when it fits.
 * 2. Configured alias (or compact "All projects" label) in full when it fits.
 * 3. For a single project with generous text room (`PROJECT_LABEL_TRUNCATE_MIN`), a readable truncated label;
 *    otherwise only the project tile / mark so narrow headers never show cryptic stubs like "Acco…".
 */
export type ProjectHeaderStage = 1 | 2 | 3;
export type ProjectHeaderKind = "single" | "all";

/** Minimum text room (px) required before truncating a long single-project label with an ellipsis. */
export const PROJECT_LABEL_TRUNCATE_MIN = 96;

export function resolveProjectHeaderDisplay(
  textRoom: number,
  full: { label: string; width: number },
  short: { label: string; width: number } | undefined,
  kind: ProjectHeaderKind,
): { stage: ProjectHeaderStage; label: string | null } {
  if (!Number.isFinite(textRoom)) return { stage: 1, label: full.label };
  if (full.width <= textRoom + 0.5) return { stage: 1, label: full.label };
  if (short && short.width <= textRoom + 0.5) return { stage: 2, label: short.label };
  if (kind === "all") return { stage: 3, label: null };
  if (textRoom >= PROJECT_LABEL_TRUNCATE_MIN) {
    return { stage: 2, label: short ? short.label : full.label };
  }
  return { stage: 3, label: null };
}
