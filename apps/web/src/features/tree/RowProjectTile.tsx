import { useMarksTasks, useProjectMarks } from "@/data/project-marks";

/**
 * Quiet inline project indicator for task list rows when multiple projects are in view.
 * Uses a small color swatch paired with the project's readable name rather than a heavy monogram tile.
 */
export function RowProjectTile({ project }: { project: string }) {
  const shows = useMarksTasks();
  const mark = useProjectMarks().get(project);
  if (!shows || !mark) return null;
  return (
    <span
      data-project-tile
      aria-label={mark.name}
      className="inline-flex min-w-0 max-w-32 shrink items-center gap-1.5 text-xs"
    >
      <span
        aria-hidden="true"
        className="size-1.5 flex-none rounded-[2px]"
        style={{ backgroundColor: mark.color }}
      />
      <span className="min-w-0 truncate">{mark.name}</span>
    </span>
  );
}
