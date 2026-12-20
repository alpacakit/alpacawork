import { useMemo } from "react";
import type { z } from "zod";
import type { deliverableSummary } from "@alpacawork/contract";
import { useReaderIndex, useReaderTask, useTaskDetail } from "@/data/queries";
import { baseName, isReaderFile, type FileShelves, type TaskFile } from "@/domain/task-files";
import { storedReaderTask, useViewStore } from "@/state/view-store";
import { useTaskDeliverables } from "@/features/reader/deliverable-data";
import { relatedListsOf } from "@/features/reader/related-lists";
import { useFileShelves } from "@/features/reader/files/file-shelves";

export type DeliverableSummary = z.infer<typeof deliverableSummary>;

export type SideDeliverable = {
  file: TaskFile;
  label: string;
};

/** Collects one task's detail/deliverables without subscribing to related-task indexes. */
export function useOpenTaskCore(taskId?: string | null) {
  const selected = useViewStore(storedReaderTask);
  const task = useReaderTask(taskId === undefined ? selected : taskId);
  const { detail } = useTaskDetail(task, false);
  const shelves = useFileShelves(detail);
  const deliverables = useMemo(() => deliverablesOf(shelves), [shelves]);
  const deliverableQuery = useTaskDeliverables(detail?.deliverableCount ? detail.id : undefined);
  const deliverableEntities = deliverableQuery.data ?? EMPTY_ENTITIES;
  return { task, detail, shelves, deliverables, deliverableEntities };
}

/** Collects everything the right column displays for a task. */
export function useSideTaskData(taskId?: string | null) {
  const core = useOpenTaskCore(taskId);
  const { task } = core;
  const index = useReaderIndex(task);
  const lists = useMemo(() => (task ? relatedListsOf(task, index) : null), [task, index]);
  return { ...core, index, lists };
}

const EMPTY_ENTITIES: readonly DeliverableSummary[] = [];

/** Fallback deliverable list when a task has no recorded deliverable entities: reader-facing documents and media outside `work/`. */
export function deliverablesOf(shelves: FileShelves | undefined): SideDeliverable[] {
  if (!shelves) return [];
  return shelves.folder
    .filter(file => isReaderFile(file.name))
    .map(file => ({ file, label: baseName(file.name) }));
}

/** Human-readable label for a file path (listed deliverable title if present, else basename). */
export function labelForFile(deliverables: readonly SideDeliverable[], path: string): string {
  return deliverables.find(item => item.file.name === path)?.label ?? baseName(path);
}
