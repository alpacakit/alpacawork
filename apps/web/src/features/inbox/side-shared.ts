import { useMemo } from "react";
import { useEveryTaskIndex, useReaderTask, useTaskDetail } from "@/data/queries";
import { baseName, type FileShelves, type TaskFile } from "@/domain/task-files";
import { indexTasks } from "@/domain/tasks";
import { shownInReader, useViewStore } from "@/state/view-store";
import { relatedListsOf } from "@/features/reader/related-lists";
import { useFileShelves } from "@/features/reader/files/file-shelves";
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
  return { task, detail, index, lists, shelves, deliverables };
}

/** Ordered list of user-facing deliverables: listed deliverables first (preserving custom labels), then remaining files. */
function deliverablesOf(shelves: FileShelves | undefined): SideDeliverable[] {
  if (!shelves) return [];
  const listedNames = new Set(shelves.listed.map(item => item.file.name));
  const items: SideDeliverable[] = shelves.listed.map(item => ({
    file: item.file,
    label: item.label,
  }));
  for (const file of shelves.deliverables) {
    if (!listedNames.has(file.name)) {
      items.push({ file, label: baseName(file.name) });
    }
  }
  return items;
}

/** Human-readable label for a file path (listed deliverable title if present, else basename). */
export function labelForFile(deliverables: readonly SideDeliverable[], path: string): string {
  return deliverables.find(item => item.file.name === path)?.label ?? baseName(path);
}
