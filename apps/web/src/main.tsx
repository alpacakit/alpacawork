import "./styles/layers.css";
import "@/zod-jitless";
import { startReadScheduler } from '@/data/read-scheduler';
import { watchUndoOffers } from '@/features/undo/undo-toast';
import { recordFailure } from '@/lib/notify';
import { restoreReadPersistence, startReadPersistence } from '@/data/read-persistence';
import { askForOpenedTask, observeReadRefusals, onReadEvent, startRequiredReadSession } from '@/data/resources';
import { StrictMode, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { i18n, startI18n } from "@alpacawork/i18n";
import { Toaster } from "@/components/ui/toaster";
import { queryClient } from "@/data/query-client";
import { Workspace } from "@/data/Workspace";
import { DesktopRemovedDialog } from "@/features/desktop-removed/DesktopRemovedDialog";
import { Workbench } from "@/features/shell/Workbench";
import { useFrameSelector } from "@/data/workspace-store";
import { useDirectWriteRecovery } from "@/features/reader/recovery";
import { CrashBoundary } from "@/features/shell/CrashBoundary";
import { useEntrance } from "@/features/setup/entrance";
import { registerServiceWorker } from "@/data/push";
import { takeInitialShared } from "@/features/coordinator/shared";
import { guardPinchZoom } from "@/lib/pinch-zoom";
import { startWorkBeat } from "@/lib/work-beat";
import { urlValue } from "@/state/screen-settings";
import "./styles.css";

// index.html is written in English; the document follows the running language.
i18n.on("languageChanged", (locale) => {
  document.documentElement.lang = locale;
});
const i18nReady = startI18n();
watchUndoOffers();
registerServiceWorker();
guardPinchZoom(window);
startWorkBeat();
void takeInitialShared();
const opened = urlValue("task");
// The setup screen reads no opened task.
if (opened && !useEntrance.getState().setup) askForOpenedTask(queryClient, opened);

// The setup is its own chunk, fetched only on its address, before the data provider that draws it mounts.
const [Setup] = await Promise.all([
  useEntrance.getState().setup ? import("@/features/setup/SetupScreen").then(module => module.SetupScreen) : null,
  i18nReady,
]);
// What this browser stored is restored beside startup, never before it: the restore gives way to every read this
// session makes (read-persistence).
void restoreReadPersistence(queryClient, error => recordFailure(error, 'read storage'));
startRequiredReadSession(queryClient);
startReadScheduler(queryClient);
startReadPersistence(queryClient, changed => onReadEvent(queryClient, changed));
observeReadRefusals(queryClient);
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <CrashBoundary>
      <QueryClientProvider client={queryClient}>
        <Workspace><Entrance Setup={Setup} /></Workspace>
        <Toaster />
      </QueryClientProvider>
    </CrashBoundary>
  </StrictMode>,
);

/** The setup until it is finished, then the page, in the same document. */
function Entrance({ Setup }: { Setup: ComponentType | null }) {
  const setup = useEntrance(state => state.setup);
  const ready = useFrameSelector(data => data !== null);
  return <>{ready && <><WriteRecovery /><DesktopRemovedDialog /></>}{setup && Setup ? <Setup /> : <Workbench />}</>;
}

function WriteRecovery() {
  useDirectWriteRecovery();
  return null;
}
