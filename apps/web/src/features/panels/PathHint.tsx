import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { CopyButton } from "@/components/ui/copy-button";
import { textClip } from "@/lib/clipboard";

/** A path under a row's name, with its copy mark: the two wrap as one, so the mark stays beside what it copies. */
export function PathHint({ path, ...props }: ComponentProps<"span"> & { path: string }) {
  const { t } = useTranslation("panels");
  return <span className="flex min-w-0 items-center gap-1">
    <span {...props} className="min-w-0 font-mono [overflow-wrap:anywhere]">{path}</span>
    {/* Its touch height stays out of the line's, so the path stands as far under the name as any other words do. */}
    <span className="flex h-lh flex-none items-center">
      <CopyButton clip={() => textClip(path)} label={t("settings.server.folderCopy")} className="size-6 min-h-6 flex-none narrow:size-9 narrow:min-h-9" />
    </span>
  </span>;
}
