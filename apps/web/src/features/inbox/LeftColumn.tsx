import { useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "@/components/ui/icon";
import { useAutomationsAttention } from "@/features/automations/data";
import { useWaitingCount } from "@/features/tree/listed-tasks";
import { faceOf, useViewStore } from "@/state/view-store";
import { WorkspaceNotice } from "@/features/chrome/WorkspaceNotice";
import { useConversation } from "@/features/coordinator/coordinator";
import { CoordinatorCard, type CoordinatorColumn } from "@/features/coordinator/CoordinatorCard";
import { ChatHeightEdge, useChatHeightStyle, useChatMaximize } from "./chat-height";
import { ColumnEdge } from "./column-width";
import { ListHeader } from "./ListHeader";
import { ListPane } from "./ListPane";
import { pickInboxTarget, type InboxNavTarget } from "./state";
import { inboxTip } from "./ui/tooltip";

/** The inbox's left column: header (or search), persistent list pane, and the in-flow coordinator surfaces. */
export function LeftColumn({ ready, coordinatorReady }: {
  ready: boolean;
  coordinatorReady: boolean;
}) {
  const talking = useConversation((state) => state.expanded);
  const columnRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const chatHeight = useChatHeightStyle();
  const { maximized, toggle, slotRef, attachSlot } = useChatMaximize(ready, { column: columnRef, stage: stageRef });
  const chatEdge = useMemo(
    () => <ChatHeightEdge columnRef={columnRef} slotRef={slotRef} stageRef={stageRef} />,
    [slotRef],
  );
  const coordinatorColumn = useMemo<CoordinatorColumn>(
    () => ({ panelRef: attachSlot, chatEdge, maximize: { maximized, toggle } }),
    [attachSlot, chatEdge, maximized, toggle],
  );

  return (
    <div
      ref={columnRef}
      data-inbox-left
      data-inbox-talking={talking || undefined}
      className="grid min-h-0 min-w-0"
      style={chatHeight}
    >
      <ColumnEdge column="left" />

      <div ref={stageRef} data-inbox-left-stage className="col-start-1 row-start-1 flex min-h-0 min-w-0 flex-col">
        <ListHeader ready={ready} trailing={<ListViewButtons />} />
        {ready && <WorkspaceNotice />}
        <div className="flex min-h-0 flex-1 flex-col">
          <ListPane ready={ready} />
          <div aria-hidden="true" className="h-11 flex-none" />
        </div>
      </div>

      {coordinatorReady && <CoordinatorCard column={coordinatorColumn} />}
    </div>
  );
}

function ListViewButtons() {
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
          <button
            key={item.id}
            type="button"
            data-inbox-icon-button
            aria-label={label}
            data-face={item.id}
            aria-pressed={item.pressed}
            onClick={() => pickInboxTarget(item.id)}
            className="relative flex cursor-pointer items-center justify-center"
            {...inboxTip(label)}
          >
            <Icon name={item.icon} className="size-(--inbox-sp-4)" />
            {!!item.badge && (
              <span data-automations-attention={item.id === "automations" || undefined} data-inbox-view-count className="flex items-center justify-center tabular-nums">
                {item.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
