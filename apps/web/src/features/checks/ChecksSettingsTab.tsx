import { useState } from "react";
import { useTranslation } from "react-i18next";
import { NativeSelect } from "@/components/ui/native-select";
import { useProjects } from "@/data/queries";
import { useViewStore } from "@/state/view-store";
import type { CheckCatalogView } from "@/domain/viewer-target";
import { CheckCatalogPanel } from "./CheckCatalogPanel";

/** The checks to reuse, in settings, by the project picked. */
export function ChecksSettingsTab() {
  const { t } = useTranslation("panels");
  const projects = useProjects();
  const shown = useViewStore(state => state.project);
  const [picked, setPicked] = useState<string | null>(null);
  const [scope, setScope] = useState<CheckCatalogView["scope"]>();
  const project = picked ?? (shown && projects.some(each => each.id === shown) ? shown : projects[0]?.id);
  if (!project) return null;
  const picker = projects.length > 1 && <NativeSelect aria-label={t("settings.tabs.projects")} value={project} className="shrink-0 text-ellipsis narrow:grow"
    onChange={event => setPicked(event.currentTarget.value)}>
    {projects.map(each => <option key={each.id} value={each.id}>{each.title}</option>)}
  </NativeSelect>;
  // One list for whichever project is picked: the words searched, the scope and the open folders stay as they were.
  return <CheckCatalogPanel project={project} view={{ scope }} onScopeChange={setScope} picker={picker} inPage />;
}
