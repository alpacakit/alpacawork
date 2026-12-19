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
  const { t } = useTranslation(["chrome", "ui"]);
  const face = useViewStore(faceOf);
  const searchOpen = useViewStore((state) => state.searchOpen);
  const searchShown = useViewStore(isSearchShown);
  const open = scope === "tasks" && face === "automations" ? searchOpen : searchShown;
  const offline = useOfflineShown();
  const header = useRef<HTMLElement>(null);
  useEffect(() => {
    if (open) header.current?.querySelector<HTMLInputElement>("[data-search-input]")?.focus();
  }, [open]);
  return (
    <header
      ref={header}
      role={open ? "search" : undefined}
      data-inbox-left-head={open ? undefined : ""}
      data-inbox-search={open ? "" : undefined}
      data-inbox-controls
      className="flex flex-none items-center"
      onBlur={open ? (event) => {
        const row = event.currentTarget;
        if (row.contains(event.relatedTarget as Node | null)) return;
        if (row.querySelector('[data-limits-trigger][aria-expanded="true"]')) return;
        if (!row.querySelector<HTMLInputElement>("[data-search-input]")?.value) dismissSearch(scope);
      } : undefined}
    >
      {open ? (
        <div data-inbox-search-field className="flex items-center">
          <SearchField scope={scope} compact className="flex-1" />
          <button
            type="button"
            data-inbox-icon-button
            onClick={() => dismissSearch(scope, { restoreFocus: true })}
            aria-label={t("ui:inbox.searchClose")}
            className="flex flex-none cursor-pointer items-center justify-center"
            {...inboxTip(t("ui:inbox.searchClose"))}
          >
            <Icon name="close" className="size-(--inbox-sp-4)" />
          </button>
        </div>
      ) : ready ? (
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
      <div data-inbox-header-actions className="contents">
        <HistoryButtons />
        <div data-inbox-header-tools className="flex items-center">
          {(offline || ready) && (
            <div data-inbox-header-status className="flex items-center">
              {offline && <OfflineMark />}
              {ready && <LimitsMenu />}
            </div>
          )}
          {!open && trailing && <div data-inbox-header-trailing className="contents">{trailing}</div>}
        </div>
      </div>
      {!open && lead}
    </header>
  );
});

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
