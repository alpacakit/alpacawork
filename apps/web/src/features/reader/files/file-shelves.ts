import { useMemo } from "react";
import { WORK_FOLDER, folderSheet, listFolder, fileShelves, type FileShelves, type ShelvedTask } from "@/domain/task-files";

/** The task's files sorted into task folder files and work files (fileShelves), as its tab, chips and lists read them. */
export function useFileShelves(task: ShelvedTask | undefined): FileShelves | undefined {
  return useMemo(() => task && fileShelves(task), [task]);
}

/** The folder chips and files shown on the active Files tab sheet. */
export function useShelfSheet(shelves: FileShelves, folder: string) {
  const top = useMemo(() => listFolder("", shelves.folder).folders.filter(item => item.path !== WORK_FOLDER), [shelves]);
  const { work, files: inView } = useMemo(() => folderSheet(shelves, folder), [shelves, folder]);
  const chip = work ? WORK_FOLDER : top.find(item => folder.startsWith(item.path))?.path ?? "";
  return { top, chip, inView };
}
