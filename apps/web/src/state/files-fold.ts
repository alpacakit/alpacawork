import { create } from "zustand";
import { isFolderPath } from "@/domain/task-files";

/**
 * Whether each Task's other files stand unfolded in its Files tab, as last turned by hand or by a link to a folder; the
 * tab is drawn anew each time it comes forward. A Task with none folds them unless its address names a folder.
 */
export const useFilesFold = create<Record<string, boolean>>(() => ({}));

export const foldFiles = (taskId: string, open: boolean) => useFilesFold.setState({ [taskId]: open });

/** A pressed link to a folder shows it, even where its files were folded away. */
export function unfoldLinkedFolder(taskId: string | null, path: string | null) {
  if (taskId && path && isFolderPath(path)) foldFiles(taskId, true);
}
