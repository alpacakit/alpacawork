import { useEffect, useRef, type ReactNode } from "react";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { BarRoom } from "@/features/chrome/Bar";
import { CoordinatorCard } from "@/features/coordinator/CoordinatorCard";
import { useConversation } from "@/features/coordinator/coordinator";
import { faceOf, useViewStore } from "@/state/view-store";
import { useDeviceValue } from "@/lib/device-storage";
import { railPin, rightPin } from "./preferences";
import { useChatSlots } from "./chat-place";
import { FaceColumn } from "./FaceColumn";
import { InboxReader } from "./InboxReader";
import { AutomationRecordsSide } from "./AutomationRecords";
import { InboxCenterWorkspace } from "./CenterWorkspace";
import { useChatMaximize } from "./chat-height";
import { LeftColumn } from "./LeftColumn";
import { InboxRightPanel } from "./RightPanel";
import { ColumnEdge, useColumnWidths } from "./column-width";
import { TenantRail } from "./TenantRail";
import { TooltipProvider } from "./ui/tooltip";
import "./system.css";
import "./left.css";
import "./center.css";
import "./right.css";

export type WorkbenchParts = {
  ready: boolean;
  before: ReactNode;
  progress: ReactNode;
  dialogs: ReactNode;
  guide: ReactNode;
};

export function InboxWorkbench({ ready, before, progress, dialogs, guide }: WorkbenchParts) {
  const navigationReady = useViewStore((state) => state.navigationReady);
  const readerOpen = useViewStore((state) => state.reader.open);
  const automationOpen = useViewStore((state) => state.automation !== null);
  const face = useViewStore(faceOf);
  const rightPinned = useDeviceValue(rightPin);
  const railPinned = useDeviceValue(railPin);
  const regionReady = ready && navigationReady;
  useChatSlots(regionReady);
  const chatMaximize = useChatMaximize(regionReady);
  const columnWidths = useColumnWidths();

  const initialized = useRef(false);
  useEffect(() => {
    if (!ready || initialized.current) return;
    initialized.current = true;
    useConversation.getState().setExpanded(false);
    useConversation.getState().setOpen(true);
  }, [ready]);

  return (
    <TooltipProvider>
      <div
        data-page
        data-inbox
        data-inbox-rail-mode={railPinned ? "pinned" : "hover"}
        className="flex h-dvh overflow-hidden"
      >
        {before}
        <BarRoom />
        {progress}

        {ready && <TenantRail />}

        <main
          id="main"
          style={columnWidths}
          className="grid min-h-0 min-w-0 flex-1"
        >
          {regionReady ? (
            <>
              <LeftColumn />

              {face === "use" ? (
                <>
                  <div data-inbox-col className="flex min-h-0 min-w-0 flex-col">
                    <InboxCenterWorkspace />
                  </div>
                  {readerOpen && (
                    <div data-inbox-col data-inbox-side={rightPinned ? "pinned" : "strip"} className="flex min-h-0 min-w-0 flex-col">
                      {rightPinned && <ColumnEdge column="right" />}
                      <InboxRightPanel />
                    </div>
                  )}
                </>
              ) : face === "analysis" ? (
                <>
                  <div data-inbox-col data-inbox-face-pane className="flex min-h-0 min-w-0 flex-col">
                    <FaceColumn />
                  </div>
                  {readerOpen && (
                    <div data-inbox-col data-inbox-side="split" data-inbox-face-pane className="flex min-h-0 min-w-0 flex-col">
                      <InboxReader keepTabs />
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div data-inbox-col data-inbox-face-pane className="flex min-h-0 min-w-0 flex-col">
                    {automationOpen ? <InboxReader keepTabs /> : <FaceColumn />}
                  </div>
                  <div data-inbox-col data-inbox-side="pinned" data-inbox-face-pane className="flex min-h-0 min-w-0 flex-col">
                    <ColumnEdge column="right" />
                    <AutomationRecordsSide />
                  </div>
                </>
              )}
            </>
          ) : (
            <>
              <RegionSkeleton shape="time" />
              <RegionSkeleton shape="reports" />
            </>
          )}
        </main>

        {dialogs}
        {ready && <CoordinatorCard pinned={chatMaximize} />}
        {guide}
      </div>
    </TooltipProvider>
  );
}
