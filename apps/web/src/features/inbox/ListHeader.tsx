import { RegionSkeleton } from "@/components/ui/skeleton";
import { useEffect, useRef, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { useOfflineShown } from "@/data/reach";
import { LimitsMenu } from "@/features/chrome/LimitsMenu";
import { OfflineMark } from "@/features/chrome/OfflineMark";
import { ProjectMenu } from "@/features/chrome/ProjectMenu";
import { SearchField, type SearchScope } from "@/features/chrome/SearchField";
import { dismissSearch, focusSearchInput } from "@/features/chrome/search-ref";
import { countUse } from "@/features/telemetry/count";
import { faceOf, isSearchShown, useViewStore } from "@/state/view-store";
import { IconTip } from "./ui/tooltip";

export function ListHeader({ ready, lead, trailing, onProjectOpen, scope = "tasks" }: {
  ready: boolean;
  lead?: ReactNode;
  trailing?: ReactNode;
  onProjectOpen?: () => void;
  scope?: SearchScope;
}) {
  const face = useViewStore(faceOf);
  const searchOpen = useViewStore((state) => state.searchOpen);
  const searchShown = useViewStore(isSearchShown);
  const open = scope === "tasks" && face === "automations" ? searchOpen : searchShown;
  const offline = useOfflineShown();
  if (open) return <SearchLine scope={scope} />;
  return (
    <header data-inbox-left-head data-inbox-controls className="flex flex-none items-center">
      {lead}
      {ready ? <ProjectMenu onOpen={onProjectOpen} className="min-w-0 flex-1 truncate text-left" /> : <RegionSkeleton shape="title" />}
      {offline && <OfflineMark />}
      {ready && <LimitsMenu />}
      <SearchButton />
      {ready && trailing}
    </header>
  );
}

function SearchLine({ scope }: { scope: SearchScope }) {
  const { t } = useTranslation("ui");
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLInputElement>("[data-search-input]")?.focus();
  }, []);
  const close = () => dismissSearch(scope);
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
        if (empty) close();
      }}
    >
      <SearchField scope={scope} className="min-w-0 flex-1" />
      <IconTip label={t("inbox.searchClose")}>
        <button
          type="button"
          data-inbox-icon-button
          onClick={close}
          aria-label={t("inbox.searchClose")}
          className="flex flex-none cursor-pointer items-center justify-center"
        >
          <Icon name="close" className="size-(--inbox-sp-4)" />
        </button>
      </IconTip>
    </div>
  );
}

function SearchButton() {
  const { t } = useTranslation("ui");
  return (
    <IconTip label={t("inbox.searchOpen")}>
      <button
        type="button"
        data-inbox-icon-button
        data-search-toggle
        onClick={() => {
          countUse("search");
          // Focus within the tap so iOS can bring up its keyboard.
          flushSync(() => useViewStore.getState().openSearch());
          focusSearchInput();
        }}
        aria-label={t("inbox.searchOpen")}
        className="flex flex-none cursor-pointer items-center justify-center"
      >
        <Icon name="search" className="size-(--inbox-sp-4)" />
      </button>
    </IconTip>
  );
}
