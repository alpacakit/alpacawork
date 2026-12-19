import { useMemo, useRef, type CSSProperties } from "react";
import { PreservedSurface } from "@/components/ui/preserved-surface";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { AnalysisDesk } from "./AnalysisDesk";
import { ANALYSIS_DESK } from "./analysis-desk-address";
import { MIN_WORKSPACE_WIDTH, READER_MIN_WIDTH, readerWidth, urlValue } from "@/state/screen-settings";
import { faceOf, useViewStore } from "@/state/view-store";
import { useDeviceValue } from "@/lib/device-storage";
import { railPin } from "./preferences";
import { FaceColumn } from "./FaceColumn";
import { InboxReader } from "./InboxReader";
import { InboxDesk } from "./CenterWorkspace";
import { useDeskShape } from "./DeskWorkspace";
import { useDeskPlacement } from "./desk-tabs";
import { useInboxPage, usePageFlag } from "./inbox-page";
import { LeftColumn } from "./LeftColumn";
import { RightPanelSkeleton } from "./RightPanel";
import { FaceWindowEdge, useColumnWidths, useStageCanDock } from "./column-width";
import { TenantRail, TenantRailSkeleton } from "./TenantRail";
import { DialogHost } from "@/features/shell/DialogHost";
import { useSettingsFaceKind } from "@/features/panels/settings-face";
import type { WorkbenchParts } from "@/features/shell/Workbench";

export function InboxWorkbench({ ready, regionReady, progress, dialogs, guide }: WorkbenchParts) {
  const readerOpen = useViewStore((state) => state.reader.open);
  const automationOpen = useViewStore((state) => state.automation !== null);
  const settingsOpen = useSettingsFaceKind() !== null;
  const windowOpen = readerOpen || automationOpen;
  const face = useViewStore(faceOf);
  const deskFace = face === "use" || face === "analysis";
  const railPinned = useDeviceValue(railPin);
  const savedReaderWidth = useDeviceValue(readerWidth);
  const mainRef = useRef<HTMLElement>(null);
  const faceStageRef = useRef<HTMLDivElement>(null);
  const railMode = railPinned ? "pinned" : "hover";
  useInboxPage("columns");
  usePageFlag("data-page-inbox-rail-hover", railMode === "hover");
  const urlOpensTask = Boolean(urlValue("task"));
  const urlOpensDetail = urlOpensTask || Boolean(urlValue("automation"));
  const task = useViewStore((state) => state.reader.open ? state.selected : null);
  const deskKey = face === "analysis" ? ANALYSIS_DESK : face === "use" ? task : null;
  const desk = useDeskShape(deskKey);
  const showSide = regionReady ? desk.right : urlOpensTask;
  const { placement, style: columnWidths } = useColumnWidths(mainRef, settingsOpen || !deskKey || desk.center || !desk.right,
    !settingsOpen && showSide, deskKey);
  useDeskPlacement(deskKey, placement === "pinned");
  const sideMode = !settingsOpen && showSide && (placement === "pinned" || desk.center || !regionReady)
    ? (placement === "pinned" ? "pinned" : "strip") : undefined;
  usePageFlag("data-page-inbox-tabbar", settingsOpen || !regionReady && urlOpensDetail);
  const faceSplit = useStageCanDock(faceStageRef, regionReady && !settingsOpen && !deskFace);
  const faceStageMode = windowOpen ? (faceSplit ? "split" : "overlay") : undefined;
  const faceOverlay = faceStageMode === "overlay";
  const faceStageStyle = useMemo<CSSProperties>(() => {
    const vars: Record<string, string> = {
      "--face-list-min": `${MIN_WORKSPACE_WIDTH}px`,
      "--face-window-min": `${READER_MIN_WIDTH}px`,
    };
    if (savedReaderWidth !== null) vars["--face-window-w"] = `${savedReaderWidth}px`;
    return vars as CSSProperties;
  }, [savedReaderWidth]);

  return (
    <div
      data-page
      data-inbox="columns"
      data-inbox-rail-mode={railMode}
      className="flex h-dvh overflow-hidden"
    >
      {progress}

      {ready ? <TenantRail /> : <TenantRailSkeleton />}

      <main
        ref={mainRef}
        id="main"
        data-inbox-desk={regionReady && !settingsOpen && deskFace || undefined}
        data-inbox-side-mode={sideMode}
        data-desk-right-only={regionReady && !settingsOpen && showSide && !desk.center && placement === "pinned" || undefined}
        style={columnWidths}
        className="grid min-h-0 min-w-0 flex-1"
      >
        <LeftColumn ready={regionReady} coordinatorReady={ready} />
        <PreservedSurface shown={!settingsOpen}>
          {regionReady ? (
            <>
              {face === "use" ? (
                <InboxDesk placement={placement} {...desk} />
              ) : face === "analysis" ? (
                <AnalysisDesk placement={placement} {...desk} />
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
                    <FaceColumn />
                  </div>
                  {windowOpen && (
                    <div
                      data-inbox-face-window
                      data-inbox-face-pane
                      className={faceStageMode === "split" ? "relative flex min-h-0 min-w-0 flex-col" : "flex min-h-0 min-w-0 flex-col"}
                    >
                      {faceStageMode === "split" && <FaceWindowEdge />}
                      {(readerOpen || automationOpen) && <InboxReader keepTabs />}
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            <>
              <div data-inbox-col className="flex min-h-0 min-w-0 flex-col">
                <RegionSkeleton
                  shape={urlOpensDetail ? "reader" : "readerEmpty"}
                  className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
                />
              </div>
              {urlOpensTask && (
                <div
                  data-inbox-col
                  data-inbox-side={sideMode}
                  className="flex min-h-0 min-w-0 flex-col"
                >
                  <RightPanelSkeleton placement={placement} />
                </div>
              )}
            </>
          )}
        </PreservedSurface>
        {settingsOpen && <DialogHost placement="face" />}
      </main>

      {!settingsOpen && dialogs}
      {guide}
    </div>
  );
}
