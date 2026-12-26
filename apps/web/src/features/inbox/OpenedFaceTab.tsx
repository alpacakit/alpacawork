import { OpenedPlace } from "@/components/ui/opened-place";
import type { OpenAutomation } from "@/features/automations/place";
import { LazyAutomationWindow } from "@/features/automations/lazy";
import { navigate } from "@/lib/history";
import { useViewStore } from "@/state/view-store";
import { BesidePane } from "./BesidePane";
import { besideAddress, besideTab } from "./beside-tab";
import { DeskReaderTab } from "./DeskReaderTab";
import type { Entry } from "./desk-layout";
import { closeDeskTab } from "./desk-tabs";

/** The body of a tab opened over a face (`openedFaceTab`). */
export function OpenedFaceTab({ desk, entry }: { desk: string; entry: Entry }) {
  const { id, ref } = entry;
  const close = () => closeDeskTab(desk, entry);
  const beside = ref.kind === "automation-preview" ? null : besideTab(besideAddress(ref));
  return <OpenedPlace id={ref.kind === "automation-preview" ? `${id}:${ref.id}` : id} within={desk}>
    {ref.kind === "automation-preview" ? <AutomationPreview key={ref.id} automation={ref} close={close} />
      : beside ? <BesidePane key={id} desk={desk} tab={beside} onClose={close} /> : <DeskReaderTab key={id} tab={ref} />}
  </OpenedPlace>;
}

function AutomationPreview({ automation, close }: { automation: OpenAutomation; close: () => void }) {
  const { id, pane } = automation;
  return <LazyAutomationWindow id={id} mode="embedded" inTab onDeleted={close}
    preview={{ pane, setPane: next => navigate(() => {
      const state = useViewStore.getState();
      if (state.automation?.id === id) state.setAutomationPane(next);
      else state.openAutomation(id, next);
    }, { write: "over" }) }} />;
}
