import { OpenedPlace } from "@/components/ui/opened-place";
import { useLayoutEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { ViewerReadingScope } from "@/features/reader/viewer/reading";
import { closeBeside } from "@/state/history-step";
import { useViewStore } from "@/state/view-store";
import { BesidePane } from "./BesidePane";
import { besideTab } from "./beside-tab";
import { PanelBody, PhoneDockedTabSheet, useTitledTab } from "./PhoneItemPanels";
import { closePhoneTab, pressPhoneTab, usePhoneTabReading, usePhoneTabs } from "./phone-tabs";
import { useOpenTaskCore } from "./side-shared";
import type { FaceDeskKind, InboxTab } from "./tab-kinds";
import { PresentedItemTab, usePresentedTab, useTabPresentation } from "./TaskTabs";

/** A phone's sheet over a face: what belongs to no task (`besideTab`), as a computer opens it beside the face's own tab. */
export function PhoneBesideSheet({ face }: { face: FaceDeskKind }) {
  const { t } = useTranslation("ui");
  const address = useViewStore(state => state.beside);
  const kept = usePhoneTabs(state => state.tasks[face]);
  const active = useMemo(() => besideTab(address), [address]);
  useLayoutEffect(() => {
    if (active) usePhoneTabs.getState().show(face, active);
  }, [face, active]);
  const { deliverables, deliverableEntities } = useOpenTaskCore();
  const describe = useTabPresentation(face, undefined, deliverables, deliverableEntities);
  const reading = usePhoneTabReading(face, active?.id);
  const { titled, onShown } = useTitledTab(active);
  return <PhoneDockedTabSheet<InboxTab>
    tabs={kept?.tabs ?? (active ? [active] : [])}
    activeTab={active}
    tabListLabel={t("inbox.tabs.label")}
    renderTitle={(id, tab) => <SheetTitle id={id} tab={titled ?? tab} describe={describe} />}
    onDismiss={closeBeside}
    onSelect={tab => pressPhoneTab(face, tab, tab.id === active?.id)}
    onClose={tab => closePhoneTab(face, tab.id)}
    renderTab={(tab, { active, tabProps, onPick, onClose }) => <PresentedItemTab
      key={tab.id} refOfTab={tab} describe={describe}
      active={active} tabProps={tabProps} onPick={onPick} onClose={onClose} />}
    renderBody={() => active && <OpenedPlace id={active.id} within={face} onShown={onShown}><ViewerReadingScope value={reading}><PanelBody>
      <BesidePane desk={face} tab={active} inPanel onClose={() => closePhoneTab(face, active.id)} />
    </PanelBody></ViewerReadingScope></OpenedPlace>}
  />;
}

function SheetTitle({ id, tab, describe }: { id: string; tab: InboxTab; describe: ReturnType<typeof useTabPresentation> }) {
  const { name, subject = name } = usePresentedTab(tab, describe);
  return <h2 id={id} title={subject}>{subject}</h2>;
}
