import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCoarsePointer } from "@/lib/input-capabilities";
import { useDialogStore, type OpenDialog, type SettingsTab } from "@/state/dialog-store";
import { HostTab } from "./HostTab";
import { DialogBody } from "@/components/ui/dialog";
import { PanelDialog } from "./PanelDialog";
import { GeneralSettingsTab, NotificationSettingsTab } from "./PersonalSettingsTab";
import { AdvancedServerOptions, AiSettingsTab, ServerDraftFooter, ServerDraftProvider, ServerFolderLines, showsServerDraft } from "./ServerSettingsTab";
import { AppGuideTab } from "./AppGuideTab";
import { ProjectsSettingsTab } from "./ProjectsSettingsTab";
import { SnippetsTab } from "@/features/snippets/SnippetsTab";
import { SettingsDraftNavigation, useSettingsLeave } from "./settings-leave";
import { SkillsSettingsTab } from "./SkillsSettingsTab";
import { bringIntoRow, useScrollMore } from "@/lib/scroll-more";
import { cn } from "@/lib/utils";
import { UpdateConfirmDialog, UpdateSettingsTab, useUpdateMarked, VersionLine } from "@/features/update/UpdateView";

import { SETTINGS_FACE_COLUMN, SettingsFaceBody, SettingsFaceHeader, SettingsFaceHeading } from "./SettingsFaceFrame";
import { SettingsPromptChips } from "./SettingsPromptChips";

const TABS = ["ai", "snippets", "skills", "notifications", "projects", "general", "apps", "host", "update"] as const satisfies readonly SettingsTab[];

export function SettingsDialog({ inFace = false }: { inFace?: boolean }) {
  const { t } = useTranslation("panels");
  const content = <>
    <SettingsBody inFace={inFace} />
    <UpdateConfirmDialog />
  </>;
  return inFace ? content : <PanelDialog title={t("settings.title")} size="large" wide ownBody>{content}</PanelDialog>;
}

export function SettingsBody({ inFace = false }: { inFace?: boolean }) {
  const opening = useDialogStore(state => state.dialog);
  if (opening?.kind !== "settings") return null;
  return <SettingsDraftNavigation kind="settings"><SettingsTabs opening={opening} inFace={inFace} /></SettingsDraftNavigation>;
}

function SettingsTabs({ opening, inFace }: { opening: Extract<OpenDialog, { kind: "settings" }>; inFace: boolean }) {
  const { tab: requestedTab = "ai", request, focus } = opening;
  const navigation = useSettingsLeave()!;
  const [snippetActions, setSnippetActions] = useState<HTMLDivElement | null>(null);
  const focusNotifications = focus === "notifications";
  const focusStack = focus === "tasksAi" ? "tasks" : focus === "coordinatorAi" ? "coordinator" : undefined;
  const { t, i18n } = useTranslation("panels");
  const coarsePointer = useCoarsePointer();
  const updateMarked = useUpdateMarked();
  const setTab = useDialogStore(state => state.rememberSettingsTab);
  // The app guide is meant to be read at a computer.
  const availableTabs = TABS.filter(value => value !== "apps" || !coarsePointer);
  const tab = availableTabs.includes(requestedTab) ? requestedTab : TABS[0];
  useEffect(() => { if (tab !== requestedTab) setTab(tab); }, [tab, requestedTab, setTab]);
  const [list, setList] = useState<HTMLDivElement | null>(null);
  const tabsMore = useScrollMore(list);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => { if (body.current) body.current.scrollTop = 0; }, [tab]);
  useEffect(() => {
    if (focusNotifications && tab === "notifications") document.getElementById("settings-notifications")?.focus();
  }, [focusNotifications, request, tab]);
  useEffect(() => {
    const active = list?.querySelector('[data-state="active"]');
    if (!list || !active) return;
    const fade = parseFloat(getComputedStyle(list).scrollPaddingInlineStart) || 0;
    const clear = Math.min(fade, Math.max(0, (list.clientWidth - active.getBoundingClientRect().width) / 2));
    bringIntoRow(list, active, clear);
  }, [list, tab]);

  const tabList = <TabsList key={i18n.resolvedLanguage} aria-label={t("settings.title")} ref={setList} data-more={tabsMore}
    className={cn("scroll-more-x border-b-0", inFace
      ? "min-w-0 flex-auto gap-0.5 py-1 [&_[data-tab-marker]]:bg-(--inbox-tint)" : "-mx-1")}>
    {TABS.map(value => availableTabs.includes(value) && <TabsTrigger key={value} value={value}
      className={cn(inFace && "px-1.5", value === "update" && updateMarked
        && "pe-5 before:absolute before:end-2 before:top-1/2 before:size-2 before:-translate-y-1/2 before:rounded-full before:bg-new")}>
      {t(`settings.tabs.${value}`)}
    </TabsTrigger>)}
  </TabsList>;

  const panels = <>
      {/* The two tabs showing the draft stay mounted while hidden, so a refused save can take the eye into either. */}
      <TabsContent value="ai" forceMount hidden={tab !== "ai"}>
        <AiSettingsTab />
      </TabsContent>
      <TabsContent value="snippets">
        <SnippetsTab actions={snippetActions} />
      </TabsContent>
      <TabsContent value="skills">
        <SkillsSettingsTab />
      </TabsContent>
      <TabsContent value="notifications">
        <NotificationSettingsTab focusNotifications={focusNotifications} />
      </TabsContent>
      <TabsContent value="projects">
        <ProjectsSettingsTab />
      </TabsContent>
      <TabsContent value="general" forceMount hidden={tab !== "general"}>
        <GeneralSettingsTab><AdvancedServerOptions /></GeneralSettingsTab>
        <ServerFolderLines />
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

  return <ServerDraftProvider show={setTab} focusStack={focusStack ? { kind: focusStack, request: request ?? 0 } : undefined}>
    <Tabs value={tab} activationMode="manual" className="min-h-0 flex-1"
      onValueChange={value => {
        const destination = value as SettingsTab;
        navigation.leave(() => setTab(destination), destination);
      }}>
      {inFace ? <>
        <SettingsFaceHeader title={t("settings.title")}>{tabList}</SettingsFaceHeader>
        <SettingsFaceBody ref={body}>
          <SettingsFaceHeading>{t(`settings.tabs.${tab}`)}</SettingsFaceHeading>
          <SettingsPromptChips ruled />
          <div className="mt-4">{panels}</div>
          <div className="mt-8 border-t border-line pt-3 [&>p]:mt-0"><VersionLine /></div>
        </SettingsFaceBody>
      </> : <>
        <div className="flex-none px-6 narrow:px-4.5"><div className="border-b border-line">{tabList}</div></div>
        <DialogBody ref={body} className="flex flex-col border-t-0 pt-5">
          {panels}
          <div className="mt-auto"><VersionLine /></div>
        </DialogBody>
      </>}
      {showsServerDraft(tab) && <ServerDraftFooter tab={tab} inFace={inFace} />}
      {tab === "snippets" && <div ref={setSnippetActions} className={cn("flex-none", inFace && SETTINGS_FACE_COLUMN)} />}
    </Tabs>
  </ServerDraftProvider>;
}
