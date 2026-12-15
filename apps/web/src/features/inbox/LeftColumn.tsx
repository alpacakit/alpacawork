import { memo, useMemo, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "@/components/ui/icon";
import { useAutomationsAttention } from "@/features/automations/home-data";
import { useWaitingCount } from "@/features/tree/listed-tasks";
import { faceOf, useViewStore } from "@/state/view-store";
import { WorkspaceNotice } from "@/features/chrome/WorkspaceNotice";
import { CoordinatorCard, type CoordinatorColumn } from "@/features/coordinator/CoordinatorCard";
import { ChatHeightEdge, useChatHeightStyle, useChatMaximize } from "./chat-height";
import { ColumnEdge, savedLeftWidth } from "./column-width";
import { DEFAULT_LIST_WIDTH, useListWidthTier } from "./HomeTaskList";
import { ListHeader } from "./ListHeader";
import { ListPane } from "./ListPane";
import { pickInboxTarget, type InboxNavTarget } from "./state";
import { inboxTip } from "./ui/tooltip";

/**
 * The inbox's left column: header (or search), persistent list pane, and the in-flow coordinator surfaces. The list is
 * laid out the same whether the conversation is open or not: that opens over it, and folds to give it back.
 */
export const LeftColumn = memo(function LeftColumn({ ready, coordinatorReady }: {
  ready: boolean;
  coordinatorReady: boolean;
}) {
  const columnRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const listTier = useListWidthTier(columnRef, { initialWidth: savedLeftWidth() ?? DEFAULT_LIST_WIDTH });
  const chatHeight = useChatHeightStyle();

  return (
    <div
      ref={columnRef}
      data-inbox-left
      className="grid min-h-0 min-w-0"
      style={chatHeight}
    >
      <ColumnEdge column="left" />

      <div ref={stageRef} data-inbox-left-stage className="col-start-1 row-start-1 flex min-h-0 min-w-0 flex-col">
        <ListHeader ready={ready} trailing={LIST_VIEW_BUTTONS} />
        {ready && <WorkspaceNotice />}
        <div className="flex min-h-0 flex-1 flex-col">
          <ListPane ready={ready} widthTier={listTier} />
          <div aria-hidden="true" className="h-[calc(var(--inbox-ctrl-h)+var(--inbox-sp-2)*2)] flex-none" />
        </div>
      </div>

      {coordinatorReady && <LeftColumnCoordinator ready={ready} columnRef={columnRef} stageRef={stageRef} />}
    </div>
  );
});

/** Owns the in-flow coordinator's panel/maximize wiring so chat open/close never re-renders the list stage. */
const LeftColumnCoordinator = memo(function LeftColumnCoordinator({ ready, columnRef, stageRef }: {
  ready: boolean;
  columnRef: RefObject<HTMLDivElement | null>;
  stageRef: RefObject<HTMLDivElement | null>;
}) {
  const { maximized, toggle, panel, setPanel } = useChatMaximize(ready, columnRef, stageRef);
  const chatEdge = useMemo(
    () => <ChatHeightEdge columnRef={columnRef} stageRef={stageRef} panel={panel} />,
    [columnRef, stageRef, panel],
  );
  const coordinatorColumn = useMemo<CoordinatorColumn>(
    () => ({ panelRef: setPanel, chatEdge, maximize: { maximized, toggle } }),
    [setPanel, chatEdge, maximized, toggle],
  );
  return <CoordinatorCard column={coordinatorColumn} />;
});

const ListViewButtons = memo(function ListViewButtons() {
  const { t } = useTranslation("ui");
  const face = useViewStore(faceOf);
  const waiting = useWaitingCount();
  const attention = useAutomationsAttention().length;
  const items: {
    id: InboxNavTarget;
    icon: IconName;
    inlineCount?: number;
    badge?: number;
    pressed: boolean;
  }[] = [
    { id: "inbox", icon: "empty", inlineCount: waiting, pressed: face === "use" },
    { id: "analysis", icon: "activity", pressed: face === "analysis" },
    { id: "automations", badge: attention, icon: "play", pressed: face === "automations" },
  ];

  return (
    <div data-inbox-views role="group" aria-label={t("face.label", { ns: "chrome" })} className="flex flex-none items-center">
      {items.map((item) => {
        const name = t(`inbox.view.${item.id}`);
        const label = item.id === "inbox"
          ? `${name} · ${t("documentTitle.waiting", { ns: "chrome", count: waiting })}`
          : item.id === "automations" && attention
            ? `${name} · ${t("face.automationsAttention", { ns: "chrome", count: attention })}`
            : name;
        const hasInline = item.inlineCount !== undefined;
        return (
          <button
            key={item.id}
            type="button"
            data-inbox-icon-button
            data-inbox-view-waiting={hasInline ? (item.inlineCount! > 0 ? "some" : "zero") : undefined}
            aria-label={label}
            data-face={item.id}
            aria-pressed={item.pressed}
            onClick={() => pickInboxTarget(item.id)}
            className="relative flex cursor-pointer items-center justify-center"
            {...inboxTip(label)}
          >
            <Icon name={item.icon} className="size-(--inbox-sp-4)" />
            {hasInline && (
              <span data-inbox-inline-count className="tabular-nums">
                {item.inlineCount}
              </span>
            )}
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
});

const LIST_VIEW_BUTTONS = <ListViewButtons />;
