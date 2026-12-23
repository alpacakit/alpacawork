import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { PhoneDockedTabSheet } from "@/features/inbox/PhoneItemPanels";
import { useOpenTaskCore } from "@/features/inbox/side-shared";
import { PresentedItemTab, usePresentedTab, useTabPresentation } from "@/features/inbox/TaskTabs";
import type { InboxTab } from "@/features/inbox/tab-kinds";
import { activatePhoneTab, closePhoneTab, usePhoneTabs, usePhoneTabReading } from "@/features/inbox/phone-tabs";
import { ViewerReadingScope } from "@/features/reader/viewer/reading";
import { useNarrow } from "@/state/view-store";
import { ChangeHistoryDetailPane } from "./ChangeHistoryDetailPane";
import { ChangeHistoryTimeline } from "./ChangeHistoryTimeline";
import { openChangeHistoryDetailTab, showChangeHistoryTimeline, updateChangeHistory } from "./open";
import type { ChangeHistoryPlace } from "./place";
import { historyLinkFromView, historyLinkView } from "./tabs";

export function ChangeHistoryFace({ place }: { place: ChangeHistoryPlace }) {
  const { t } = useTranslation("changes");
  return (
    <section
      data-change-history-face
      aria-label={t("title")}
      className="pane-read flex min-h-0 flex-1 flex-col bg-surface text-ink"
    >
      <ChangeHistoryTimeline place={place} update={updateChangeHistory} onOpenView={openChangeHistoryDetailTab} />
      <ChangeHistoryPhoneTabs view={place.view} />
    </section>
  );
}

function ChangeHistoryPhoneTabs({ view }: { view?: string }) {
  const narrow = useNarrow();
  return narrow ? <PhoneHistorySheet view={view} /> : null;
}

function PhoneHistorySheet({ view }: { view?: string }) {
  const { t } = useTranslation("changes");
  const kept = usePhoneTabs(state => state.tasks.changes);
  const active = useMemo(() => historyLinkFromView(view), [view]);
  useEffect(() => {
    if (active) usePhoneTabs.getState().show("changes", active);
  }, [active]);
  const { deliverables, deliverableEntities } = useOpenTaskCore();
  const describe = useTabPresentation("changes", undefined, deliverables, deliverableEntities);
  const reading = usePhoneTabReading("changes", active?.id);
  return <PhoneDockedTabSheet
    tabs={kept?.tabs ?? (active ? [active] : [])}
    activeTab={active}
    tabListLabel={t("tabs.label")}
    dismissLabel={t("tabs.backToTimeline")}
    renderTitle={(id, tab) => <HistoryTitle id={id} tab={tab} describe={describe} />}
    onDismiss={showChangeHistoryTimeline}
    onSelect={tab => activatePhoneTab("changes", tab.id)}
    onClose={tab => closePhoneTab("changes", tab.id)}
    renderTab={(tab, { active, tabProps, onPick, onClose }) => <PresentedItemTab
      key={tab.id} refOfTab={tab} describe={describe}
      active={active} tabProps={tabProps} onPick={onPick} onClose={onClose} />}
    renderBody={tab => {
      const link = historyLinkFromView(historyLinkView(tab));
      return link && <ViewerReadingScope value={reading}>
        <ChangeHistoryDetailPane tab={link} inPanel onClose={() => closePhoneTab("changes", tab.id)} />
      </ViewerReadingScope>;
    }}
  />;
}

function HistoryTitle({ id, tab, describe }: {
  id: string; tab: InboxTab; describe: ReturnType<typeof useTabPresentation>;
}) {
  const { name } = usePresentedTab(tab, describe);
  return <h2 id={id} title={name}>{name}</h2>;
}
