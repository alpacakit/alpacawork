import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useMemo } from "react";
import { ReadFailure } from "@/components/ui/loadable";
import { filesOfRead, useWorkspaceInfo } from "@/data/queries";
import { resources } from "@/data/resources";
import { MarkdownBody, type GalleryImage, type MarkdownFile, type MarkdownTask } from "./MarkdownBody";

/** The same complete report body is read in the column and in a time note. */
export function ReportBody({ text, sourceTaskId, parentTask, gallery, galleryReportKey, onFollow, variant, files }: {
  text: string; sourceTaskId: string; parentTask?: MarkdownTask; gallery?: GalleryImage[]; galleryReportKey?: string; onFollow: (id: string) => void; variant?: "note";
  /** Published copies of the local files the text links to (a coordinator answer's), drawn in their place. */
  files?: MarkdownFile[];
}) {
  const { t } = useTranslation("reader");
  const root = useWorkspaceInfo(info => info.root);
  const child = sourceTaskId !== parentTask?.id;
  const query = useQuery({ ...resources.taskView(root, sourceTaskId), enabled: child });
  const read = query.data;
  // Read by itself: a child the list does not hold (a finished one under its "more") has its words too.
  const source = useMemo((): MarkdownTask | undefined => read && { id: sourceTaskId, title: read.task.title, files: filesOfRead(read) ?? [] }, [read, sourceTaskId]);
  const task = child ? source : parentTask;
  if (!task && query.isError) return <ReadFailure error={query.error} what={t("turns.unread")} retry={() => query.refetch()} />;
  if (!task) return <div className="py-2 text-xs text-muted">…</div>;
  return <MarkdownBody text={text} task={task} onFollow={onFollow} report variant={variant}
    gallery={gallery} galleryReportKey={galleryReportKey} files={files} />;
}
