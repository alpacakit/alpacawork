import { useAllProjectCounts, useProjects } from "@/data/queries";
import { useViewStore } from "@/state/view-store";

/** Another project outside the tree in view has tasks awaiting the person's review. */
export function useTurnElsewhere(): boolean {
  const projects = useProjects();
  const project = useViewStore((state) => state.project);
  const all = useAllProjectCounts();
  if (project === null) return false;
  return all.turn > (projects.find(({ id }) => id === project)?.counts.turn ?? 0);
}
