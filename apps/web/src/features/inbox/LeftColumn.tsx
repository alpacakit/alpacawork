import { useEffect, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "@/components/ui/icon";
import { ProjectMenu } from "@/features/chrome/ProjectMenu";
import { SearchField } from "@/features/chrome/SearchField";
import { SearchResults } from "@/features/chrome/SearchResults";
import { useConversation } from "@/features/coordinator/coordinator";
import { faceOf, gathering, isSearchShown, useViewStore } from "@/state/view-store";
import { ChatHeightEdge, useChatHeightStyle } from "./chat-height";
import { ColumnEdge } from "./column-width";
import { HomeTaskList, useWaitingCount } from "./HomeTaskList";
import { pickInboxTarget, type InboxNavTarget, useInboxStore } from "./state";
import { IconTip } from "./ui/tooltip";

/** The inbox's left column: header (or search), persistent list pane, input, and the chat measuring box over the list. */
export function LeftColumn({ columnRef, inputSlotRef, chatSlotRef }: {
  columnRef: RefObject<HTMLDivElement | null>;
  inputSlotRef: RefObject<HTMLDivElement | null>;
  chatSlotRef: RefObject<HTMLDivElement | null>;
}) {
  const face = useViewStore(faceOf);
  const talking = useConversation((state) => state.expanded);
  const listMode = useInboxStore((state) => state.listMode);
  const searching = useViewStore(gathering);
  const showSearchResults = searching && face === "use";
  const chatHeight = useChatHeightStyle();

  return (
    <div
      ref={columnRef}
      data-inbox-left
      data-inbox-talking={talking || undefined}
      className="flex min-h-0 min-w-0 flex-col"
      style={chatHeight}
    >
      <LeftHeader />
      <ColumnEdge column="left" />

      <div className="flex min-h-0 flex-1 flex-col">
        <div data-inbox-pane className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {showSearchResults ? (
            <div data-inbox-list-scroll className="min-h-0 flex-1 overflow-auto px-(--inbox-sp-3) py-(--inbox-sp-1)">
              <SearchResults />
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

function LeftHeader() {
  const face = useViewStore(faceOf);
  const searchOpen = useViewStore((state) => state.searchOpen);
  const searchShown = useViewStore(isSearchShown);
  // On automations, `query` belongs to the automations filter bar; the left search opens only when the user asks for task search.
  const open = face === "automations" ? searchOpen : searchShown;
  return open ? <SearchLine /> : <TitleLine />;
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
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          close();
        }
      }}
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

function TitleLine() {
  const { t } = useTranslation("ui");
  const face = useViewStore(faceOf);
  const waiting = useWaitingCount();

  const items: {
    id: InboxNavTarget;
    icon: IconName;
    badge?: number;
    pressed: boolean;
  }[] = [
    { id: "inbox", icon: "empty", badge: waiting, pressed: face === "use" },
    { id: "analysis", icon: "activity", pressed: face === "analysis" },
    { id: "automations", icon: "play", pressed: face === "automations" },
  ];

  return (
    <header data-inbox-left-head className="flex flex-none items-center">
      <ProjectMenu className="min-w-0 flex-1 truncate text-left" />
      <IconTip label={t("inbox.searchOpen")}>
        <button
          type="button"
          data-inbox-icon-button
          onClick={() => useViewStore.getState().openSearch()}
          aria-label={t("inbox.searchOpen")}
          className="flex flex-none cursor-pointer items-center justify-center"
        >
          <Icon name="search" className="size-(--inbox-sp-4)" />
        </button>
      </IconTip>
      <div data-inbox-views className="flex flex-none items-center">
        {items.map((item) => {
          const label = t(`inbox.view.${item.id}`);
          return (
            <IconTip key={item.id} label={label}>
              <button
                type="button"
                data-inbox-icon-button
                aria-label={label}
                aria-pressed={item.pressed}
                onClick={() => pickInboxTarget(item.id)}
                className="relative flex cursor-pointer items-center justify-center"
              >
                <Icon name={item.icon} className="size-(--inbox-sp-4)" />
                {!!item.badge && (
                  <span data-inbox-view-count className="flex items-center justify-center tabular-nums">
                    {item.badge}
                  </span>
                )}
              </button>
            </IconTip>
          );
        })}
      </div>
    </header>
  );
}
