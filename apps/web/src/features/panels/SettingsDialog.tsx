import { useEffect, useMemo, useState, type ReactNode } from "react";
import { SNIPPET_MARK } from "@alpacawork/contract";
import { Trans, useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { OpenedPlace } from "@/components/ui/opened-place";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCoarsePointer } from "@/lib/input-capabilities";
import { SETTINGS_TABS, useDialogStore, type OpenDialog, type SettingsTab } from "@/state/dialog-store";
import { ModelSettings } from "./ModelSettings";
import { HostTab } from "./HostTab";
import { GeneralSettingsTab, NotificationSettingsTab } from "./PersonalSettingsTab";
import { AdvancedServerOptions, AiSettingsTab, ServerDraftFooter, ServerDraftProvider, ServerFolderLines, showsServerDraft } from "./ServerSettingsTab";
import { AppGuideTab } from "./AppGuideTab";
import { PolicySettingsTab } from "./PolicySettingsTab";
import { ProjectsSettingsTab } from "./ProjectsSettingsTab";
import { SnippetsTab, useSnippetEditing } from "@/features/snippets/SnippetsTab";
import { ChecksSettingsTab } from "@/features/checks/ChecksSettingsTab";
import { SettingsDraftNavigation, useSettingsLeave } from "./settings-leave";
import { SkillsSettingsTab } from "./SkillsSettingsTab";
import { bringIntoRow, useScrollMore } from "@/lib/scroll-more";
import { cn } from "@/lib/utils";
import { UpdateConfirmDialog, UpdateSettingsTab, useUpdateMarked, VersionLine } from "@/features/update/UpdateView";

import { SettingsBar, SettingsBody, SettingsFooter, useSettingsOpening } from "./SettingsFrame";

export function SettingsDialog() {
  const opening = useSettingsOpening();
  if (opening?.kind !== "settings") return null;
  return <>
    <SettingsDraftNavigation kind="settings"><SettingsTabs opening={opening} /></SettingsDraftNavigation>
    <UpdateConfirmDialog />
  </>;
}

/** Brings a tab, the one chosen or the one the keyboard is on, clear of the row's faded ends. */
function showTab(row: HTMLElement, tab: Element) {
  const fade = parseFloat(getComputedStyle(row).scrollPaddingInlineStart) || 0;
  bringIntoRow(row, tab, Math.min(fade, Math.max(0, (row.clientWidth - tab.getBoundingClientRect().width) / 2)));
}

/**
 * What a tab is for, said at its head: what is done there, then where what is set there is used. A tab it names is a
 * link to that tab, by the tab's own name.
 */
function TabLead({ tab, go }: { tab: SettingsTab; go: (tab: SettingsTab) => void }) {
  const { t } = useTranslation("panels");
  const link = (to: SettingsTab) => <Button type="button" variant="ref" onClick={() => go(to)} />;
  return <Trans t={t} i18nKey={`settings.leads.${tab}`}
    components={{ general: link("general"), ai: link("ai"), models: link("models"), projects: link("projects") }}
    values={{ mark: SNIPPET_MARK, general: t("settings.tabs.general"), ai: t("settings.tabs.ai"), models: t("settings.tabs.models"),
      projects: t("settings.tabs.projects"), advanced: t("settings.server.advanced"), parallel: t("settings.server.limit.parallel") }} />;
}

function SettingsTabs({ opening }: { opening: Extract<OpenDialog, { kind: "settings" }> }) {
  const { tab: requestedTab = SETTINGS_TABS[0], request, focus } = opening;
  const navigation = useSettingsLeave()!;
  const [modelActions, setModelActions] = useState<HTMLDivElement | null>(null);
  const [policyActions, setPolicyActions] = useState<HTMLDivElement | null>(null);
  const [snippetActions, setSnippetActions] = useState<HTMLDivElement | null>(null);
  const focusStack = focus === "tasksAi" ? "tasks" : focus === "coordinatorAi" ? "coordinator" : undefined;
  const { t, i18n } = useTranslation("panels");
  const coarsePointer = useCoarsePointer();
  const updateMarked = useUpdateMarked();
  const setTab = useDialogStore(state => state.showSettingsTab);
  // The app guide is meant to be read at a computer.
  const availableTabs = SETTINGS_TABS.filter(value => value !== "apps" || !coarsePointer);
  const tab = availableTabs.includes(requestedTab) ? requestedTab : SETTINGS_TABS[0];
  useEffect(() => { if (tab !== requestedTab) setTab(tab); }, [tab, requestedTab, setTab]);
  // The page on screen: the one before stays, its head and its save row with it, until the picked one is read (OpenedPlace).
  const [shown, setShown] = useState(tab);
  // Keep the shared draft's fields mounted after their first visit, including while a save moves focus between tabs.
  const [visited, setVisited] = useState(() => new Set([tab]));
  const showPage = () => {
    setShown(tab);
    if (!visited.has(tab)) setVisited(new Set(visited).add(tab));
  };
  const snippetEditing = useSnippetEditing();
  // A snippet's page is its own: the list's head steps aside for it.
  const writingSnippet = shown === "snippets" && snippetEditing;
  const [list, setList] = useState<HTMLDivElement | null>(null);
  const tabsMore = useScrollMore(list);
  useEffect(() => {
    const active = list?.querySelector('[data-state="active"]');
    if (list && active) showTab(list, active);
  }, [list, tab]);

  // Translated labels can change the overflow without resizing the row or its active marker.
  const tabList = <TabsList key={i18n.resolvedLanguage} aria-label={t("settings.title")} ref={setList} data-more={tabsMore}
    onFocus={event => showTab(event.currentTarget, event.target)}
    className="scroll-more-x min-w-0 flex-auto gap-0.5 border-b-0 py-1">
    {SETTINGS_TABS.map(value => availableTabs.includes(value) && <TabsTrigger key={value} value={value}
      className={cn(value === "update" && updateMarked
        && "pe-5 after:absolute after:end-2 after:top-1/2 after:size-2 after:-translate-y-1/2 after:rounded-full after:bg-new after:content-['']")}>
      {t(`settings.tabs.${value}`)}
    </TabsTrigger>)}
  </TabsList>;

  // Kept as they are while the tab and the page on screen change, so going on to a page draws it once.
  const pages = useMemo<Partial<Record<SettingsTab, ReactNode>>>(() => ({
    ai: <AiSettingsTab />,
    models: <ModelSettings actions={modelActions} focus={focusStack} request={request} />,
    snippets: <SnippetsTab actions={snippetActions} />,
    checks: <ChecksSettingsTab />,
    skills: <SkillsSettingsTab />,
    notifications: <NotificationSettingsTab focus={focus === "notifications"} request={request} />,
    policy: <PolicySettingsTab actions={policyActions} />,
    projects: <ProjectsSettingsTab />,
    apps: <AppGuideTab />,
    update: <UpdateSettingsTab />,
    host: <HostTab />,
    general: <GeneralSettingsTab>
      <AdvancedServerOptions />
      <ServerFolderLines />
      <VersionLine />
    </GeneralSettingsTab>,
  }), [modelActions, focusStack, request, snippetActions, focus, policyActions]);
  const draftTabs = Array.from(visited).filter(showsServerDraft);
  const panels = <>
      {draftTabs.map(value =>
        <TabsContent key={value} value={value} forceMount hidden={shown !== value}>{pages[value]}</TabsContent>)}
      <OpenedPlace id={tab} within="settings" onShown={showPage}>
        {!showsServerDraft(tab) && <TabsContent value={tab} forceMount>{pages[tab]}</TabsContent>}
      </OpenedPlace>
  </>;

  const readDraft = draftTabs.length > 0;
  const readConfig = readDraft || tab === "models" || visited.has("models");
  const goTo = (destination: SettingsTab) => navigation.leave(() => setTab(destination), destination);
  return <ServerDraftProvider show={setTab} readDraft={readDraft} readConfig={readConfig}>
    <Tabs value={tab} activationMode="manual" className="min-h-0 flex-1"
      onValueChange={value => goTo(value as SettingsTab)}>
      <SettingsBar>{tabList}</SettingsBar>
      <SettingsBody description={writingSnippet ? undefined : <TabLead tab={shown} go={goTo} />} examples={!writingSnippet} page={shown}>
        {panels}
      </SettingsBody>
      {showsServerDraft(shown) && <ServerDraftFooter tab={shown} />}
      {shown === "models" && <SettingsFooter ref={setModelActions} data-settings-foot />}
      {shown === "policy" && <SettingsFooter ref={setPolicyActions} />}
      {shown === "snippets" && <SettingsFooter ref={setSnippetActions} />}
    </Tabs>
  </ServerDraftProvider>;
}
