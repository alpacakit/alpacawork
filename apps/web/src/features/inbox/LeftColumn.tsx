import { useListPlace } from "@/data/queries";
import { useOfflineShown } from "@/data/reach";
import { useAutomationsAttention } from "@/features/automations/data";
import { LimitsMenu } from "@/features/chrome/LimitsMenu";
import { OfflineMark } from "@/features/chrome/OfflineMark";
import { WorkspaceNotice } from "@/features/chrome/WorkspaceNotice";
import { Welcome } from "@/features/tree/Welcome";
import { NoProjects } from "@/features/archive/NoProjects";
import { AwaitedLookup } from "@/features/reader/AwaitedLookup";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { openSettings, useDialogStore } from "@/state/dialog-store";
import { useEffect, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "@/components/ui/icon";
import { ProjectMenu } from "@/features/chrome/ProjectMenu";
import { SearchField } from "@/features/chrome/SearchField";
import { SearchResults } from "@/features/chrome/SearchResults";
import { useConversation } from "@/features/coordinator/coordinator";
import { faceOf, isSearchShown, useViewStore } from "@/state/view-store";
import { ChatHeightEdge, useChatHeightStyle } from "./chat-height";
import { ColumnEdge } from "./column-width";
import { HomeTaskList, useWaitingCount } from "./HomeTaskList";
import { pickInboxTarget, type InboxNavTarget, useInboxStore } from "./state";
import { IconTip } from "./ui/tooltip";

/** The inbox's left column: header (or search), persistent list pane, input, and the chat measuring box over the list. */
export function LeftColumn({ ready, columnRef, inputSlotRef, chatSlotRef }: {
  ready: boolean;
  columnRef: RefObject<HTMLDivElement | null>;
  inputSlotRef: RefObject<HTMLDivElement | null>;
  chatSlotRef: RefObject<HTMLDivElement | null>;
}) {
  const face = useViewStore(faceOf);
  const talking = useConversation((state) => state.expanded);
  const listMode = useInboxStore((state) => state.listMode);
  const place = useListPlace();
  const project = useViewStore(state => state.project);
  const showSearchResults = place === "search" && face === "use";
  const chatHeight = useChatHeightStyle();

  return (
    <div
      ref={columnRef}
      data-inbox-left
      data-inbox-talking={talking || undefined}
      className="flex min-h-0 min-w-0 flex-col"
      style={chatHeight}
    >
      <LeftHeader ready={ready} />
      {ready && <WorkspaceNotice />}
      <ColumnEdge column="left" />

      <div className="flex min-h-0 flex-1 flex-col">
        <div data-inbox-pane className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {!ready ? <RegionSkeleton shape="rows" /> : place === "lookup" && project ? (
            <AwaitedLookup address={project} placement="list" reason={{ kind: "scope_lookup_unavailable" }} skeleton={<RegionSkeleton shape="rows" />} />
          ) : showSearchResults ? (
            <div data-inbox-list-scroll className="min-h-0 flex-1 overflow-auto px-(--inbox-sp-3) py-(--inbox-sp-1)">
              <SearchResults />
            </div>
          ) : place === "no-projects" || place === "welcome" ? (
            <div data-inbox-list-scroll className="min-h-0 flex-1 overflow-auto px-(--inbox-col-pad)">
              {place === "welcome" ? <Welcome /> : <NoProjects onOpenArchive={() => openSettings("projects")} onCreateProject={() => useDialogStore.getState().openProject()} />}
            </div>
          ) : (
            <HomeTaskList mode={listMode} />
          )}
        </div>
        <div aria-hidden="true" className="h-11 flex-none" />
        <div ref={inputSlotRef} data-chat-slot="input" className="mt-(--inbox-sp-2) h-(--coordinator-slot-input-height,3rem) flex-none" />
      </div>

      <div ref={chatSlotRef} data-chat-slot="chat" className="min-h-0" />
      {talking && <ChatHeightEdge columnRef={columnRef} slotRef={chatSlotRef} />}
    </div>
  );
}

function LeftHeader({ ready }: { ready: boolean }) {
  const face = useViewStore(faceOf);
  const searchOpen = useViewStore((state) => state.searchOpen);
  const searchShown = useViewStore(isSearchShown);
  const open = face === "automations" ? searchOpen : searchShown;
  const offline = useOfflineShown();
  if (open) return <SearchLine />;
  return (
    <header data-inbox-left-head className="flex flex-none items-center">
      {ready ? <ProjectMenu className="min-w-0 flex-1 truncate text-left" /> : <RegionSkeleton shape="title" />}
      {offline && <OfflineMark />}
      {ready && <LimitsMenu />}
      <SearchButton />
      {ready && <ViewButtons />}
    </header>
  );
}

function SearchLine() {
  const { t } = useTranslation("ui");
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLInputElement>("[data-search-input]")?.focus();
  }, []);
  const close = () => {
    const view = useViewStore.getState();
    if (faceOf(view) === "automations") {
      view.closeSearch();
      return;
    }
    if (isSearchShown(view)) view.toggleSearch();
  };
  return (
    <div
      ref={ref}
      data-inbox-search
      className="flex flex-none items-center gap-(--inbox-sp-1)"
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        const view = useViewStore.getState();
        const empty = faceOf(view) === "automations"
          ? !event.currentTarget.querySelector<HTMLInputElement>("[data-search-input]")?.value
          : !view.query;
        if (empty) close();
      }}
    >
      <SearchField scope="tasks" className="min-w-0 flex-1" />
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
        onClick={() => useViewStore.getState().openSearch()}
        aria-label={t("inbox.searchOpen")}
        className="flex flex-none cursor-pointer items-center justify-center"
      >
        <Icon name="search" className="size-(--inbox-sp-4)" />
      </button>
    </IconTip>
  );
}

function ViewButtons() {
  const { t } = useTranslation("ui");
  const face = useViewStore(faceOf);
  const waiting = useWaitingCount();
  const attention = useAutomationsAttention().length;
  const items: {
    id: InboxNavTarget;
    icon: IconName;
    badge?: number;
    pressed: boolean;
  }[] = [
    { id: "inbox", icon: "empty", badge: waiting, pressed: face === "use" },
    { id: "analysis", icon: "activity", pressed: face === "analysis" },
    { id: "automations", badge: attention, icon: "play", pressed: face === "automations" },
  ];

  return (
    <div data-inbox-views role="group" aria-label={t("face.label", { ns: "chrome" })} className="flex flex-none items-center">
      {items.map((item) => {
        const name = t(`inbox.view.${item.id}`);
        const label = item.id === "automations" && attention ? `${name} · ${t("face.automationsAttention", { ns: "chrome", count: attention })}` : name;
        return (
          <IconTip key={item.id} label={label}>
            <button
              type="button"
              data-inbox-icon-button
              aria-label={label}
              data-face={item.id}
              aria-pressed={item.pressed}
              onClick={() => pickInboxTarget(item.id)}
              className="relative flex cursor-pointer items-center justify-center"
            >
              <Icon name={item.icon} className="size-(--inbox-sp-4)" />
              {!!item.badge && (
                <span data-automations-attention={item.id === "automations" || undefined} data-inbox-view-count className="flex items-center justify-center tabular-nums">
                  {item.badge}
                </span>
              )}
            </button>
          </IconTip>
        );
      })}
    </div>
  );
}
