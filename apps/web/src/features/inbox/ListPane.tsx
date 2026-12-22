import { memo, type ReactNode } from "react";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useListPlace } from "@/data/queries";
import { SearchResults } from "@/features/chrome/SearchResults";
import { ListPlaceholder } from "@/features/shell/ListPlaceholder";
import { ListScroll } from "@/features/shell/ListScroll";
import { faceOf, useViewStore } from "@/state/view-store";
import { HomeTaskList, type ListWidthTier } from "./HomeTaskList";

export const ListPane = memo(function ListPane({ ready, overlaid = false, alternate, widthTier }: {
  ready: boolean;
  overlaid?: boolean;
  alternate?: ReactNode;
  widthTier: ListWidthTier;
}) {
  const place = useListPlace();
  const project = useViewStore(state => state.project);
  const face = useViewStore(faceOf);
  const mode = useViewStore(state => state.list);
  const overlaidInset = overlaid ? "-me-3 pe-3" : undefined;

  const fade = overlaid ? "start" : "both";
  let content: ReactNode;
  if (!ready) return <RegionSkeleton shape="inboxList" className="flex min-h-0 flex-1 flex-col" />;
  if (place === "lookup" && project) content = <ListScroll overlaid={overlaid} fade={fade} data-inbox-list-scroll className={overlaidInset}>
    <ListPlaceholder project={project} />
  </ListScroll>;
  else if (alternate) return alternate;
  // The results are a task list too: they take its frame, side room and row rules (`data-inbox-list`).
  else if (place === "search" && face === "use") return <div data-inbox-pane data-inbox-list data-inbox-controls
    data-width-tier={widthTier} className="flex min-h-0 flex-1 flex-col">
    <ListScroll overlaid={overlaid} fade={fade} data-inbox-list-scroll className={overlaid ? undefined : "pb-(--inbox-sp-4)"}>
      <SearchResults widthTier={widthTier} />
    </ListScroll>
  </div>;
  else if (place === "no-projects" || place === "welcome") content = <ListScroll overlaid={overlaid} fade={fade} data-inbox-list-scroll
    className={overlaid ? overlaidInset : "px-(--inbox-col-pad)"}>
    <ListPlaceholder place={place} />
  </ListScroll>;
  else return <HomeTaskList mode={mode} overlaid={overlaid} widthTier={widthTier} />;

  return <div data-inbox-pane className="flex min-h-0 flex-1 flex-col overflow-hidden">{content}</div>;
});
