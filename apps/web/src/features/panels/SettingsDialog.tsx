import { useEffect, useRef, useState } from "react";
import { SNIPPET_MARK } from "@alpacawork/contract";
import { useTranslation } from "react-i18next";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCoarsePointer } from "@/lib/input-capabilities";
import { useDialogStore, type OpenDialog, type SettingsTab } from "@/state/dialog-store";
import { ModelSettings } from "./ModelSettings";
import { HostTab } from "./HostTab";
import { GeneralSettingsTab, NotificationSettingsTab } from "./PersonalSettingsTab";
import { AdvancedServerOptions, AiSettingsTab, ServerDraftFooter, ServerDraftProvider, ServerFolderLines, showsServerDraft } from "./ServerSettingsTab";
import { AppGuideTab } from "./AppGuideTab";
import { ProjectsSettingsTab } from "./ProjectsSettingsTab";
import { SnippetsTab, useSnippetEditing } from "@/features/snippets/SnippetsTab";
import { SettingsDraftNavigation, useSettingsLeave } from "./settings-leave";
import { SkillsSettingsTab } from "./SkillsSettingsTab";
import { bringIntoRow, useScrollMore } from "@/lib/scroll-more";
import { cn } from "@/lib/utils";
import { UpdateConfirmDialog, UpdateSettingsTab, useUpdateMarked, VersionLine } from "@/features/update/UpdateView";

import { useSettingsFrame } from "./SettingsFrame";

const TABS = ["ai", "models", "snippets", "skills", "notifications", "projects", "general", "apps", "host", "update"] as const satisfies readonly SettingsTab[];

export function SettingsDialog() {
  const { Root } = useSettingsFrame();
  const opening = useDialogStore(state => state.dialog);
  if (opening?.kind !== "settings") return null;
  return <Root>
    <SettingsDraftNavigation kind="settings"><SettingsTabs opening={opening} /></SettingsDraftNavigation>
    <UpdateConfirmDialog />
  </Root>;
}

function SettingsTabs({ opening }: { opening: Extract<OpenDialog, { kind: "settings" }> }) {
  const { Bar, Body, Footer, tabListClass } = useSettingsFrame();
  const { tab: requestedTab = "ai", request, focus } = opening;
  const navigation = useSettingsLeave()!;
  const [modelActions, setModelActions] = useState<HTMLDivElement | null>(null);
  const [modelsSaved, setModelsSaved] = useState(false);
  const [snippetActions, setSnippetActions] = useState<HTMLDivElement | null>(null);
  const focusNotifications = focus === "notifications";
  const focusStack = focus === "tasksAi" ? "tasks" : focus === "coordinatorAi" ? "coordinator" : undefined;
  const { t, i18n } = useTranslation("panels");
  const { t: setup } = useTranslation("setup");
  const coarsePointer = useCoarsePointer();
  const updateMarked = useUpdateMarked();
  const setTab = useDialogStore(state => state.rememberSettingsTab);
  // The app guide is meant to be read at a computer.
  const availableTabs = TABS.filter(value => value !== "apps" || !coarsePointer);
  const tab = availableTabs.includes(requestedTab) ? requestedTab : TABS[0];
  useEffect(() => { if (tab !== requestedTab) setTab(tab); }, [tab, requestedTab, setTab]);
  const snippetEditing = useSnippetEditing();
  // What each tab is for, said at its head. A snippet's page is its own: the list's head steps aside for it.
  const writingSnippet = tab === "snippets" && snippetEditing;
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
  useEffect(() => { if (body.current) body.current.scrollTop = 0; }, [tab]);
  useEffect(() => {
    if (focusNotifications && tab === "notifications" && request !== undefined && focusedRequest.current !== request) {
      focusedRequest.current = request;
      body.current?.querySelector<HTMLElement>("#settings-notifications")?.focus();
    }
  }, [focusNotifications, request, tab]);
  useEffect(() => {
    const active = list?.querySelector('[data-state="active"]');
    if (!list || !active) return;
    const fade = parseFloat(getComputedStyle(list).scrollPaddingInlineStart) || 0;
    const clear = Math.min(fade, Math.max(0, (list.clientWidth - active.getBoundingClientRect().width) / 2));
    bringIntoRow(list, active, clear);
  }, [list, tab]);

  // Translated labels can change the overflow without resizing the row or its active marker.
  const tabList = <TabsList key={i18n.resolvedLanguage} aria-label={t("settings.title")} ref={setList} data-more={tabsMore}
    className={cn("scroll-more-x border-b-0", tabListClass)}>
    {TABS.map(value => availableTabs.includes(value) && <TabsTrigger key={value} value={value}
      className={cn(value === "update" && updateMarked
        && "pe-5 after:absolute after:end-2 after:top-1/2 after:size-2 after:-translate-y-1/2 after:rounded-full after:bg-accent after:content-['']")}>
      {t(`settings.tabs.${value}`)}
    </TabsTrigger>)}
  </TabsList>;

  const panels = <>
      {/* The two tabs showing the draft stay mounted while hidden, so a refused save can take the eye into either. */}
      <TabsContent value="ai" forceMount hidden={tab !== "ai"}>
        <AiSettingsTab />
      </TabsContent>
      <TabsContent value="models">
        <ModelSettings actions={modelActions} saved={modelsSaved} onSaved={setModelsSaved} focus={focusStack} request={request} />
      </TabsContent>
      <TabsContent value="snippets">
        <SnippetsTab actions={snippetActions} />
      </TabsContent>
      <TabsContent value="skills">
        <SkillsSettingsTab />
      </TabsContent>
      <TabsContent value="notifications">
        <NotificationSettingsTab />
      </TabsContent>
      <TabsContent value="projects">
        <ProjectsSettingsTab />
      </TabsContent>
      <TabsContent value="general" forceMount hidden={tab !== "general"}>
        <GeneralSettingsTab>
          <AdvancedServerOptions />
          <ServerFolderLines />
          <VersionLine />
        </GeneralSettingsTab>
      </TabsContent>
      {availableTabs.includes("apps") && <TabsContent value="apps">
        <AppGuideTab />
      </TabsContent>}
      <TabsContent value="update">
        <UpdateSettingsTab />
      </TabsContent>
      <TabsContent value="host">
        <HostTab />
      </TabsContent>
  </>;

  return <ServerDraftProvider show={setTab}>
    <Tabs value={tab} activationMode="manual" className="min-h-0 flex-1"
      onValueChange={value => {
        const destination = value as SettingsTab;
        navigation.leave(() => setTab(destination), destination);
      }}>
      <Bar>{tabList}</Bar>
      <Body ref={body} description={writingSnippet ? undefined : description[tab]} examples={!writingSnippet}>
        {panels}
      </Body>
      {showsServerDraft(tab) && <ServerDraftFooter />}
      {tab === "models" && <Footer ref={setModelActions} data-settings-foot />}
      {tab === "snippets" && <Footer ref={setSnippetActions} />}
    </Tabs>
  </ServerDraftProvider>;
}
