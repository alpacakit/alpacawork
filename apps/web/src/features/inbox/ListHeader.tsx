import { RegionSkeleton } from "@/components/ui/skeleton";
import { memo, useEffect, useRef, type ReactNode, type RefObject } from "react";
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
import { UpdateMark } from "@/features/update/UpdateView";
import { faceOf, isSearchShown, useViewStore } from "@/state/view-store";
import { inboxTip } from "./ui/tooltip";

export const ListHeader = memo(function ListHeader({ ready, lead, trailing, onProjectOpen, menuOpen, menuTriggerRef, scope = "tasks" }: {
  ready: boolean;
  lead?: ReactNode;
  trailing?: ReactNode;
  onProjectOpen?: () => void;
  menuOpen?: boolean;
  menuTriggerRef?: RefObject<HTMLButtonElement | null>;
  scope?: SearchScope;
}) {
  const { t } = useTranslation("chrome");
  const face = useViewStore(faceOf);
  const searchOpen = useViewStore((state) => state.searchOpen);
  const searchShown = useViewStore(isSearchShown);
  const open = scope === "tasks" && face === "automations" ? searchOpen : searchShown;
  const offline = useOfflineShown();
  if (open) return <SearchLine scope={scope} />;
  return (
    <header data-inbox-left-head data-inbox-controls className="flex flex-none items-center">
      {ready ? (
        <ProjectMenu onOpen={onProjectOpen} menuOpen={menuOpen} triggerRef={menuTriggerRef} className="min-w-0 flex-1 text-left" />
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {onProjectOpen && (
            <button
              ref={menuTriggerRef}
              type="button"
              data-bar-menu-trigger=""
              data-guide-part="settings"
              aria-haspopup="dialog"
              aria-expanded={menuOpen ?? false}
              aria-label={t("appBar.menu")}
              onClick={onProjectOpen}
              className="-ms-1.5 flex size-10 flex-none items-center justify-center rounded-md text-muted hover:bg-hover"
            >
              <span className="relative inline-flex"><Icon name="menu" className="size-4.5" /><UpdateMark /></span>
            </button>
          )}
          <RegionSkeleton shape="title" className="min-w-0 flex-1 px-(--inbox-project-pad)" />
        </div>
      )}
      <HistoryButtons />
      <div data-inbox-header-tools className="flex flex-none items-center">
        {(offline || ready) && (
          <div data-inbox-header-status className="flex flex-none items-center">
            {offline && <OfflineMark />}
            {ready && <LimitsMenu />}
          </div>
        )}
        {trailing}
      </div>
      {lead}
    </header>
  );
});

function SearchLine({ scope }: { scope: SearchScope }) {
  const { t } = useTranslation("ui");
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLInputElement>("[data-search-input]")?.focus();
  }, []);
  return (
    <div
      ref={ref}
      role="search"
      data-inbox-search
      data-inbox-controls
      className="flex flex-none items-center gap-(--inbox-sp-1)"
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        const view = useViewStore.getState();
        const empty = scope === "tasks" && faceOf(view) === "automations"
          ? !event.currentTarget.querySelector<HTMLInputElement>("[data-search-input]")?.value
          : !view.query;
        if (empty) dismissSearch(scope);
      }}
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
