import { useMarksTasks, useProjectMarks } from "@/data/project-marks";

/**
 * Quiet inline project indicator for task list rows when multiple projects are in view.
 * Uses a small color swatch paired with the project's readable name rather than a heavy monogram tile.
 * Its name gives way before anything else in the line does, the speed's bars included (RowTokenSpeed).
 */
export function RowProjectTile({ project }: { project: string }) {
  const shows = useMarksTasks();
  const mark = useProjectMarks().get(project);
  if (!shows || !mark) return null;
  return (
    <span
      data-project-tile
      aria-label={mark.name}
      className="inline-flex min-w-0 shrink-[1000000] items-baseline gap-(--inbox-sp-1) text-xs"
    >
      {/* Centred apart from the baseline: an empty box's baseline is its bottom edge, which would push the name below the row's other words. */}
      <span
        aria-hidden="true"
        className="size-(--inbox-dot) flex-none self-center rounded-(--inbox-r-mark)"
        style={{ backgroundColor: mark.color }}
      />
      <span className="min-w-0 truncate">{mark.name}</span>
    </span>
  );
}
