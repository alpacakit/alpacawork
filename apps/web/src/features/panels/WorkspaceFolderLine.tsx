import { useTranslation } from "react-i18next";
import { SettingRow } from "@/components/settings/SettingRow";
import { Button } from "@/components/ui/button";
import { useWorkspaceInfo } from "@/data/queries";
import { useDialogStore } from "@/state/dialog-store";
import { PathHint } from "./PathHint";

/** The folder this server reads, a row of Server settings: looked up, not set. */
export function WorkspaceFolderLine() {
  const { t } = useTranslation("panels");
  const root = useWorkspaceInfo((info) => info.root);
  return <div data-workspace-folder>
    <SettingRow id="workspace-folder" group label={t("settings.server.folder")} layout="action"
      hint={<PathHint path={root} data-workspace-root />}>
      {/* Problems show themselves above the list (WorkspaceNotice); this is the way in while all is well. */}
      <Button variant="outline" onClick={() => useDialogStore.getState().open("diagnostics")}>{t("settings.server.diagnostics")}</Button>
    </SettingRow>
  </div>;
}
