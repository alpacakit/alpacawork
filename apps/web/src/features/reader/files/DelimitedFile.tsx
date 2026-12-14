import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { FileReadLimitError } from "@/data/client";
import { useWorkspaceInfo } from "@/data/queries";
import { resources } from "@/data/resources";
import { DELIMITED_MAX_BYTES } from "@/domain/delimited-meta";
import type { TaskFile } from "@/domain/task-files";
import { defineLazySurface } from "@/lib/lazy-surface";

const delimitedTableSurface = defineLazySurface(
  () => import("./DelimitedFileView").then((module) => ({ default: module.DelimitedTableView })),
  <RegionSkeleton shape="text" />,
);

/**
 * A CSV or TSV file as a table, read from its bytes. A file over the table's limit (DELIMITED_MAX_BYTES) is not asked
 * for, and one whose body outruns it is let go (FileReadLimitError): both are the original's link with the reason. Any
 * other failure is the reader's ReadFailure with its retry.
 */
export function DelimitedFile({ taskId, file, url }: { taskId: string; file: TaskFile; url: string }) {
  const { t } = useTranslation("reader");
  const root = useWorkspaceInfo((info) => info.root);
  const fits = file.size <= DELIMITED_MAX_BYTES;
  const bytes = useQuery({ ...resources.fileBytes(root, taskId, file.name, file.revision), enabled: fits });
  // Its bytes are the file's one read (shared with its words), so a body past the table's limit is told here.
  if (!fits || bytes.error instanceof FileReadLimitError || bytes.data && bytes.data.length > DELIMITED_MAX_BYTES) return <Message tone="caution" icon="file"
    title={t("delimited.tooLarge", { limit: DELIMITED_MAX_BYTES / 1024 / 1024 })}
    description={<>{t("delimited.openOriginal")} <a href={url} target="_blank" rel="noopener noreferrer">{file.name}</a></>} />;
  if (bytes.isError) return <ReadFailure what={t("ruleTab.readFailed")} error={bytes.error} retry={() => void bytes.refetch()} />;
  if (bytes.data === undefined) return <RegionSkeleton shape="text" />;
  return <DelimitedTable bytes={bytes.data} name={file.name} url={url} />;
}

export const DelimitedTable = delimitedTableSurface.Surface;
