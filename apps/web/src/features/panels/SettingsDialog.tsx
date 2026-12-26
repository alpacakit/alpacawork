import { useEffect, useRef, useState, type ReactNode } from "react";
import { SNIPPET_MARK } from "@alpacawork/contract";
import { useTranslation } from "react-i18next";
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

function SettingsTabs({ opening }: { opening: Extract<OpenDialog, { kind: "settings" }> }) {
  const { tab: requestedTab = SETTINGS_TABS[0], request, focus } = opening;
  const navigation = useSettingsLeave()!;
  const [modelActions, setModelActions] = useState<HTMLDivElement | null>(null);
  const [modelsSaved, setModelsSaved] = useState(false);
  const [policyActions, setPolicyActions] = useState<HTMLDivElement | null>(null);
  const [snippetActions, setSnippetActions] = useState<HTMLDivElement | null>(null);
  const focusNotifications = focus === "notifications";
  const focusStack = focus === "tasksAi" ? "tasks" : focus === "coordinatorAi" ? "coordinator" : undefined;
  const { t, i18n } = useTranslation("panels");
  const { t: setup } = useTranslation("setup");
  const coarsePointer = useCoarsePointer();
  const updateMarked = useUpdateMarked();
  const setTab = useDialogStore(state => state.rememberSettingsTab);
  // The app guide is meant to be read at a computer.
  const availableTabs = SETTINGS_TABS.filter(value => value !== "apps" || !coarsePointer);
  const tab = availableTabs.includes(requestedTab) ? requestedTab : SETTINGS_TABS[0];
  useEffect(() => { if (tab !== requestedTab) setTab(tab); }, [tab, requestedTab, setTab]);
  // The page on screen: the one before stays, its head and its save row with it, until the picked one is read (OpenedPlace).
  const [shown, setShown] = useState(tab);
  const snippetEditing = useSnippetEditing();
  // What each tab is for, said at its head. A snippet's page is its own: the list's head steps aside for it.
  const writingSnippet = shown === "snippets" && snippetEditing;
  const description: Partial<Record<SettingsTab, string>> = {
    ai: t("settings.server.aiNote"),
    models: t("models.lead"),
    snippets: t("settings.snippets.lead", { mark: SNIPPET_MARK }),
    skills: setup("skills.lead"),
    notifications: t("settings.personal.pushScope"),
    general: t("settings.scope.server"),
  };
  const [list, setList] = useState<HTMLDivElement | null>(null);
  const tabsMore = useScrollMore(list);
  const body = useRef<HTMLDivElement>(null);
  const focusedRequest = useRef<number | undefined>(undefined);
  useEffect(() => { if (body.current) body.current.scrollTop = 0; }, [shown]);
  useEffect(() => {
    if (focusNotifications && shown === "notifications" && request !== undefined && focusedRequest.current !== request) {
      focusedRequest.current = request;
      body.current?.querySelector<HTMLElement>("#settings-notifications")?.focus();
    }
  }, [focusNotifications, request, shown]);
  useEffect(() => {
    const active = list?.querySelector('[data-state="active"]');
    if (!list || !active) return;
    const fade = parseFloat(getComputedStyle(list).scrollPaddingInlineStart) || 0;
    const clear = Math.min(fade, Math.max(0, (list.clientWidth - active.getBoundingClientRect().width) / 2));
    bringIntoRow(list, active, clear);
  }, [list, tab]);

  // Translated labels can change the overflow without resizing the row or its active marker.
  const tabList = <TabsList key={i18n.resolvedLanguage} aria-label={t("settings.title")} ref={setList} data-more={tabsMore}
    className="scroll-more-x min-w-0 flex-auto gap-0.5 border-b-0 py-1">
    {SETTINGS_TABS.map(value => availableTabs.includes(value) && <TabsTrigger key={value} value={value}
      className={cn(value === "update" && updateMarked
        && "pe-5 after:absolute after:end-2 after:top-1/2 after:size-2 after:-translate-y-1/2 after:rounded-full after:bg-accent after:content-['']")}>
      {t(`settings.tabs.${value}`)}
    </TabsTrigger>)}
  </TabsList>;

  const pages: Partial<Record<SettingsTab, ReactNode>> = {
    models: <ModelSettings actions={modelActions} saved={modelsSaved} onSaved={setModelsSaved} focus={focusStack} request={request} />,
    snippets: <SnippetsTab actions={snippetActions} />,
    skills: <SkillsSettingsTab />,
    notifications: <NotificationSettingsTab />,
    policy: <PolicySettingsTab actions={policyActions} />,
    projects: <ProjectsSettingsTab />,
    apps: <AppGuideTab />,
    update: <UpdateSettingsTab />,
    host: <HostTab />,
  };
  const panels = <>
      {/* The two tabs showing the draft stay mounted while hidden, so a refused save can take the eye into either; it
          shows that tab first. */}
      <TabsContent value="ai" forceMount hidden={shown !== "ai"}>
        <AiSettingsTab shown={shown === "ai"} />
      </TabsContent>
      <TabsContent value="general" forceMount hidden={shown !== "general"}>
        <GeneralSettingsTab>
          <AdvancedServerOptions />
          <ServerFolderLines />
          <VersionLine />
        </GeneralSettingsTab>
      </TabsContent>
      <OpenedPlace id={tab} within="settings" onShown={() => setShown(tab)}>
        {pages[tab] && <TabsContent value={tab} forceMount>{pages[tab]}</TabsContent>}
      </OpenedPlace>
  </>;

  return <ServerDraftProvider show={setTab}>
    <Tabs value={tab} activationMode="manual" className="min-h-0 flex-1"
      onValueChange={value => {
        const destination = value as SettingsTab;
        navigation.leave(() => setTab(destination), destination);
      }}>
      <SettingsBar>{tabList}</SettingsBar>
      <SettingsBody ref={body} description={writingSnippet ? undefined : description[shown]} examples={!writingSnippet} page={shown}>
        {panels}
      </SettingsBody>
      {showsServerDraft(shown) && <ServerDraftFooter />}
      {shown === "models" && <SettingsFooter ref={setModelActions} data-settings-foot />}
      {shown === "policy" && <SettingsFooter ref={setPolicyActions} />}
      {shown === "snippets" && <SettingsFooter ref={setSnippetActions} />}
    </Tabs>
  </ServerDraftProvider>;
}
