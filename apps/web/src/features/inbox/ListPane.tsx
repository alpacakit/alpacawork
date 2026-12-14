import { memo, useRef, type ReactNode } from "react";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useListPlace } from "@/data/queries";
import { SearchResults } from "@/features/chrome/SearchResults";
import { ListPlaceholder } from "@/features/shell/ListPlaceholder";
import { ListScroll } from "@/features/shell/ListScroll";
import { faceOf, useViewStore } from "@/state/view-store";
import { savedLeftListWidth } from "./column-width";
import { DEFAULT_LIST_WIDTH, HomeTaskList, useListWidthTier, type ListWidthTier } from "./HomeTaskList";
import { useInboxStore } from "./state";

export const ListPane = memo(function ListPane({ ready, overlaid = false, alternate, widthTier: givenTier }: {
  ready: boolean;
  overlaid?: boolean;
  alternate?: ReactNode;
  widthTier?: ListWidthTier;
}) {
  const paneRef = useRef<HTMLDivElement>(null);
  const measuredTier = useListWidthTier(paneRef, {
    active: givenTier === undefined,
    initialWidth: overlaid ? DEFAULT_LIST_WIDTH : (savedLeftListWidth() ?? DEFAULT_LIST_WIDTH),
  });
  const widthTier = givenTier ?? measuredTier;
  const place = useListPlace();
  const project = useViewStore(state => state.project);
  const face = useViewStore(faceOf);
  const mode = useInboxStore(state => state.listMode);

  let content: ReactNode;
  if (!ready) content = <RegionSkeleton shape="rows" />;
  else if (place === "lookup" && project) content = <ListScroll overlaid={overlaid} data-inbox-list-scroll>
    <ListPlaceholder project={project} />
  </ListScroll>;
  else if (alternate) return alternate;
  else if (place === "search" && face === "use") content = <ListScroll overlaid={overlaid} data-inbox-list-scroll
    className={overlaid ? undefined : "px-(--inbox-sp-3) py-(--inbox-sp-1)"}>
    <SearchResults />
  </ListScroll>;
  else if (place === "no-projects" || place === "welcome") content = <ListScroll overlaid={overlaid} data-inbox-list-scroll
    className={overlaid ? undefined : "px-(--inbox-col-pad)"}>
    <ListPlaceholder place={place} />
  </ListScroll>;
  else content = <HomeTaskList mode={mode} overlaid={overlaid} widthTier={widthTier} />;

  return <div ref={paneRef} data-inbox-pane className="flex min-h-0 flex-1 flex-col overflow-hidden">{content}</div>;
});
