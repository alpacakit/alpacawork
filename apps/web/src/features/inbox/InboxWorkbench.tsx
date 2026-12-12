import { useWorkspaceWritable } from "@/data/queries";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { BarRoom } from "@/features/chrome/Bar";
import { analysisSurfaces } from "@/features/analysis/place";
import { CoordinatorCard, type CoordinatorColumn } from "@/features/coordinator/CoordinatorCard";
import { useConversation } from "@/features/coordinator/coordinator";
import { canFitDock, fitReaderWidth, MIN_DOCK_VIEWPORT_WIDTH, MIN_WORKSPACE_WIDTH, READER_MIN_WIDTH, readerWidth } from "@/state/screen-settings";
import { faceOf, useNarrow, useViewStore } from "@/state/view-store";
import { useDeviceValue } from "@/lib/device-storage";
import { railPin, rightPin } from "./preferences";
import { FaceColumn } from "./FaceColumn";
import { InboxReader } from "./InboxReader";
import { InboxCenterWorkspace } from "./CenterWorkspace";
import { useChatMaximize } from "./chat-height";
import { LeftColumn } from "./LeftColumn";
import { InboxRightPanel } from "./RightPanel";
import { ColumnEdge, FaceWindowEdge, useColumnWidths } from "./column-width";
import { TenantRail } from "./TenantRail";
import { TooltipProvider } from "./ui/tooltip";
import "./system.css";
import "./left.css";
import "./center.css";
import "./right.css";

type WorkbenchParts = {
  ready: boolean;
  before: ReactNode;
  progress: ReactNode;
  dialogs: ReactNode;
  guide: ReactNode;
};

export function InboxWorkbench({ ready, before, progress, dialogs, guide }: WorkbenchParts) {
  const navigationReady = useViewStore((state) => state.navigationReady);
  const readerOpen = useViewStore((state) => state.reader.open);
  const readerFull = useViewStore((state) => state.readerFull);
  const automationOpen = useViewStore((state) => state.automation !== null);
  const analysis = useViewStore((state) => state.analysis);
  const analysisLayerOpen = !readerOpen && !!analysis && analysisSurfaces(analysis).length > 0;
  const windowOpen = readerOpen || automationOpen || analysisLayerOpen;
  const face = useViewStore(faceOf);
  const rightPinned = useDeviceValue(rightPin);
  const railPinned = useDeviceValue(railPin);
  const savedReaderWidth = useDeviceValue(readerWidth);
  const regionReady = ready && navigationReady;
  const pageRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const leftRef = useRef<HTMLDivElement>(null);
  const inputSlotRef = useRef<HTMLDivElement>(null);
  const chatSlotRef = useRef<HTMLDivElement>(null);
  const faceStageRef = useRef<HTMLDivElement>(null);
  const [faceWindowEl, setFaceWindowEl] = useState<HTMLDivElement | null>(null);
  const [faceStageWidth, setFaceStageWidth] = useState(0);
  const chatMaximize = useChatMaximize(regionReady, { column: leftRef, slot: chatSlotRef });
  const coordinatorColumn = useMemo<CoordinatorColumn>(
    () => ({ host: pageRef, main: mainRef, input: inputSlotRef, chat: chatSlotRef, ready: regionReady, maximize: chatMaximize }),
    [regionReady, chatMaximize],
  );
  const columnWidths = useColumnWidths();

  useLayoutEffect(() => {
    if (!regionReady || face === "use") return;
    const stage = faceStageRef.current;
    if (!stage) return;
    const measure = () => setFaceStageWidth(stage.getBoundingClientRect().width);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      setFaceStageWidth(width && width > 0 ? width : stage.getBoundingClientRect().width);
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, [regionReady, face]);

  const faceSplit = canFitDock(faceStageWidth) && !readerFull;
  const faceStageMode = windowOpen ? (faceSplit ? "split" : "overlay") : undefined;
  const faceOverlay = faceStageMode === "overlay";
  const maxFaceWindowWidth = Math.max(READER_MIN_WIDTH, faceStageWidth - MIN_WORKSPACE_WIDTH);
  const faceWindowWidth = Math.round(
    Math.min(
      fitReaderWidth(savedReaderWidth, faceStageWidth || MIN_DOCK_VIEWPORT_WIDTH),
      maxFaceWindowWidth,
    ),
  );
  const faceStageStyle = useMemo<CSSProperties>(
    () => ({
      "--face-list-min": `${MIN_WORKSPACE_WIDTH}px`,
      "--face-window-w": `${faceWindowWidth}px`,
    }) as CSSProperties,
    [faceWindowWidth],
  );

  const narrow = useNarrow();
  const writable = useWorkspaceWritable();
  const loaded = useConversation(state => state.conversation !== null);
  const wanted = useConversation(state => state.wanted);
  const initialized = useRef(false);
  useEffect(() => {
    // Once the user has requested the composer, the conversation owns opening and cancellation.
    if (wanted) initialized.current = true;
    if (narrow || !writable || !loaded || initialized.current) return;
    initialized.current = true;
    useConversation.setState({ open: true, engaged: true });
  }, [narrow, writable, loaded, wanted]);

  return (
    <TooltipProvider>
      <div
        ref={pageRef}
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
          ref={mainRef}
          id="main"
          style={columnWidths}
          className="grid min-h-0 min-w-0 flex-1"
        >
          <LeftColumn ready={regionReady} columnRef={leftRef} inputSlotRef={inputSlotRef} chatSlotRef={chatSlotRef} />
          {regionReady ? (
            <>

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
              ) : (
                <div
                  ref={faceStageRef}
                  data-inbox-col
                  data-inbox-face-stage={faceStageMode ?? ""}
                  style={faceStageStyle}
                  className="flex min-h-0 min-w-0 flex-col"
                >
                  <div
                    data-inbox-face-pane
                    inert={faceOverlay || undefined}
                    aria-hidden={faceOverlay || undefined}
                    className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
                  >
                    <FaceColumn windowHost={faceWindowEl} windowOverlay={faceOverlay} />
                  </div>
                  {windowOpen && (
                    <div
                      ref={setFaceWindowEl}
                      data-inbox-face-window
                      data-inbox-face-pane
                      className={faceStageMode === "split" ? "relative flex min-h-0 min-w-0 flex-col" : "flex min-h-0 min-w-0 flex-col"}
                    >
                      {faceStageMode === "split" && <FaceWindowEdge maxWidth={maxFaceWindowWidth} />}
                      {(readerOpen || automationOpen) && <InboxReader keepTabs />}
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            <RegionSkeleton shape="reader" />
          )}
        </main>

        {dialogs}
        {ready && <CoordinatorCard column={coordinatorColumn} />}
        {guide}
      </div>
    </TooltipProvider>
  );
}
