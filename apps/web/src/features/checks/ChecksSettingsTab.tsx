import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Button } from "@/components/ui/button";
import { FeatureEmpty } from "@/components/ui/feature-empty";
import { NativeSelect } from "@/components/ui/native-select";
import { Tag } from "@/components/ui/tag";
import { Sentences } from "@/components/ui/sentences";
import { useCheckFolder } from "@/data/checks";
import { useProjects } from "@/data/queries";
import { requestInDraft } from "@/features/coordinator/editor/draft";
import { conversationRequest } from "@/features/guide/guides";
import { startGuide } from "@/features/guide/guide-state";
import { useDialogStore } from "@/state/dialog-store";
import { useViewStore } from "@/state/view-store";
import type { CheckCatalogView } from "@/domain/viewer-target";
import { CheckCatalogPanel } from "./CheckCatalogPanel";
import { useConversationSources } from "./conversation-sources";

/** The checks to reuse, in settings: the project's list, or, with none registered, what they are for by one example. */
export function ChecksSettingsTab() {
  const { t } = useTranslation("panels");
  const projects = useProjects();
  const shown = useViewStore(state => state.project);
  // Opened at one check: its project is picked and the list opens down to it.
  const at = useDialogStore(state => state.dialog?.kind === "settings" && typeof state.dialog.focus === "object" ? state.dialog.focus : undefined);
  const [picked, setPicked] = useState<string | null>(at?.project ?? null);
  const [scope, setScope] = useState<CheckCatalogView["scope"]>();
  const project = picked ?? (shown && projects.some(each => each.id === shown) ? shown : projects[0]?.id);
  if (!project) return null;
  return <>
    {projects.length > 1 && <NativeSelect aria-label={t("settings.tabs.projects")} value={project} className="mb-4 w-full"
      onChange={event => setPicked(event.currentTarget.value)}>
      {projects.map(each => <option key={each.id} value={each.id}>{each.title}</option>)}
    </NativeSelect>}
    <ProjectChecks key={project} project={project} check={at?.project === project ? at.check : undefined} scope={scope} onScopeChange={setScope} />
  </>;
}

function ProjectChecks({ project, check, scope, onScopeChange }: { project: string; check?: string; scope: CheckCatalogView["scope"]; onScopeChange: (scope: CheckCatalogView["scope"]) => void }) {
  const all = useCheckFolder(project, "", "", "all");
  const none = all.data && !all.data.folders.length && !all.data.checks.length;
  if (none) return <ChecksEmpty />;
  return <CheckCatalogPanel project={project} view={{ scope, check }} onScopeChange={onScopeChange} />;
}

/** Settings close first, so what the button puts in the input, or starts, is seen. */
const onPage = (action: () => void) => useDialogStore.getState().close(action);

function ChecksEmpty() {
  const { t } = useTranslation("panels");
  const { t: tree } = useTranslation("tree");
  const conversations = useConversationSources();
  return <FeatureEmpty exampleMark={t("settings.checks.example")}
    example={<div className="flex flex-col gap-2 text-sm">
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt className="text-muted">{t("settings.checks.condition")}</dt><dd className="m-0 font-semibold text-ink"><Sentences words={t("settings.checks.exampleText")} /></dd>
        <dt className="text-muted">{t("settings.checks.pass")}</dt><dd className="m-0"><Sentences words={t("settings.checks.examplePass")} /></dd>
      </dl>
      <div className="flex flex-wrap items-baseline gap-2 rounded-inner bg-raised px-3 py-2">
        <Tag tone="ok">OK</Tag>
        <span className="min-w-0 flex-1 basis-48 text-balance [word-break:auto-phrase]">{t("settings.checks.exampleNote")}</span>
      </div>
    </div>}
    actions={<>
      {conversations && <Button type="button" data-checks-from-conversations
        onClick={() => onPage(() => requestInDraft(conversationRequest(tree as TFunction)))}>{t("settings.checks.fromConversations")}</Button>}
      <Button type="button" variant={conversations ? "outline" : "primary"} data-checks-tour
        onClick={() => startGuide("checks")}>{t("settings.checks.try")}</Button>
    </>} />;
}
