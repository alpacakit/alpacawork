/** The width is the space left for text after the header's controls and the trigger's marks. */
export function resolveProjectHeaderDisplay(
  width: number,
  full: { label: string; width: number },
  short?: { label: string; width: number },
): { stage: 1 | 2 | 3; label: string | null } {
  if (full.width <= width) return { stage: 1, label: full.label };
  if (short && short.width <= width) return { stage: 2, label: short.label };
  return { stage: 3, label: null };
}
