import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useMemo } from "react";
import { ReadFailure } from "@/components/ui/loadable";
import { useWorkspaceInfo } from "@/data/queries";
import { resources } from "@/data/resources";
import { namesOwnFiles } from "@/domain/file-references";
import { MarkdownBody, type ReadGallery, type MarkdownFile, type MarkdownTask } from "./MarkdownBody";

const NO_FILES: MarkdownTask["files"] = [];

/** The same complete report body is read in the column and in a time note. */
export function ReportBody({ text, sourceTaskId, sourceTitle, parentTask, gallery, galleryReportKey, onFollow, variant, files, inHistory }: {
  text: string; sourceTaskId: string;
  /** The task's title, where the one drawing it knows it: the task is not read for it then. */
  sourceTitle?: string; parentTask?: MarkdownTask; gallery?: ReadGallery; galleryReportKey?: string; onFollow: (id: string) => void; variant?: "note"; inHistory?: boolean;
  /** Published copies of the local files the text links to (a coordinator answer's), drawn in their place. */
  files?: MarkdownFile[];
}) {
  const { t } = useTranslation("reader");
  const root = useWorkspaceInfo(info => info.root);
  const child = sourceTaskId !== parentTask?.id;
  // A child's files are read only where its words name one of them: what they name is drawn once, with them.
  const naming = useMemo(() => child && namesOwnFiles(text, { task: sourceTaskId, root, origin: location.origin }), [child, text, sourceTaskId, root]);
  const query = useQuery({ ...resources.taskView(root, sourceTaskId), enabled: child && sourceTitle === undefined });
  const listed = useQuery({ ...resources.taskFiles(root, sourceTaskId), enabled: naming });
  const title = sourceTitle ?? query.data?.task.title, held = naming ? listed.data?.files : NO_FILES;
  // Read by itself: a child the list does not hold (a finished one under its "more") has its words too.
  const source = useMemo((): MarkdownTask | undefined => title !== undefined && held ? { id: sourceTaskId, title, files: held } : undefined, [title, held, sourceTaskId]);
  const task = child ? source : parentTask;
  const failed = query.isError ? query : naming && listed.isError ? listed : undefined;
  if (!task && failed) return <ReadFailure error={failed.error} what={t("turns.unread")} retry={() => { void query.refetch(); if (naming) void listed.refetch(); }} />;
  if (!task) return <div className="py-2 text-xs text-muted">…</div>;
  return <MarkdownBody text={text} task={task} onFollow={onFollow} report variant={variant}
    gallery={gallery} galleryReportKey={galleryReportKey} files={files} inHistory={inHistory} />;
}
