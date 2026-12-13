import { PhoneWorkbench } from "./PhoneWorkbench";
import { TooltipProvider } from "@/features/inbox/ui/tooltip";
import { InboxWorkbench } from "@/features/inbox/InboxWorkbench";
import { useDirectWriteRecovery } from "@/features/reader/recovery";
import { TelemetryReaskDialog } from "@/features/telemetry/ReaskDialog";
import { useConversation } from "@/features/coordinator/coordinator";
import { memo, useRef, useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { later } from "@/lib/later";
import { warmMotionStyles } from "@/lib/motion";
import { loadAnalysisLayers } from "@/features/analysis/AnalysisLayers";
import { useEveryTaskIndex, useWorkspaceWritable } from "@/data/queries";
import { resources } from "@/data/resources";
import { useQueryClient } from "@tanstack/react-query";
import { useFrameSelector } from "@/data/workspace-store";
import { useOpenFromNotification } from "@/data/push";
import { useUrlBootstrap } from "@/state/bootstrap";
import { useInputMode } from "@/state/input-mode";
import { useKeyboardUp } from "@/state/keyboard-up";
import { useNarrow, useViewStore } from "@/state/view-store";
import { useProjectShortcuts } from "@/features/chrome/ProjectMenu";
import { ProgressLine } from "@/features/chrome/ProgressLine";
import { useDocumentTitle } from "@/features/chrome/use-document-title";
import { useGlobalShortcuts } from "@/features/chrome/use-shortcuts";
import { ListNavigationProvider } from "@/features/tree/list-navigation";
import { DialogHost } from "./DialogHost";
import { useCoordinatorShortcut } from "@/features/coordinator/CoordinatorCard";
import { GuideBalloon } from "@/features/guide/Guide";
import "@/features/inbox/left.css";
import "@/features/inbox/system.css";
import "@/features/inbox/center.css";
import "@/features/inbox/right.css";

export type WorkbenchParts = {
  ready: boolean;
  regionReady: boolean;
  progress: ReactNode;
  dialogs: ReactNode;
  guide: ReactNode;
};

// The initial desktop opening belongs to the visit, across changes of screen width.
function InitialChat({ narrow }: { narrow: boolean }) {
  const writable = useWorkspaceWritable();
  const loaded = useConversation(state => state.conversation !== null);
  const wanted = useConversation(state => state.wanted);
  const initialized = useRef(false);
  useEffect(() => {
    // Once the user has requested the composer, the conversation owns opening and cancellation.
    if (narrow || wanted) initialized.current = true;
    if (!writable || !loaded || initialized.current) return;
    initialized.current = true;
    useConversation.setState({ open: true, engaged: true });
  }, [narrow, writable, loaded, wanted]);
  return null;
}

export function Workbench() {
  // Redraws the page when the language changes, below Workspace's memo: kept for text read directly from i18n.
  useTranslation("ui");
  useInputMode();
  useKeyboardUp();
  useGlobalShortcuts();
  useCoordinatorShortcut();
  const narrow = useNarrow();
  const Shell = narrow ? PhoneWorkbench : InboxWorkbench;
  const ready = useFrameSelector((data) => data !== null);
  const navigationReady = useViewStore(state => state.navigationReady);
  const regionReady = ready && navigationReady;
  useEffect(() => { if (ready) later(() => void loadAnalysisLayers().catch(() => {}), { priority: 'background' }); }, [ready]);
  useEffect(() => { if (regionReady) later(warmMotionStyles, { priority: 'background' }); }, [regionReady]);
  return (
    <ListNavigationProvider>
      <InitialChat narrow={narrow} />
      {ready && <MemoWorkspaceEffects />}
      {ready && <MemoTelemetryReaskDialog />}
      <TooltipProvider>
        <Shell ready={ready} regionReady={regionReady}
          progress={<MemoProgressLine />}
          dialogs={ready && <MemoDialogHost />}
          guide={ready && <MemoGuideBalloon />}
        />
      </TooltipProvider>
    </ListNavigationProvider>
  );
}

const MemoProgressLine = memo(ProgressLine);
const MemoDialogHost = memo(DialogHost);
const MemoGuideBalloon = memo(GuideBalloon);
const MemoTelemetryReaskDialog = memo(TelemetryReaskDialog);

/** Index and preference changes perform navigation work without redrawing the page frame. */
const MemoWorkspaceEffects = memo(function WorkspaceEffects() {
  const client = useQueryClient();
  const root = useFrameSelector(data => data?.info.root);
  useEffect(() => {
    if (!root) return;
    let current = true;
    const settings = resources.serverSettings(root);
    later(() => {
      // A reader already using this query owns its initial result, including a failed read.
      if (current && !client.getQueryState(settings.queryKey)) void client.prefetchQuery({ ...settings, retry: false });
    }, { priority: 'background' });
    return () => { current = false; };
  }, [client, root]);
  useDirectWriteRecovery();
  useProjectShortcuts();
  // A URL or a notice may name a task of any project by its ID; opening one outside the project in view widens the list
  // to every project (state/bootstrap.ts).
  const every = useEveryTaskIndex();
  useUrlBootstrap(every);
  useDocumentTitle();
  useOpenFromNotification(every);
  return null;
});
