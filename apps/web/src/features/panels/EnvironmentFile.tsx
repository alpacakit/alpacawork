import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { environmentFileSchema, type EnvironmentFile } from "@alpacawork/contract";
import { SettingRow } from "@/components/settings/SettingRow";
import { SettingReadFailure } from "@/components/settings/SettingReadFailure";
import { useReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { useHoldsOpening } from "@/components/ui/skeleton";
import { api, useWorkspaceInfo } from "@/data/queries";
import { PathHint } from "./PathHint";

/**
 * What this server read of its environment file as it started: where the file is, whether it was read and which lines
 * set nothing. It changes only when the server restarts, so the first visit to AI or General reads it for both tabs.
 * A tab that shows it holds its opening for it (useHoldsOpening).
 */
export function useEnvironmentFile(enabled: boolean) {
  const root = useWorkspaceInfo((info) => info.root);
  return useQuery({ enabled, queryKey: ["environment-file", root] as const, refetchOnMount: "always",
    queryFn: ({ signal }) => api.request("environment-file", environmentFileSchema, signal) });
}

/** Shown only while the file did not do all it says: why, by line number and never by the file's own text. */
export function EnvironmentFileProblems({ file }: { file: EnvironmentFile | undefined }) {
  const { t } = useTranslation("panels");
  if (!file || file.state === "absent" || file.state === "read" && !file.skipped.length) return null;
  const unread = { not_regular_file: t("environmentFile.unread.not_regular_file"), owner: t("environmentFile.unread.owner"),
    permissions: t("environmentFile.unread.permissions"), unreadable: t("environmentFile.unread.unreadable") };
  const skipped = { malformed: t("environmentFile.skipped.malformed"), reserved: t("environmentFile.skipped.reserved"),
    duplicate: t("environmentFile.skipped.duplicate") };
  const reasons = file.state === "read" ? file.skipped.map((each) => t("environmentFile.line", { line: each.line, reason: skipped[each.reason] }))
    : [unread[file.state]];
  return <Message data-environment-file-problems tone="caution" size="band" className="mb-4 rounded-box"
    title={t(file.state === "read" ? "environmentFile.partly" : "environmentFile.notRead")}
    description={<>
      {reasons.map((reason) => <span key={reason} className="block">{reason}</span>)}
      <span className="block">{t("environmentFile.fix", { path: file.path })}</span>
    </>} />;
}

/** Where the file is and what it did, a row of Server settings: looked up, not set here. */
export function EnvironmentFileLine({ read }: { read: ReturnType<typeof useEnvironmentFile> }) {
  const { t } = useTranslation("panels");
  const failure = useReadFailure(read);
  useHoldsOpening(read.isLoading);
  const file = read.data;
  if (!file) return failure.failed
    ? <SettingReadFailure what={t("environmentFile.loadError")} error={failure.error} retry={failure.retry} /> : null;
  return <div data-environment-file>
    <SettingRow id="environment-file" group label={t("environmentFile.label")}
      hint={<PathHint path={file.path} data-environment-file-path />}>
      <span data-environment-file-state className="text-sm text-muted">{file.state === "absent" ? t("environmentFile.absent")
        : file.state === "read" ? t("environmentFile.applied", { count: file.applied }) : t("environmentFile.refused")}</span>
    </SettingRow>
  </div>;
}
