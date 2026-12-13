import { useMemo } from "react";
import type { z } from "zod";
import type { deliverableSummary } from "@alpacawork/contract";
import { useEveryTaskIndex, useReaderTask, useTaskDetail } from "@/data/queries";
import { baseName, isReaderFile, type FileShelves, type TaskFile } from "@/domain/task-files";
import { indexTasks } from "@/domain/tasks";
import { shownInReader, useViewStore } from "@/state/view-store";
import { useTaskDeliverables } from "@/features/reader/deliverable-data";
import { relatedListsOf } from "@/features/reader/related-lists";
import { useFileShelves } from "@/features/reader/files/file-shelves";

export type DeliverableSummary = z.infer<typeof deliverableSummary>;

export type SideDeliverable = {
  file: TaskFile;
  label: string;
};

/** Collects everything the right column displays for the currently opened task. */
export function useSideTaskData() {
  const selected = useViewStore(shownInReader);
  const task = useReaderTask(selected);
  const { detail } = useTaskDetail(task, false);
  const baseIndex = useEveryTaskIndex();
  const index = useMemo(
    () => !task || baseIndex.byId.has(task.id) ? baseIndex : indexTasks([...baseIndex.byId.values(), task], baseIndex.childCounts),
    [baseIndex, task],
  );
  const lists = useMemo(() => (task ? relatedListsOf(task, index) : null), [task, index]);
  const shelves = useFileShelves(detail);
  const deliverables = useMemo(() => deliverablesOf(shelves), [shelves]);
  const deliverableQuery = useTaskDeliverables(detail?.deliverableCount ? detail.id : undefined);
  const deliverableEntities = deliverableQuery.data ?? EMPTY_ENTITIES;
  return { task, detail, index, lists, shelves, deliverables, deliverableEntities };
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
