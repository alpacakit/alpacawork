/**
 * Project header label selection from the text width left after marks and controls:
 * 1. Formal name in full when it fits.
 * 2. For a single project with generous text room (`PROJECT_LABEL_TRUNCATE_MIN`), a readable truncated label.
 * 3. Otherwise only the project tile / mark so narrow headers never show cryptic stubs like "Acco…".
 */
export type ProjectHeaderStage = 1 | 2 | 3;
export type ProjectHeaderKind = "single" | "all";

/** Minimum text room (px) required before truncating a long single-project label with an ellipsis. */
export const PROJECT_LABEL_TRUNCATE_MIN = 96;

export function resolveProjectHeaderDisplay(
  textRoom: number,
  full: { label: string; width: number },
  kind: ProjectHeaderKind,
): { stage: ProjectHeaderStage; label: string | null } {
  if (!Number.isFinite(textRoom)) return { stage: 1, label: full.label };
  if (full.width <= textRoom + 0.5) return { stage: 1, label: full.label };
  if (kind === "all") return { stage: 3, label: null };
  if (textRoom >= PROJECT_LABEL_TRUNCATE_MIN) return { stage: 2, label: full.label };
  return { stage: 3, label: null };
}
