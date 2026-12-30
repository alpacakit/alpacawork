import { useRef } from "react";
import { PreservedSurface } from "@/components/ui/preserved-surface";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { AnalysisDesk } from "./AnalysisDesk";
import { faceDesk } from "./resource-desk-address";
import { ResourceDesk } from "./ResourceDesk";
import { urlValue } from "@/state/screen-settings";
import { faceOf, useViewStore } from "@/state/view-store";
import { InboxDesk } from "./CenterWorkspace";
import { useDesk, useDeskShape } from "./DeskWorkspace";
import { useDeskPlacement } from "./desk-tabs";
import { useInboxPage, usePageFlag } from "./inbox-page";
import { LeftColumn } from "./LeftColumn";
import { RightPanelSkeleton } from "./RightPanel";
import { ColumnSlot } from "./column";
import { useColumns } from "./column-width";
import { useSettingsFaceKind } from "@/features/panels/settings-face";
import { useCourse } from "@/features/course/course-state";
import { CourseRoom, courseSurface } from "@/features/course/course-surface";
import type { WorkbenchParts } from "@/features/shell/Workbench";

export function InboxWorkbench({ ready, regionReady, progress, settings, dialogs, guide }: WorkbenchParts) {
  const settingsOpen = useSettingsFaceKind() !== null;
  const face = useViewStore(faceOf);
  const course = useCourse();
  const mainRef = useRef<HTMLElement>(null);
  useInboxPage("columns");
  const urlOpensTask = Boolean(urlValue("task"));
  const urlOpensDetail = urlOpensTask || Boolean(urlValue("automation"));
  const task = useViewStore((state) => state.reader.open ? state.selected : null);
  const deskKey = faceDesk(face, task);
  const desk = useDesk(deskKey);
  // Before the first snapshot the task to open is known from the URL.
  const overview = !settingsOpen && (regionReady ? face === "use" && task !== null : urlOpensTask);
  const { placement, oneColumn, style: columnWidths } = useColumns(mainRef, { two: !settingsOpen && desk.two, overview }, deskKey);
  useDeskPlacement(deskKey, oneColumn);
  const shape = useDeskShape(desk, oneColumn);
  const deskShown = regionReady && !settingsOpen;
  const overviewMode = overview ? placement === "pinned" ? "pinned" : "strip" : undefined;
  usePageFlag("data-page-inbox-tabbar", settingsOpen || !regionReady && urlOpensDetail);

  return (
    <div
      data-page
      data-inbox="columns"
      className="surface-page relative flex h-dvh overflow-hidden pt-(--screen-top)"
    >
      {progress}
      {course && (ready ? <courseSurface.Surface state={course} /> : <CourseRoom />)}

      <main
        ref={mainRef}
        id="main"
        data-inbox-desk={deskShown || undefined}
        data-desk-two={deskShown && desk.two && !oneColumn ? shape.columns.length === 2 ? "shown" : "covered" : undefined}
        data-inbox-overview={overviewMode}
        style={columnWidths}
        className="grid min-h-0 min-w-0 flex-1"
      >
        <LeftColumn ready={regionReady} coordinatorReady={ready} />
        <PreservedSurface shown={!settingsOpen}>
          {regionReady ? (
            <>
              {face === "use" ? (
                <InboxDesk placement={placement} {...shape} />
              ) : face === "analysis" ? (
                <AnalysisDesk {...shape} />
              ) : (
                <ResourceDesk key={face} desk={face} {...shape} />
              )}
            </>
          ) : (
            <>
              <ColumnSlot>
                <RegionSkeleton
                  shape={urlOpensDetail ? "reader" : "readerEmpty"}
                  className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
                />
              </ColumnSlot>
              {urlOpensTask && (
                <ColumnSlot data-inbox-side={overviewMode}>
                  <RightPanelSkeleton placement={placement} />
                </ColumnSlot>
              )}
            </>
          )}
        </PreservedSurface>
        {settingsOpen && <ColumnSlot ref={settings} />}
      </main>

      {dialogs}
      {guide}
    </div>
  );
}
