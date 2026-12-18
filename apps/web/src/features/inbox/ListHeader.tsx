import { RegionSkeleton } from "@/components/ui/skeleton";
import { memo, useEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { useOfflineShown } from "@/data/reach";
import { HistoryButtons } from "@/features/chrome/HistoryButtons";
import { LimitsMenu } from "@/features/chrome/LimitsMenu";
import { OfflineMark } from "@/features/chrome/OfflineMark";
import { ProjectMenu } from "@/features/chrome/ProjectMenu";
import { SearchField, type SearchScope } from "@/features/chrome/SearchField";
import { dismissSearch, openSearchAndFocus } from "@/features/chrome/search-ref";
import { countUse } from "@/features/telemetry/count";
import { faceOf, isSearchShown, useViewStore } from "@/state/view-store";
import { inboxTip } from "./ui/tooltip";

export const ListHeader = memo(function ListHeader({ ready, lead, trailing, showProject = true, scope = "tasks" }: {
  ready: boolean;
  lead?: ReactNode;
  trailing?: ReactNode;
  showProject?: boolean;
  scope?: SearchScope;
}) {
  const face = useViewStore(faceOf);
  const searchOpen = useViewStore((state) => state.searchOpen);
  const searchShown = useViewStore(isSearchShown);
  const open = scope === "tasks" && face === "automations" ? searchOpen : searchShown;
  const offline = useOfflineShown();
  if (open) return <SearchLine scope={scope} ready={ready} />;
  return (
    <header data-inbox-left-head data-inbox-controls className="flex flex-none items-center">
      {lead}
      {showProject && (ready ? <ProjectMenu className="min-w-0 flex-1 truncate text-left" /> : <RegionSkeleton shape="title" className="min-w-0 flex-1 px-(--inbox-project-pad)" />)}
      <div data-inbox-head-actions className="flex min-w-0 flex-none items-center">
        <HistoryButtons />
        {offline && <OfflineMark />}
        {ready && <LimitsMenu />}
        {trailing}
      </div>
    </header>
  );
});

function SearchLine({ scope, ready }: { scope: SearchScope; ready: boolean }) {
  const { t } = useTranslation("ui");
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLInputElement>("[data-search-input]")?.focus();
  }, []);
  return (
    <header
      data-inbox-search
      data-inbox-controls
      className="flex flex-none items-center gap-(--inbox-sp-1)"
      onBlur={(event) => {
        const next = event.relatedTarget as Element | null;
        if (event.currentTarget.contains(next)) return;
        if (event.currentTarget.querySelector('[data-limits-trigger][aria-expanded="true"]')) return;
        const view = useViewStore.getState();
        const empty = scope === "tasks" && faceOf(view) === "automations"
          ? !event.currentTarget.querySelector<HTMLInputElement>("[data-search-input]")?.value
          : !view.query;
        if (empty) dismissSearch(scope);
      }}
    >
      <div
        ref={ref}
        role="search"
        className="flex min-w-0 flex-1 items-center gap-(--inbox-sp-1)"
      >
        <SearchField scope={scope} className="min-w-0 flex-1" />
        <button
          type="button"
          data-inbox-icon-button
          onClick={() => dismissSearch(scope, { restoreFocus: true })}
          aria-label={t("inbox.searchClose")}
          className="flex flex-none cursor-pointer items-center justify-center"
          {...inboxTip(t("inbox.searchClose"))}
        >
          <Icon name="close" className="size-(--inbox-sp-4)" />
        </button>
      </div>
      <div data-inbox-head-actions className="flex min-w-0 flex-none items-center">
        <HistoryButtons />
        {ready && <LimitsMenu />}
      </div>
    </header>
  );
}

export function ListSearchButton() {
  const { t } = useTranslation("ui");
  return (
    <button
      type="button"
      data-inbox-icon-button
      data-search-toggle
      onClick={() => {
        countUse("search");
        openSearchAndFocus();
      }}
      aria-label={t("inbox.searchOpen")}
      className="flex flex-none cursor-pointer items-center justify-center"
      {...inboxTip(t("inbox.searchOpen"))}
    >
      <Icon name="search" className="size-(--inbox-sp-4)" />
    </button>
  );
}
