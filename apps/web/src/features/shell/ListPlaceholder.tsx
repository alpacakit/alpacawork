import { Welcome } from "@/features/tree/Welcome";
import { NoProjects } from "@/features/archive/NoProjects";
import { AwaitedLookup } from "@/features/reader/AwaitedLookup";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { openSettings, useDialogStore } from "@/state/dialog-store";

export function ListPlaceholder(props: { project: string } | { place: "welcome" | "no-projects" }) {
  if ("project" in props) return <AwaitedLookup address={props.project} placement="list" reason={{ kind: "scope_lookup_unavailable" }} skeleton={<RegionSkeleton shape="rows" />} />;
  return props.place === "welcome" ? <Welcome /> : <NoProjects onOpenArchive={() => openSettings("projects")} onCreateProject={() => useDialogStore.getState().openProject()} />;
}
