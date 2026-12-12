import { useMemo } from "react";
import { useWorkspaceInfo } from "@/data/queries";
import { WORK_FOLDER, folderSheet, listFolder, fileShelves, type FileShelves, type ShelvedTask } from "@/domain/task-files";

/** The task's files sorted into deliverables and work files (fileShelves), as its tab, chips and lists read them. */
export function useFileShelves(task: ShelvedTask | undefined): FileShelves | undefined {
  const root = useWorkspaceInfo(info => info.root);
  return useMemo(() => task && fileShelves(task, root, location.origin), [task, root]);
}

/** A folder always leads with the explicitly listed deliverables. */
export function useShelfSheet(shelves: FileShelves, folder: string) {
  const top = useMemo(() => listFolder("", shelves.deliverables).folders.filter(item => item.path !== WORK_FOLDER), [shelves]);
  const { work, files: inView } = useMemo(() => folderSheet(shelves, folder), [shelves, folder]);
  const chip = work ? WORK_FOLDER : top.find(item => folder.startsWith(item.path))?.path ?? "";
  const listed = useMemo(() => shelves.listed.filter(item => inView.includes(item.file)), [shelves, inView]);
  const rest = useMemo(() => inView.filter(file => !listed.some(item => item.file === file)), [inView, listed]);
  return { top, chip, inView, listed, rest };
}
