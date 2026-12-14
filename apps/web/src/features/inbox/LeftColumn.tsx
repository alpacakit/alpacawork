import type { RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "@/components/ui/icon";
import { useAutomationsAttention } from "@/features/automations/data";
import { useWaitingCount } from "@/features/tree/listed-tasks";
import { faceOf, useViewStore } from "@/state/view-store";
import { WorkspaceNotice } from "@/features/chrome/WorkspaceNotice";
import { useConversation } from "@/features/coordinator/coordinator";
import { ChatHeightEdge, useChatHeightStyle } from "./chat-height";
import { ColumnEdge } from "./column-width";
import { ListHeader } from "./ListHeader";
import { ListPane } from "./ListPane";
import { pickInboxTarget, useInboxStore, type InboxNavTarget } from "./state";
import { IconTip } from "./ui/tooltip";

/**
 * The inbox's left column: header (or search), the list pane, the input, and the chat's measuring box over the list. The
 * list is laid out the same whether the conversation is open or not: that opens over it, and folds to give it back.
 */
export function LeftColumn({ ready, columnRef, inputSlotRef, chatSlotRef }: {
  ready: boolean;
  columnRef: RefObject<HTMLDivElement | null>;
  inputSlotRef: RefObject<HTMLDivElement | null>;
  chatSlotRef: RefObject<HTMLDivElement | null>;
}) {
  const talking = useConversation((state) => state.expanded);
  const chatHeight = useChatHeightStyle();

  return (
    <div
      ref={columnRef}
      data-inbox-left
      className="flex min-h-0 min-w-0 flex-col"
      style={chatHeight}
    >
      <ListHeader ready={ready} trailing={<ListViewButtons />} />
      {ready && <WorkspaceNotice />}
      <ColumnEdge column="left" />

      <div className="flex min-h-0 flex-1 flex-col">
        <ListPane ready={ready} />
        <div aria-hidden="true" className="h-11 flex-none" />
        <div ref={inputSlotRef} data-chat-slot="input" className="mt-(--inbox-sp-2) h-(--coordinator-slot-input-height,3rem) flex-none" />
      </div>

      <div ref={chatSlotRef} data-chat-slot="chat" className="min-h-0" />
      {talking && <ChatHeightEdge columnRef={columnRef} slotRef={chatSlotRef} />}
    </div>
  );
}

function ListViewButtons() {
  const { t } = useTranslation("ui");
  const face = useViewStore(faceOf);
  const waiting = useWaitingCount();
  const attention = useAutomationsAttention().length;
  // The waiting count has one place at a time: its heading while the list of waiting tasks is the one shown, among the
  // open conversation's controls while that stands over it (CoveredCounts), and here otherwise.
  const elsewhere = useInboxStore(state => state.listMode) !== "inbox" || face !== "use";
  const talking = useConversation((state) => state.expanded);
  const items: {
    id: InboxNavTarget;
    icon: IconName;
    badge?: number;
    pressed: boolean;
  }[] = [
    { id: "inbox", icon: "empty", badge: elsewhere && !talking ? waiting : 0, pressed: face === "use" },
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
