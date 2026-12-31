import { AwaitedLookup } from "@/features/reader/AwaitedLookup";
import { RegionSkeleton } from "@/components/ui/skeleton";

/** The list's place while the project in view is still looked up. */
export function ListPlaceholder({ project }: { project: string }) {
  return <AwaitedLookup address={project} placement="list" reason={{ kind: "scope_lookup_unavailable" }} skeleton={<RegionSkeleton shape="rows" />} />;
}
